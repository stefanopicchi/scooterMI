import maplibregl, { type Map as MlMap, LngLatBounds } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import {
  loadGraph, snapMany, nearestNodes, findRoute, haversine, paveDetourOk, PAVE_THRESHOLD_M,
  buildGraphIndex, connectableCombos, buildReverse, reachableTo, reachableFrom,
  type Graph, type GraphIndex, type ReverseGraph, type PaveMode, type Vehicle, type RouteResult, type RouteCombo, F_PAVE
} from './router';
import { formatAddress, nearestStreetName, type AddressProps } from './address';
import { loadZones, zonesCrossed, motoAllowed, zoneHours, type Zones, type ZonePoly } from './zones';
import { EURO_LABEL, euroStatus, areaOpen, isEuroClass, type EuroClass } from './euro';
import { POIS } from './pois';
import {
  buildNavRoute, projectOnRoute, remainingSeconds, nextStep, currentStep,
  instructionText, turnGlyph, formatDistance, bearingBetween,
  type NavRoute, type Projection
} from './nav';

declare const __BUILD__: string;
const BUILD = typeof __BUILD__ === 'string' ? __BUILD__ : 'dev';

type Pt = { lat: number; lon: number };
type Theme = 'light' | 'dark';
type Alt = 'fast' | 'noPave';

const STYLE_URL: Record<Theme, string> = {
  light: 'https://tiles.openfreemap.org/styles/liberty',
  dark: 'https://tiles.openfreemap.org/styles/dark'
};

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

const storedEuro = localStorage.getItem('euro');

const state = {
  vehicle: (localStorage.getItem('vehicle') as Vehicle) || 'cc125plus',
  pave: (localStorage.getItem('pave') as PaveMode) || 'ifLong',
  euro: (isEuroClass(storedEuro) ? storedEuro : 'unknown') as EuroClass,
  theme: (localStorage.getItem('theme') as Theme) || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
  start: null as Pt | null,
  end: null as Pt | null,
  startLabel: '',
  endLabel: '',
  arm: 'end' as 'start' | 'end',
  /** Posizione GPS corrente, usata come partenza "dove sono" (stile Maps). */
  myLoc: null as Pt | null,
  locating: false,
  graph: null as Graph | null,
  graphPromise: null as Promise<Graph> | null,
  /** Componenti del grafo, calcolate solo se serve il ripiego sul punto più vicino. */
  gindex: null as GraphIndex | null,
  /** Grafo trasposto, calcolato solo per il ripiego estremo. */
  rev: null as ReverseGraph | null,
  index: null as { name: string; lat: number; lon: number; poi?: boolean }[] | null,
  zones: null as Zones | null,
  route: null as RouteResult | null,
  lastCoords: null as [number, number][] | null,
  /** In "Se conviene": i due percorsi da confrontare. */
  alts: null as { fast: RouteResult; noPave: RouteResult | null } | null,
  alt: null as Alt | null,
  /** Scelta manuale arrivata da un link o da un percorso salvato. */
  altPref: null as Alt | null,
  /** "Evita sempre": non esiste un percorso senza pavé. */
  paveFailed: false
};

interface LiveNav {
  active: boolean;
  watch: number | null;
  /** La mappa segue la posizione; si stacca quando l'utente trascina. */
  follow: boolean;
  marker: maplibregl.Marker | null;
  route: NavRoute | null;
  proj: Projection | null;
  progress: number;
  /** Ultimo segmento del percorso usato per la proiezione. */
  seg: number;
  heading: number;
  speed: number | null;
  last: { lat: number; lon: number; t: number } | null;
  offCount: number;
  lastReroute: number;
  startedAt: number;
  wake: any;
  arrived: boolean;
}

const live: LiveNav = {
  active: false,
  watch: null,
  follow: true,
  marker: null,
  route: null,
  proj: null,
  progress: 0,
  seg: 0,
  heading: 0,
  speed: null,
  last: null,
  offCount: 0,
  lastReroute: 0,
  startedAt: 0,
  wake: null,
  arrived: false
};

// ------------------------------------------------------------------ tema
function applyTheme(t: Theme) {
  document.documentElement.classList.toggle('dark', t === 'dark');
  document.documentElement.classList.toggle('light', t === 'light');
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', t === 'dark' ? '#0b1220' : '#f8fafc');
}
applyTheme(state.theme);

// ------------------------------------------------------------------ mappa
const map: MlMap = new maplibregl.Map({
  container: 'map',
  style: STYLE_URL[state.theme],
  center: [9.19, 45.4642],
  zoom: 13,
  attributionControl: { compact: true }
});
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
const geoControl = new maplibregl.GeolocateControl({ trackUserLocation: false });
map.addControl(geoControl, 'bottom-right');
// Il pulsante "dove sono" della mappa non deve solo mostrare il pallino blu:
// la posizione trovata diventa la partenza del percorso.
geoControl.on('geolocate', (e) => {
  const c = (e as { coords?: GeolocationCoordinates }).coords;
  if (!c) return;
  applyMyLocation({ lat: c.latitude, lon: c.longitude, accuracy: c.accuracy });
});

// Bussola in alto a destra: la freccia punta sempre a nord, il tocco riporta
// la mappa a nord su e senza inclinazione.
const northBtn = $('#btn-north');
const northArrow = $('#north-arrow');

function syncNorth() {
  const bearing = map.getBearing();
  northArrow.style.transform = `rotate(${-bearing}deg)`;
  northBtn.classList.toggle('flat', Math.abs(bearing) < .5 && Math.abs(map.getPitch()) < .5);
}

map.on('rotate', syncNorth);
map.on('pitch', syncNorth);
syncNorth();

northBtn.addEventListener('click', () => {
  map.easeTo({
    bearing: 0,
    pitch: 0,
    duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 450
  });
});

const EMPTY = { type: 'FeatureCollection' as const, features: [] as any[] };

function ensureOverlays() {
  if (!map.getSource('areas')) {
    // Le zone vanno sotto le etichette della mappa: sopra oscurerebbero
    // nomi come "Milan" o le vie che attraversano il confine di Area C.
    const firstSymbol = map.getStyle().layers?.find((l) => l.type === 'symbol')?.id;
    map.addSource('areas', { type: 'geojson', data: EMPTY });
    map.addLayer({
      id: 'areas-fill', type: 'fill', source: 'areas',
      filter: ['in', ['get', 'tipo'], ['literal', ['AREA_B', 'AREA_C']]],
      paint: { 'fill-color': ['match', ['get', 'tipo'], 'AREA_C', '#dc2626', '#ea580c'], 'fill-opacity': 0.07 }
    }, firstSymbol);
    map.addLayer({
      id: 'areas-line', type: 'line', source: 'areas',
      filter: ['in', ['get', 'tipo'], ['literal', ['AREA_B', 'AREA_C']]],
      paint: { 'line-color': ['match', ['get', 'tipo'], 'AREA_C', '#dc2626', '#ea580c'], 'line-width': 1.5, 'line-opacity': .45 }
    }, firstSymbol);
  }
  if (!map.getSource('route-alt')) {
    map.addSource('route-alt', { type: 'geojson', data: EMPTY });
    map.addLayer({
      id: 'route-alt-line', type: 'line', source: 'route-alt',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#64748b', 'line-width': 4,
        'line-opacity': .5, 'line-dasharray': [2, 2]
      }
    });
  }
  if (!map.getSource('route')) {
    map.addSource('route', { type: 'geojson', data: EMPTY });
    map.addLayer({
      id: 'route-casing', type: 'line', source: 'route',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#0b1220', 'line-width': 9, 'line-opacity': .18 }
    });
    map.addLayer({
      id: 'route-line', type: 'line', source: 'route',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': ['case', ['==', ['get', 'pave'], 1], '#b45309', '#2563eb'], 'line-width': 5.5 }
    });
  }
  if (state.zones && map.getSource('areas')) {
    (map.getSource('areas') as any).setData(state.zones.all.filter((z) => z.props.tipo === 'AREA_B' || z.props.tipo === 'AREA_C').length ? {
      type: 'FeatureCollection',
      features: state.zones.all
        .filter((z) => z.props.tipo === 'AREA_B' || z.props.tipo === 'AREA_C')
        .map((z) => ({ type: 'Feature', properties: z.props, geometry: { type: 'Polygon', coordinates: z.rings } }))
    } : EMPTY);
  }
  // cambiando tema lo stile viene ricreato: ridisegno l'ultimo percorso
  if (state.lastCoords && state.graph && state.route && map.getSource('route')) {
    drawRoute(state.graph, state.lastCoords, state.route);
  }
  hideMapCityLabel();
  syncCityLabel();
}

/**
 * L'etichetta "Milan" è disegnata in HTML sopra la mappa: su alcuni telefoni
 * il testo WebGL usciva con un glifo rovinato. Togliamo quindi quella
 * originale dallo stile e teniamo la nostra allineata al punto della città.
 */
const CITY = { lng: 9.189634, lat: 45.464194 };
const cityLabel = $('#city-label');

function hideMapCityLabel() {
  const exclude: any = ['!=', ['coalesce', ['get', 'name_en'], ['get', 'name']], 'Milan'];
  for (const layer of map.getStyle().layers || []) {
    if (layer.type !== 'symbol' || (layer as any)['source-layer'] !== 'place') continue;
    const prev = map.getFilter(layer.id);
    map.setFilter(layer.id, prev ? ['all', prev, exclude] : exclude);
  }
}

function syncCityLabel() {
  const p = map.project([CITY.lng, CITY.lat]);
  const w = map.getContainer().clientWidth;
  const h = map.getContainer().clientHeight;
  const z = map.getZoom();
  const show = z >= 5 && z <= 14 && p.x > -100 && p.x < w + 100 && p.y > -60 && p.y < h + 60;
  cityLabel.hidden = !show;
  if (!show) return;
  cityLabel.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, -50%)`;
  cityLabel.style.opacity = z > 13 ? String(Math.max(0, 14 - z)) : '1';
}

map.on('move', syncCityLabel);
map.on('resize', syncCityLabel);

map.on('load', ensureOverlays);
map.on('style.load', ensureOverlays);

const markerA = new maplibregl.Marker({ element: pinEl('a'), anchor: 'bottom' }).setLngLat([0, 0]);
const markerB = new maplibregl.Marker({ element: pinEl('b'), anchor: 'bottom' }).setLngLat([0, 0]);

function pinEl(kind: 'a' | 'b') {
  const d = document.createElement('div');
  d.className = 'pin ' + kind;
  return d;
}

// ------------------------------------------------------------------ grafo
const loading = $('#loading');
const loadingTxt = $('#loading-txt');

/** Va incrementato quando si rigenera graph.bin: invalida la cache. */
const GRAPH_REV = '2';

const isGraph = (b: ArrayBuffer) => {
  const h = new Uint8Array(b, 0, Math.min(4, b.byteLength));
  return h.length === 4 && h[0] === 0x53 && h[1] === 0x43 && h[2] === 0x4d && h[3] === 0x49;
};

async function readWithProgress(res: Response): Promise<ArrayBuffer> {
  if (!res.body) return await res.arrayBuffer();

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    loadingTxt.textContent = 'Scarico la mappa di Milano… ' + (got / 1048576).toFixed(1) + ' MB';
  }

  const out = new Uint8Array(got);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out.buffer;
}

/**
 * Scarica il grafo. È un file binario servito con estensione `.json`: Cloudflare
 * comprime in base all'estensione, e con `.bin` (application/octet-stream)
 * viaggerebbe a 9 MB pieni. Il contenuto non cambia e si legge con arrayBuffer().
 * Se il file è corrotto o manca si riprova scavalcando la cache, poi si prova
 * il vecchio `.bin`.
 */
async function fetchGraphBuffer(): Promise<ArrayBuffer> {
  // Il secondo tentativo usa un URL diverso: così scavalca anche la cache del
  // service worker, che altrimenti continuerebbe a restituire una copia rotta.
  const attempts = [
    `/data/graph.json?v=${GRAPH_REV}`,
    `/data/graph.json?v=${GRAPH_REV}&fresh=${Date.now()}`,
    `/data/graph.bin?v=${GRAPH_REV}`
  ];

  let last: unknown = new Error('nessun tentativo eseguito');
  for (let i = 0; i < attempts.length; i++) {
    const url = attempts[i];
    try {
      if (i === 1) loadingTxt.textContent = 'Riprovo il download della mappa…';
      const res = await fetch(url, { cache: i === 0 ? 'default' : 'reload' });
      if (!res.ok) throw new Error(`il server ha risposto ${res.status} per ${url.split('?')[0]}`);
      const buf = await readWithProgress(res);
      if (!isGraph(buf)) {
        const head = [...new Uint8Array(buf, 0, Math.min(4, buf.byteLength))].map((b) => b.toString(16).padStart(2, '0')).join(' ');
        throw new Error(`file del grafo non valido (${buf.byteLength} byte, inizio: ${head || 'vuoto'})`);
      }
      return buf;
    } catch (err) {
      last = err;
      if (i === 0) {
        try { await caches.delete('scootermi-graph'); } catch { /* niente cache */ }
      }
    }
  }
  throw last;
}

function showLoadError(err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  loading.hidden = false;
  const spinner = loading.querySelector('.spinner') as HTMLElement | null;
  if (spinner) spinner.hidden = true;
  loadingTxt.textContent = 'Non riesco a caricare la mappa: ' + msg;
  ($('#loading-retry') as HTMLButtonElement).hidden = false;
  ($('#loading-reset') as HTMLButtonElement).hidden = false;
  console.error('ScooterMI: caricamento del grafo fallito', err);
}

/** Cancella service worker e cache: serve quando resta bloccata una copia vecchia. */
async function resetAppCache() {
  try {
    for (const reg of await navigator.serviceWorker.getRegistrations()) await reg.unregister();
  } catch { /* niente service worker */ }
  try {
    for (const key of await caches.keys()) await caches.delete(key);
  } catch { /* niente cache */ }
  location.reload();
}

async function ensureGraph(): Promise<Graph> {
  if (state.graph) return state.graph;
  if (state.graphPromise) return state.graphPromise;

  state.graphPromise = (async () => {
    loading.hidden = false;
    loadingTxt.textContent = 'Scarico la mappa di Milano…';
    try {
      const buf = await fetchGraphBuffer();
      loadingTxt.textContent = 'Preparo il routing…';
      const g = loadGraph(buf);
      state.index = buildIndex(g);
      state.graph = g;
      loading.hidden = true;
      return g;
    } catch (err) {
      // senza questo la schermata resterebbe appesa per sempre
      state.graphPromise = null;
      showLoadError(err);
      throw err;
    }
  })();

  return state.graphPromise;
}

function buildIndex(g: Graph) {
  const seen = new Uint8Array(g.meta.nameCount);
  const out: { name: string; lat: number; lon: number; poi?: boolean }[] = [];
  for (let a = 0; a < g.meta.arcCount; a++) {
    const id = g.name[a];
    if (id === 0xffff || seen[id]) continue;
    seen[id] = 1;
    const to = g.to[a];
    out.push({ name: g.names[id], lat: g.lat[to] / 1e7, lon: g.lon[to] / 1e7 });
  }
  for (const p of POIS) out.push({ name: p.name, lat: p.lat, lon: p.lon, poi: true });
  return out;
}

// ------------------------------------------------------------------ zone
async function ensureZones() {
  if (state.zones) return state.zones;
  try {
    const res = await fetch('/data/zones.geojson');
    if (res.ok) {
      state.zones = loadZones(await res.json());
      ensureOverlays();
      // se il percorso è già stato calcolato, aggiungo gli avvisi ora
      if (state.lastCoords) renderWarnings(state.lastCoords);
    }
  } catch { /* le zone sono un extra, non bloccano */ }
  return state.zones;
}

// ------------------------------------------------------------------ ricerca integrata nei field A/B
const inputA = $('#input-a') as HTMLInputElement;
const inputB = $('#input-b') as HTMLInputElement;
const resA = $('#res-a');
const resB = $('#res-b');
const favA = $('#fav-a') as HTMLButtonElement;
const favB = $('#fav-b') as HTMLButtonElement;
const clearA = $('#clear-a') as HTMLButtonElement;
const clearB = $('#clear-b') as HTMLButtonElement;

function norm(s: string) {
  return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

let searchTimer = 0;
let searchAbort: AbortController | null = null;
let searchToken = 0;
let activeField: 'start' | 'end' | null = null;

async function photonAddress(query: string, signal?: AbortSignal) {
  try {
    const res = await fetch(
      `https://photon.komoot.io/api/?q=${encodeURIComponent(query)}&limit=6&lat=45.4642&lon=9.19&bbox=9.0,45.38,9.35,45.56`,
      { signal, headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return [];
    const data = await res.json() as {
      features?: Array<{ properties: { name?: string; street?: string; housenumber?: string; city?: string; lat: number; lon: number } }>;
    };
    return (data.features || []).map((f) => {
      const p = f.properties;
      const street = p.street || p.name || '';
      const number = (p.housenumber || '').trim();
      return {
        label: number ? `${street} ${number}` : street,
        city: p.city || '',
        lat: p.lat,
        lon: p.lon
      };
    });
  } catch {
    return [];
  }
}

/** Tipo salvato nei preferiti (un luogo, non un percorso). */
type FavPlace = { id: string; name: string; lat: number; lon: number };
const FAV_KEY = 'favPlaces';

function readFavs(): FavPlace[] {
  try {
    const raw = JSON.parse(localStorage.getItem(FAV_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter((x) => x && typeof x.name === 'string' && isFinite(x.lat) && isFinite(x.lon)) as FavPlace[];
  } catch {
    return [];
  }
}

function writeFavs(list: FavPlace[]) {
  try { localStorage.setItem(FAV_KEY, JSON.stringify(list.slice(0, 60))); } catch { /* quota piena */ }
}

function samePlace(a: Pt, f: FavPlace) {
  return haversine(a.lat, a.lon, f.lat, f.lon) < 20;
}

function isFav(pt: Pt) {
  return readFavs().some((f) => samePlace(pt, f));
}

/** Nome leggibile per il preferito, senza "±120 m" e senza etichette generiche. */
function favoriteName(which: 'start' | 'end') {
  const raw = (which === 'start' ? state.startLabel : state.endLabel).trim();
  const clean = raw.replace(/\s*\(±\d+\s*m\)$/i, '').trim();
  if (clean && !/^posizione attuale$/i.test(clean) && clean !== 'Punto sulla mappa') return clean;
  const pt = state[which];
  return (pt && localStreet(pt)) || 'Posizione attuale';
}

function syncFavButtons() {
  const pairs: Array<['start' | 'end', HTMLButtonElement, HTMLButtonElement, HTMLElement]> = [
    ['start', favA, clearA, $('#field-a')],
    ['end', favB, clearB, $('#field-b')]
  ];
  for (const [which, star, clear, field] of pairs) {
    const pt = state[which];
    const on = !!pt && isFav(pt);
    field.classList.toggle('has-point', !!pt);
    star.classList.toggle('on', on);
    star.textContent = on ? '★' : '☆';
    star.disabled = !pt;
    clear.disabled = !pt;
  }
}

/** Aggiunge o toglie il punto del field dai preferiti. */
function toggleFav(which: 'start' | 'end') {
  const pt = state[which];
  if (!pt) return;
  const list = readFavs();
  const i = list.findIndex((f) => samePlace(pt, f));
  if (i >= 0) {
    list.splice(i, 1);
    writeFavs(list);
    showHint('Rimosso dai preferiti');
  } else {
    const id = 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    list.unshift({ id, name: favoriteName(which), lat: pt.lat, lon: pt.lon });
    writeFavs(list);
    showHint('Aggiunto ai preferiti');
  }
  syncFavButtons();
  if (activeField) showPopular(activeField);
}

function addGroup(res: HTMLElement, text: string) {
  const g = document.createElement('div');
  g.className = 'res-group';
  g.textContent = text;
  res.appendChild(g);
}

/** Sezione "Preferiti" in cima al menù di Partenza e Arrivo. */
function addFavoritesSection(res: HTMLElement, which: 'start' | 'end') {
  addGroup(res, 'Preferiti');
  const list = readFavs();
  if (!list.length) {
    const empty = document.createElement('div');
    empty.className = 'res-empty';
    empty.textContent = 'Nessun preferito: tocca ☆ accanto al campo per salvare un luogo.';
    res.appendChild(empty);
    return;
  }
  for (const f of list) {
    const row = document.createElement('div');
    row.className = 'res-fav';

    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'res-fav-main';
    main.textContent = f.name;
    const s = document.createElement('small');
    s.textContent = 'preferito';
    main.appendChild(s);
    main.addEventListener('click', async () => {
      await pickFieldPoint(which, f.name, f.lat, f.lon, 16);
    });

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'res-fav-del';
    del.setAttribute('aria-label', 'Rimuovi dai preferiti');
    del.title = 'Rimuovi dai preferiti';
    del.textContent = '×';
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      writeFavs(readFavs().filter((x) => x.id !== f.id));
      syncFavButtons();
      if (activeField === which) showPopular(which);
      showHint('Preferito rimosso');
    });

    row.append(main, del);
    res.appendChild(row);
  }
}

/** Sceglie un punto dal menù: chiude la ricerca, imposta A/B e calcola. */
async function pickFieldPoint(which: 'start' | 'end', label: string, lat: number, lon: number, zoom = 16) {
  const hadStart = !!state.start;
  addressRequest++;
  map.flyTo({ center: [lon, lat], zoom });
  deactivateFieldSearch();
  setPoint(which, { lat, lon }, label);
  if (state.start && state.end) { await compute(); return; }

  // Stile Maps: scelta la destinazione, la partenza è la posizione attuale.
  if (which === 'end' && !hadStart) {
    const ok = await useMyLocationAsStart();
    if (!ok && !state.start) setArm('start');
    return;
  }

  showHint('Seleziona ora l\'altro punto');
}

/** Aggiunge una voce ai suggerimenti del field A/B. */
function addFieldResult(
  res: HTMLElement,
  which: 'start' | 'end',
  r: { label: string; sub?: string; lat: number; lon: number; zoom?: number }
) {
  const b = document.createElement('button');
  b.textContent = r.label;
  if (r.sub) {
    const s = document.createElement('small');
    s.textContent = r.sub;
    b.appendChild(s);
  }
  b.addEventListener('click', async () => {
    await pickFieldPoint(which, r.label, r.lat, r.lon, r.zoom);
  });
  res.appendChild(b);
}

/** Voce fissa in cima alla partenza: usa la posizione GPS come punto A. */
function addMyLocationResult(res: HTMLElement, which: 'start' | 'end') {
  const b = document.createElement('button');
  b.className = 'res-myloc';
  b.textContent = 'La mia posizione';
  const s = document.createElement('small');
  s.textContent = 'usa il GPS';
  b.appendChild(s);
  b.addEventListener('click', async () => {
    deactivateFieldSearch();
    await useMyLocationAsStart(which);
  });
  res.appendChild(b);
}

/** Suggerimenti immediati all'apertura del campo: preferiti e luoghi più cercati. */
const POPULAR_POIS = ['Duomo', 'Stazione Centrale', 'Castello Sforzesco', 'Navigli', 'Porta Nuova', 'San Siro'];

function showPopular(which: 'start' | 'end') {
  if (activeField !== which) return;
  const res = which === 'start' ? resA : resB;
  res.innerHTML = '';
  if (which === 'start') addMyLocationResult(res, which);
  addFavoritesSection(res, which);
  addGroup(res, 'Luoghi');
  for (const name of POPULAR_POIS) {
    const p = POIS.find((x) => x.name === name);
    if (p) addFieldResult(res, which, { label: p.name, sub: 'luogo', lat: p.lat, lon: p.lon, zoom: 15 });
  }
  res.classList.add('shown');
}

inputA.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => runFieldSearch('start', norm(inputA.value.trim())), 120);
});
inputB.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => runFieldSearch('end', norm(inputB.value.trim())), 120);
});

async function runFieldSearch(which: 'start' | 'end', v: string) {
  const token = ++searchToken;
  const res = which === 'start' ? resA : resB;

  // una nuova ricerca invalida quella precedente (comprese le chiamate Photon)
  if (searchAbort) { searchAbort.abort(); searchAbort = null; }

  if (v.length < 2) {
    showPopular(which);
    return;
  }

  if (!state.index) {
    // serve il grafo: lo scarico, poi rilancio la ricerca con lo stesso termine
    res.innerHTML = '<button disabled style="color:var(--muted)">Caricamento…</button>';
    res.classList.add('shown');
    try {
      await ensureGraph();
    } catch {
      if (token === searchToken) {
        res.innerHTML = '<button disabled style="color:var(--muted)">Mappa non caricata</button>';
      }
      return;
    }
    if (token !== searchToken) return;
    return runFieldSearch(which, v);
  }

  // cancella eventuali chiamate Photon ancora in volo (già fatto sopra)

  // "via torino 12" deve trovare anche la via "Via Torino" del grafo
  const streetV = v.replace(/\s+\d+[a-z]?\s*$/i, '').trim();
  const needle = streetV.length >= 2 ? streetV : v;

  const hits = state.index
    .filter((x) => norm(x.name).includes(needle))
    .sort((a, b) => {
      const sa = norm(a.name).startsWith(needle) ? 0 : 1;
      const sb = norm(b.name).startsWith(needle) ? 0 : 1;
      if (sa !== sb) return sa - sb;
      // un luogo noto vale più di una via con lo stesso nome
      if (!!a.poi !== !!b.poi) return a.poi ? -1 : 1;
      return a.name.length - b.name.length;
    })
    .slice(0, 6);

  res.innerHTML = '';
  let any = false;
  const seenLabels = new Set<string>();

  // la posizione attuale resta sempre la prima voce della partenza
  if (which === 'start') {
    addMyLocationResult(res, which);
  }
  addFavoritesSection(res, which);
  addGroup(res, 'Risultati');

  for (const h of hits) {
    if (seenLabels.has(h.name)) continue;
    seenLabels.add(h.name);
    addFieldResult(res, which, {
      label: h.name,
      sub: h.poi ? 'luogo' : undefined,
      lat: h.lat,
      lon: h.lon,
      zoom: h.poi ? 15 : 16
    });
    any = true;
  }

  // se l'input contiene un numero, cerca l'indirizzo preciso (via + civico)
  if (/\d/.test(v)) {
    const ctrl = new AbortController();
    searchAbort = ctrl;
    const timer = window.setTimeout(() => ctrl.abort(), 7000);
    let found: Awaited<ReturnType<typeof photonAddress>> = [];
    try {
      found = await photonAddress(v, ctrl.signal);
    } finally {
      window.clearTimeout(timer);
    }
    if (searchAbort === ctrl) searchAbort = null;
    if (!ctrl.signal.aborted && token === searchToken) {
      for (const a of found) {
        if (seenLabels.has(a.label)) continue;
        seenLabels.add(a.label);
        addFieldResult(res, which, {
          label: a.label,
          sub: a.city || 'Milano',
          lat: a.lat,
          lon: a.lon,
          zoom: 16
        });
        any = true;
      }
    }
  }

  if (!any) {
    const none = document.createElement('div');
    none.className = 'res-empty';
    none.textContent = 'Nessun risultato: prova con via e numero civico.';
    res.appendChild(none);
  }
  res.classList.add('shown');
}

inputA.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const first = resA.querySelector('button') as HTMLButtonElement | null;
  if (first && !first.disabled) first.click();
});
inputB.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const first = resB.querySelector('button') as HTMLButtonElement | null;
  if (first && !first.disabled) first.click();
});

// Chiudi la ricerca integrata se si clicca fuori dai field
document.addEventListener('click', (e) => {
  if (!activeField) return;
  const target = e.target as HTMLElement;
  const field = $('#field-' + (activeField === 'start' ? 'a' : 'b'));
  if (!field.contains(target)) deactivateFieldSearch();
});

// ------------------------------------------------------------------ punti A/B
function setPoint(which: 'start' | 'end', pt: Pt, label?: string) {
  state[which] = pt;
  setPointLabel(which, label || localStreet(pt) || 'Punto sulla mappa');

  const el = $(`#field-${which === 'start' ? 'a' : 'b'}`);
  el.classList.add('filled');

  const marker = which === 'start' ? markerA : markerB;
  marker.setLngLat([pt.lon, pt.lat]).addTo(map);

  syncFavButtons();
  updateGo();
}

/** Svuota un campo (errore di inserimento) e invalida il percorso mostrato. */
function clearPoint(which: 'start' | 'end') {
  state[which] = null;
  if (which === 'start') state.startLabel = ''; else state.endLabel = '';

  const field = $(`#field-${which === 'start' ? 'a' : 'b'}`);
  field.classList.remove('filled', 'has-point');
  (field.querySelector('.txt') as HTMLElement).textContent = 'Tocca la mappa';

  (which === 'start' ? markerA : markerB).remove();
  clearRoute();
  setArm(which);
  syncFavButtons();
  updateGo();
  showHint(which === 'start' ? 'Partenza rimossa' : 'Arrivo rimosso');

  // come su Maps, il campo svuotato resta pronto per un nuovo indirizzo
  if (activeField === which) showPopular(which);
  else activateFieldSearch(which);
}

function setPointLabel(which: 'start' | 'end', label: string) {
  if (which === 'start') state.startLabel = label; else state.endLabel = label;
  const el = $(`#field-${which === 'start' ? 'a' : 'b'}`);
  (el.querySelector('.txt') as HTMLElement).textContent = label;
}

function localStreet(pt: Pt) {
  return state.index ? nearestStreetName(state.index, pt.lat, pt.lon) : null;
}

// ------------------------------------------------------- indirizzo toccando
const ADDRESS_CACHE_KEY = 'addressCache';
const ADDRESS_CACHE_MAX = 250;
let addressRequest = 0;

function readAddressCache(): Record<string, string> {
  try {
    const raw = JSON.parse(localStorage.getItem(ADDRESS_CACHE_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw as Record<string, string> : {};
  } catch {
    return {};
  }
}

function saveAddressCache(cache: Record<string, string>) {
  const keys = Object.keys(cache);
  for (const k of keys.slice(0, Math.max(0, keys.length - ADDRESS_CACHE_MAX))) delete cache[k];
  try { localStorage.setItem(ADDRESS_CACHE_KEY, JSON.stringify(cache)); } catch { /* quota piena */ }
}

/**
 * Reverse geocoding per il tocco sulla mappa: restituisce "Via Roma 12".
 * Il risultato viene salvato in localStorage, così i punti già visti non
 * richiedono una nuova chiamata. Se la rete non risponde si usa la via più
 * vicina del grafo (localStreet).
 */
async function fetchNearestAddress(pt: Pt): Promise<string | null> {
  const key = pt.lat.toFixed(5) + ',' + pt.lon.toFixed(5);
  const cache = readAddressCache();
  if (cache[key]) return cache[key];

  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 7000);
  try {
    const res = await fetch(
      `https://photon.komoot.io/reverse?lat=${pt.lat}&lon=${pt.lon}`,
      { signal: ctrl.signal, headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return null;
    const data = await res.json() as {
      features?: Array<{ geometry?: { coordinates?: number[] }; properties?: AddressProps }>;
    };
    const f = data.features?.[0];
    if (!f) return null;
    const c = f.geometry?.coordinates;
    if (c && c.length >= 2) {
      const [lon, lat] = c;
      // un civico troppo lontano non descrive il punto toccato
      if (haversine(pt.lat, pt.lon, lat, lon) > 350) return null;
    }
    const label = formatAddress(f.properties);
    if (!label) return null;
    cache[key] = label;
    saveAddressCache(cache);
    return label;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function setArm(which: 'start' | 'end') {
  state.arm = which;
  $('#field-a').classList.toggle('armed', which === 'start');
  $('#field-b').classList.toggle('armed', which === 'end');
}

function armField(which: 'start' | 'end') {
  setArm(which);
  if (activeField !== which) activateFieldSearch(which);
  showHint(which === 'start' ? 'Cerca la partenza o tocca la mappa (A)' : 'Cerca la destinazione o tocca la mappa (B)');
}

function activateFieldSearch(which: 'start' | 'end') {
  const input = which === 'start' ? inputA : inputB;
  const txt = which === 'start' ? $('#txt-a') : $('#txt-b');
  if (activeField !== which) input.value = '';
  activeField = which;
  $('#field-' + (which === 'start' ? 'a' : 'b')).classList.add('searching');
  txt.style.display = 'none';
  input.style.display = 'flex';
  if (input.value.trim().length < 2) showPopular(which);
  input.focus();
}

function deactivateFieldSearch() {
  if (!activeField) return;
  const input = activeField === 'start' ? inputA : inputB;
  const txt = activeField === 'start' ? $('#txt-a') : $('#txt-b');
  const res = activeField === 'start' ? resA : resB;
  $('#field-' + (activeField === 'start' ? 'a' : 'b')).classList.remove('searching');
  input.style.display = 'none';
  txt.style.display = '';
  res.classList.remove('shown');
  activeField = null;
}

$('#field-a').addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  if (t.closest('.field-results') || t.closest('.field-actions')) return;
  armField('start');
});
$('#field-b').addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  if (t.closest('.field-results') || t.closest('.field-actions')) return;
  armField('end');
});

// --- preferiti e rimozione del punto dai due campi
favA.addEventListener('click', (e) => { e.stopPropagation(); toggleFav('start'); });
favB.addEventListener('click', (e) => { e.stopPropagation(); toggleFav('end'); });
clearA.addEventListener('click', (e) => { e.stopPropagation(); clearPoint('start'); });
clearB.addEventListener('click', (e) => { e.stopPropagation(); clearPoint('end'); });

let hintTimer = 0;
function showHint(msg: string) {
  const h = $('#hint');
  h.textContent = msg;
  h.hidden = false;
  clearTimeout(hintTimer);
  hintTimer = window.setTimeout(() => { h.hidden = true; }, 3200);
}

map.on('click', async (e) => {
  if (live.active) return;
  deactivateFieldSearch();
  const pt = { lat: e.lngLat.lat, lon: e.lngLat.lng };
  const which = state.arm;
  const fallback = localStreet(pt) || 'Punto sulla mappa';

  // Stile Maps: il punto scelto compare subito, poi arriva il GPS.
  if (which === 'end' && !state.start) {
    setPoint('end', pt, fallback);
    refineAddress('end', pt, fallback);
    void useMyLocationAsStart().then((ok) => {
      if (!ok && !state.start) setArm('start');
    });
    return;
  }

  setPoint(which, pt, fallback);
  if (state.start && state.end) await compute();
  refineAddress(which, pt, fallback);
});

/** Sostituisce "Punto sulla mappa" con via e civico, senza sovrascrivere scelte successive. */
function refineAddress(which: 'start' | 'end', pt: Pt, fallback: string) {
  const token = ++addressRequest;
  fetchNearestAddress(pt).then((addr) => {
    if (token !== addressRequest || !addr) return;
    const cur = state[which];
    if (!cur || Math.abs(cur.lat - pt.lat) > 1e-9 || Math.abs(cur.lon - pt.lon) > 1e-9) return;
    // se nel frattempo l'utente ha scelto un altro punto, non sovrascrivere
    const current = which === 'start' ? state.startLabel : state.endLabel;
    if (current !== fallback) return;
    setPointLabel(which, addr);
  });
}

function updateGo() {
  const btn = $('#btn-go') as HTMLButtonElement;
  btn.disabled = !(state.start && state.end);
}

// La barra A/B cambia altezza (ricerca aperta, testo su più righe): ne misuro
// il bordo inferiore così riepilogo e navigazione partono sempre sotto di essa.
const dockEl = $('#dock');
function syncDockSpace() {
  const bottom = Math.ceil(dockEl.getBoundingClientRect().bottom);
  if (bottom > 0) document.documentElement.style.setProperty('--dock-bottom', bottom + 'px');
}
if ('ResizeObserver' in window) new ResizeObserver(syncDockSpace).observe(dockEl);
window.addEventListener('resize', syncDockSpace);
syncDockSpace();

/** Rende utilizzabile come partenza la posizione mostrata dal pallino blu. */
function applyMyLocation(fix: Pt & { accuracy?: number }) {
  state.myLoc = { lat: fix.lat, lon: fix.lon };
  if (state.start) return; // una partenza scelta dall'utente ha la precedenza

  const acc = fix.accuracy ?? 9999;
  const label = acc > 120
    ? `Posizione attuale (±${Math.round(acc)} m)`
    : 'Posizione attuale';
  setPoint('start', { lat: fix.lat, lon: fix.lon }, label);
  if (state.end) compute().catch(() => {});
  else {
    setArm('end');
    showHint('Posizione impostata: scegli la destinazione');
  }
}

/**
 * Ottiene la posizione GPS corrente (stile Maps: "dove sono").
 * Su telefono il primo fix può richiedere 10-20 s: aspetto una posizione
 * buona, poi uso la migliore disponibile. Non rifiuto subito una posizione
 * discreta solo perché è arrivata dopo pochi secondi.
 */
function getMyLocation(onProgress?: (accuracy: number) => void): Promise<Pt & { accuracy: number }> {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) { reject(new Error('GPS non disponibile')); return; }

    let best: (Pt & { accuracy: number }) | null = null;
    let watch: number | null = null;
    let settled = false;
    let useBestTimer = 0;
    let giveUpTimer = 0;
    let coarseTimer = 0;

    const finish = (err?: unknown) => {
      if (settled) return;
      settled = true;
      if (watch != null) navigator.geolocation.clearWatch(watch);
      window.clearTimeout(useBestTimer);
      window.clearTimeout(giveUpTimer);
      window.clearTimeout(coarseTimer);
      if (best) resolve(best);
      else reject(err instanceof Error ? err : new Error('Posizione non disponibile'));
    };

    const take = (pos: GeolocationPosition) => {
      const acc = Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : 9999;
      const fix = { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: acc };
      if (!best || acc < best.accuracy) best = fix;
      onProgress?.(acc);
      // buona precisione: non serve continuare a scaldare il GPS
      if (acc <= 60) finish();
      // solo posizioni grossolane: concedo 6 s per affinare, poi uso la migliore
      if (acc > 500 && !coarseTimer) coarseTimer = window.setTimeout(() => finish(), 6000);
    };

    const fail = (err: GeolocationPositionError) => {
      // permesso negato: inutile aspettare, l'utente deve sbloccarlo
      if (err.code === err.PERMISSION_DENIED) finish(new Error('Permesso posizione negato'));
      // TIMEOUT / UNAVAILABLE: il watch può ancora arrivare, continuo ad attendere
    };

    // watch + richiesta singola: su Android e iOS insieme sbloccano prima il fix
    watch = navigator.geolocation.watchPosition(take, fail, {
      enableHighAccuracy: true, maximumAge: 0, timeout: 25000
    });
    navigator.geolocation.getCurrentPosition(take, fail, {
      enableHighAccuracy: true, maximumAge: 0, timeout: 25000
    });

    // dopo 15 s accetto il migliore fix arrivato (anche se non perfetto)…
    useBestTimer = window.setTimeout(() => { if (best) finish(); }, 15000);
    // …e oltre 30 s mi arrendo (GPS spento o posizione bloccata).
    giveUpTimer = window.setTimeout(() => finish(new Error('GPS non disponibile')), 30000);
  });
}

/** Usa la posizione corrente come partenza (se disponibile) e calcola il percorso. */
async function useMyLocationAsStart(which: 'start' | 'end' = 'start'): Promise<boolean> {
  if (state.locating) return false;
  const before = state[which];
  state.locating = true;
  const armBtn = $('#field-' + (which === 'start' ? 'a' : 'b'));
  armBtn.classList.add('armed');
  try {
    showHint('Cerco la tua posizione…');
    const fix = await getMyLocation((acc) => {
      if (acc <= 300) showHint(`GPS: precisione ±${Math.round(acc)} m…`);
      else showHint(`GPS: segnale debole (±${Math.round(acc)} m)…`);
    });
    state.myLoc = { lat: fix.lat, lon: fix.lon };

    // se mentre aspettavo il GPS l'utente ha scelto un punto, rispetto la sua scelta
    if (state[which] !== before) return true;

    // ScooterMI copre Milano: una posizione fuori città non è una partenza valida.
    if (haversine(CITY.lat, CITY.lng, fix.lat, fix.lon) > 25000) {
      showHint('Sei fuori da Milano: tocca la mappa per scegliere la partenza.');
      return false;
    }
    // Con un errore enorme il punto sarebbe fuorviante: meglio chiedere la mappa.
    if (fix.accuracy > 500) {
      showHint(`Posizione troppo imprecisa (±${Math.round(fix.accuracy)} m): tocca la mappa per la partenza.`);
      return false;
    }

    const label = fix.accuracy > 120
      ? `Posizione attuale (±${Math.round(fix.accuracy)} m)`
      : 'Posizione attuale';
    setPoint(which, { lat: fix.lat, lon: fix.lon }, label);
    if (state.start && state.end) await compute();
    else showHint('Seleziona ora l\'altro punto');
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    showHint(/posizione bloccata|permesso/i.test(msg)
      ? 'Posizione bloccata: consenti la Posizione per ScooterMI nelle impostazioni.'
      : 'GPS non disponibile: attiva la posizione del telefono e riprova.');
    return false;
  } finally {
    state.locating = false;
    armBtn.classList.remove('armed');
  }
}

// ------------------------------------------------------------------ percorso
const btnGo = $('#btn-go') as HTMLButtonElement;
btnGo.addEventListener('click', () => compute().catch((err) => showHint(String(err.message || err))));

async function compute() {
  if (!state.start || !state.end) return;
  const g = await ensureGraph();

  // il nodo più vicino può essere cieco (senso unico, vicolo): provo i primi quattro
  const starts = snapMany(g, state.start.lat, state.start.lon, 4);
  const ends = snapMany(g, state.end.lat, state.end.lon, 4);
  const combos = makeCombos(g, starts, ends);

  state.alts = null;
  state.alt = null;
  state.paveFailed = false;

  let choice = chooseRoute(g, combos);
  let usedFallback = false;

  // Se quei nodi non sono collegati (click su una particella isolata, fuori
  // dalla rete, o nodo di sola uscita), riparto dai punti più vicini che
  // appartengono davvero alla stessa componente del grafo.
  if (!choice.r) {
    usedFallback = true;
    showHint('Nessun percorso diretto: cerco il punto più vicino…');
    await new Promise((resolve) => setTimeout(resolve, 0));
    const gidx = state.gindex || (state.gindex = buildGraphIndex(g));
    const fallback = connectableCombos(
      g, gidx,
      state.start.lat, state.start.lon,
      state.end.lat, state.end.lon,
      4
    );
    choice = chooseRoute(g, fallback);
  }

  const opts = { vehicle: state.vehicle, pave: state.pave };

  // Ultimo ripiego: il punto di partenza più vicino che può davvero
  // raggiungere l'arrivo. Serve quando il click cade fuori dalla rete o su
  // una strada a senso unico che porta lontano dalla destinazione.
  if (!choice.r) {
    const gidx = state.gindex || (state.gindex = buildGraphIndex(g));
    const endsMain = nearestNodes(g, state.end.lat, state.end.lon, 8,
      (i) => gidx.comp[i] === gidx.main && gidx.hasIn[i] === 1);
    if (endsMain.length) {
      const rev = state.rev || (state.rev = buildReverse(g));
      const reach = reachableTo(g, rev, endsMain, opts);
      const startsNear = nearestNodes(g, state.start.lat, state.start.lon, 6,
        (i) => reach[i] === 1 && g.offset[i] !== g.offset[i + 1]);
      if (startsNear.length) choice = chooseRoute(g, makeCombos(g, startsNear, endsMain));
    }
  }

  if (!choice.r) {
    const gidx = state.gindex || (state.gindex = buildGraphIndex(g));
    const startsMain = nearestNodes(g, state.start.lat, state.start.lon, 8,
      (i) => gidx.comp[i] === gidx.main && g.offset[i] !== g.offset[i + 1]);
    if (startsMain.length) {
      const reach = reachableFrom(g, startsMain, opts);
      const endsNear = nearestNodes(g, state.end.lat, state.end.lon, 6,
        (i) => reach[i] === 1 && gidx.hasIn[i] === 1);
      if (endsNear.length) choice = chooseRoute(g, makeCombos(g, startsMain, endsNear));
    }
  }

  state.alts = choice.alts || null;
  state.alt = choice.alt || null;
  state.paveFailed = !!choice.paveFailed;

  if (!choice.r) { showHint('Nessun percorso trovato'); return; }
  if (usedFallback) showHint('Percorso agganciato al punto più vicino');
  setRoute(choice.r, true);
}

interface RouteChoice {
  r: RouteResult | null;
  alts?: { fast: RouteResult; noPave: RouteResult | null };
  alt?: Alt | null;
  paveFailed?: boolean;
}

function makeCombos(g: Graph, starts: number[], ends: number[]): RouteCombo[] {
  const combos: RouteCombo[] = [];
  for (const a of starts) for (const b of ends) {
    if (a === b) continue;
    const da = haversine(g.lat[a] / 1e7, g.lon[a] / 1e7, state.start!.lat, state.start!.lon);
    const db = haversine(g.lat[b] / 1e7, g.lon[b] / 1e7, state.end!.lat, state.end!.lon);
    combos.push({ a, b, d: da + db });
  }
  combos.sort((x, y) => x.d - y.d);
  return combos;
}

/** Sceglie il percorso in base alla modalità pavé, con eventuali alternative. */
function chooseRoute(g: Graph, combos: RouteCombo[]): RouteChoice {
  if (state.pave === 'ifCheap') {
    // Due percorsi: quello "solo lunghi" e quello completamente senza pavé.
    const pair = bestPair(g, combos);
    if (!pair) return { r: null };
    if (pair.noPave && pair.fast.paveMeters > 0) {
      const auto: Alt = paveDetourOk(pair.fast, pair.noPave) ? 'noPave' : 'fast';
      const pick = state.altPref || auto;
      return { r: pick === 'noPave' ? pair.noPave : pair.fast, alts: pair, alt: pick };
    }
    return { r: pair.fast };
  }

  if (state.pave === 'never') {
    // Nessun compromesso: se il percorso pulito non esiste, si dice.
    const clean = bestRoute(g, combos, 'ignore', true);
    if (clean) return { r: clean, alt: 'noPave' };
    const r = bestRoute(g, combos, 'ifLong');
    return { r, paveFailed: !!r };
  }

  return { r: bestRoute(g, combos, state.pave) };
}

/** Primo percorso valido tra le combinazioni di nodi agganciati. */
function bestRoute(g: Graph, combos: RouteCombo[], pave: PaveMode, avoidPave = false): RouteResult | null {
  for (const c of combos) {
    const r = findRoute(g, c.a, c.b, { vehicle: state.vehicle, pave, avoidPave });
    if (r) return r;
  }
  return null;
}

/**
 * "Se conviene": percorso veloce e percorso senza pavé.
 * Il secondo viene cercato prima sugli stessi nodi agganciati del primo,
 * così il confronto è onesto; solo se lì non esiste si prova altrove.
 */
function bestPair(g: Graph, combos: RouteCombo[]) {
  let fast: RouteResult | null = null;
  let fastCombo = -1;
  for (let i = 0; i < combos.length; i++) {
    const r = findRoute(g, combos[i].a, combos[i].b, { vehicle: state.vehicle, pave: 'ifLong' });
    if (r) { fast = r; fastCombo = i; break; }
  }
  if (!fast) return null;

  const order = [combos[fastCombo], ...combos.filter((_, i) => i !== fastCombo)];
  let noPave: RouteResult | null = null;
  for (const c of order) {
    const r = findRoute(g, c.a, c.b, { vehicle: state.vehicle, pave: 'ignore', avoidPave: true });
    if (r) { noPave = r; break; }
  }
  return { fast, noPave };
}

/** Mostra un percorso, aggiorna riepilogo e link. */
function setRoute(r: RouteResult, fit = false) {
  const g = state.graph;
  if (!g) return;
  state.route = r;
  const coords: [number, number][] = r.path.map((i) => [g.lon[i] / 1e7, g.lat[i] / 1e7]);
  state.lastCoords = coords;
  drawRoute(g, coords, r);
  renderSummary();

  if (fit) fitRoute(coords);
}

/** Inquadra il percorso lasciando libera la parte coperta dal riepilogo. */
function fitRoute(coords: [number, number][]) {
  const bnd = new LngLatBounds();
  for (const c of coords) bnd.extend(c);
  const sheet = $('#summary');
  const rect = sheet.hidden ? null : sheet.getBoundingClientRect();
  const top = 112;
  const bottom = rect
    ? Math.min(Math.max(innerHeight - rect.top + 14, 180), Math.floor(innerHeight * .66))
    : 130;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  map.fitBounds(bnd, {
    padding: { top, bottom, left: 36, right: 36 },
    duration: reduce ? 0 : 600
  });
}

function selectAlt(alt: Alt) {
  if (!state.alts) return;
  const r = alt === 'noPave' ? state.alts.noPave : state.alts.fast;
  if (!r) return;
  state.alt = alt;
  state.altPref = alt;
  // Con i dettagli aperti non sposto la mappa: l'utente sta leggendo.
  setRoute(r, summaryEl.classList.contains('collapsed'));
}

// ---------------------------------------------------------------- navigazione
const navEl = $('#nav');
const navInstr = $('#nav-instr');
const navNext = $('#nav-next');
const navIcon = $('#nav-icon');
const navRem = $('#nav-rem');
const navEta = $('#nav-eta');
const navSpeed = $('#nav-speed');
const navRecenter = $('#nav-recenter') as HTMLButtonElement;

function navDotEl() {
  const d = document.createElement('div');
  d.className = 'nav-dot';
  const head = document.createElement('div');
  head.className = 'heading';
  const core = document.createElement('div');
  core.className = 'core';
  d.append(head, core);
  return d;
}

function clockTime(ms: number) {
  return new Date(ms).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
}

async function acquireWakeLock() {
  const wl = (navigator as any).wakeLock;
  if (!wl || typeof wl.request !== 'function') return;
  try { live.wake = await wl.request('screen'); } catch { live.wake = null; }
}

function releaseWakeLock() {
  try { live.wake?.release?.(); } catch { /* niente wake lock */ }
  live.wake = null;
}

async function startNavigation() {
  const g = state.graph;
  const r = state.route;
  const coords = state.lastCoords;
  if (live.active || !g || !r || !coords) return;

  // Stile Maps: parto dalla posizione GPS corrente (o dall'ultima nota).
  // Il watch qui sotto porta subito il primo fix e aggiorna mappa e puntino.
  const myLoc: Pt = state.myLoc ?? state.start ?? { lat: coords[0][1], lon: coords[0][0] };

  live.active = true;
  live.follow = true;
  live.route = buildNavRoute(g, r);
  live.proj = null;
  live.progress = 0;
  live.seg = 0;
  live.heading = 0;
  live.speed = null;
  live.last = null;
  live.offCount = 0;
  live.lastReroute = 0;
  live.startedAt = Date.now();
  live.arrived = false;

  document.body.classList.add('navigating');
  navEl.hidden = false;
  navInstr.textContent = 'Cerco il segnale GPS…';
  navNext.textContent = '';
  navIcon.textContent = '↑';
  navRem.textContent = '—';
  navEta.textContent = '—';
  navSpeed.textContent = '—';
  navRecenter.hidden = true;

  live.marker = new maplibregl.Marker({ element: navDotEl(), anchor: 'center' })
    .setLngLat([myLoc.lon, myLoc.lat])
    .addTo(map);
  (map.getSource('route-alt') as any)?.setData(EMPTY);

  // Zoom sulla posizione attuale, non solo sul punto del percorso.
  map.easeTo({
    center: [myLoc.lon, myLoc.lat],
    zoom: Math.max(map.getZoom(), 16),
    bearing: 0,
    pitch: 0,
    duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 600
  });

  if (!('geolocation' in navigator)) {
    navInstr.textContent = 'GPS non disponibile';
    navNext.textContent = 'Questo dispositivo non espone la posizione.';
  } else {
    live.watch = navigator.geolocation.watchPosition(onFix, onGeoError, {
      enableHighAccuracy: true,
      maximumAge: 1000,
      timeout: 15000
    });
  }
  void acquireWakeLock();
}

function stopNavigation(arrived = false) {
  if (!live.active) return;
  live.active = false;
  live.arrived = false;

  if (live.watch != null) {
    navigator.geolocation.clearWatch(live.watch);
    live.watch = null;
  }
  live.marker?.remove();
  live.marker = null;
  releaseWakeLock();

  document.body.classList.remove('navigating');
  navEl.hidden = true;

  // Ridisegna il percorso (e l'eventuale alternativa) e riapre il riepilogo.
  if (state.route && state.lastCoords) setRoute(state.route, true);
  if (arrived) showHint('Sei arrivato a destinazione');
}

function onGeoError(err: GeolocationPositionError | Error) {
  if (!live.active) return;
  const denied = 'code' in err && err.code === 1;
  navInstr.textContent = denied ? 'Posizione non consentita' : 'GPS non disponibile';
  navNext.textContent = denied
    ? 'Abilita la posizione nelle impostazioni del browser, poi riavvia la navigazione.'
    : 'Cerco di nuovo il segnale…';
  navIcon.textContent = '⚠';
}

function updateNavUI() {
  const route = live.route;
  if (!live.active || !route) return;

  navRem.textContent = formatDistance(Math.max(0, route.distance - live.progress));
  navSpeed.textContent = String(Math.round((live.speed ?? 0) * 3.6));

  if (live.proj) {
    const secs = remainingSeconds(route, live.proj);
    navEta.textContent = clockTime(Date.now() + secs * 1000);
  }

  const next = nextStep(route.steps, live.progress);
  if (next) {
    const text = instructionText(next, Math.max(0, next.at - live.progress));
    if (navInstr.textContent !== text) navInstr.textContent = text;
    navIcon.textContent = turnGlyph(next.kind);
  }

  const cur = currentStep(route.steps, live.progress);
  const sub = cur && cur.name ? `Su ${cur.name}` : '';
  if (navNext.textContent !== sub) navNext.textContent = sub;
}

function checkArrival(proj: Projection) {
  const route = live.route;
  if (!route || live.arrived) return;
  if (route.distance - proj.along > 25 || proj.off > 60) return;

  live.arrived = true;
  navInstr.textContent = 'Sei arrivato';
  navNext.textContent = state.endLabel || 'Destinazione';
  navRem.textContent = '0 m';
  navSpeed.textContent = '0';
  window.setTimeout(() => { if (live.arrived) stopNavigation(true); }, 2200);
}

function checkOffRoute(lat: number, lon: number, proj: Projection, accuracy: number) {
  if (Date.now() - live.startedAt < 10000 || accuracy > 80) return;
  if (proj.off > 55) live.offCount++;
  else live.offCount = 0;
  if (live.offCount < 3) return;

  live.offCount = 0;
  if (Date.now() - live.lastReroute < 8000) return;
  live.lastReroute = Date.now();
  void reroute(lat, lon);
}

async function reroute(lat: number, lon: number) {
  const g = state.graph;
  const old = state.route;
  if (!g || !old || !live.active) return;

  navNext.textContent = 'Fuori percorso: ricalcolo…';
  const opts = {
    vehicle: state.vehicle,
    pave: state.pave === 'ifCheap' ? 'ifLong' as PaveMode : state.pave,
    avoidPave: state.pave === 'never'
  };
  const starts = snapMany(g, lat, lon, 4);
  const dest = old.path[old.path.length - 1];

  let r: RouteResult | null = null;
  for (const a of starts) {
    if (a === dest) continue;
    r = findRoute(g, a, dest, opts);
    if (r) break;
  }
  if (!r && state.end) {
    const ends = snapMany(g, state.end.lat, state.end.lon, 4);
    for (const a of starts) {
      for (const b of ends) {
        if (a === b) continue;
        r = findRoute(g, a, b, opts);
        if (r) break;
      }
      if (r) break;
    }
  }
  if (!r) {
    navNext.textContent = 'Fuori percorso: nessuna alternativa';
    return;
  }

  const coords: [number, number][] = r.path.map((i) => [g.lon[i] / 1e7, g.lat[i] / 1e7]);
  state.route = r;
  state.lastCoords = coords;
  state.alts = null;
  state.alt = null;
  live.route = buildNavRoute(g, r);
  live.proj = null;
  live.progress = 0;
  live.seg = 0;
  live.offCount = 0;
  drawRoute(g, coords, r);
  updateNavUI();
  showHint('Percorso ricalcolato');
}

function onFix(pos: GeolocationPosition) {
  const coords = state.lastCoords;
  const route = live.route;
  if (!live.active || !coords || !route) return;

  const c = pos.coords;
  const lat = c.latitude, lon = c.longitude;
  const accuracy = c.accuracy ?? 0;
  const now = pos.timestamp || Date.now();
  const prev = live.last;
  const dt = prev ? (now - prev.t) / 1000 : 0;
  const moved = prev ? haversine(prev.lat, prev.lon, lat, lon) : 0;

  let speed = c.speed;
  if (speed == null || !isFinite(speed)) speed = dt > 0.5 ? moved / dt : null;
  live.speed = speed != null && isFinite(speed) ? Math.max(0, speed) : null;

  if (speed != null && speed > 0.8 && c.heading != null && isFinite(c.heading)) {
    live.heading = c.heading;
  } else if (prev && moved > 3) {
    live.heading = bearingBetween(prev.lat, prev.lon, lat, lon);
  }

  live.marker?.setLngLat([lon, lat]);
  const el = live.marker?.getElement();
  if (el) {
    el.classList.toggle('weak', accuracy > 50);
    const head = el.querySelector('.heading') as HTMLElement | null;
    if (head) head.style.transform = `rotate(${live.heading}deg)`;
  }

  const proj = projectOnRoute(coords, route.cum, lat, lon, live.seg, 45, 8);
  if (proj) {
    live.proj = proj;
    live.seg = proj.index;
    live.progress = proj.along;
    updateNavUI();
    checkArrival(proj);
    if (!live.arrived) checkOffRoute(lat, lon, proj, accuracy);
  }

  if (live.follow) {
    // Zoom fisso e mappa ruotata nella direzione di marcia (stile Maps).
    map.easeTo({
      center: [lon, lat],
      zoom: 16,
      bearing: (360 - live.heading) % 360,
      duration: 300,
      essential: true
    });
  }

  live.last = { lat, lon, t: now };
}

map.on('dragstart', () => {
  if (!live.active) return;
  live.follow = false;
  navRecenter.hidden = false;
});

navRecenter.addEventListener('click', () => {
  live.follow = true;
  navRecenter.hidden = true;
  if (live.last) {
    map.easeTo({
      center: [live.last.lon, live.last.lat],
      zoom: 16,
      bearing: (360 - live.heading) % 360,
      duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 500
    });
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && live.active && !live.wake) void acquireWakeLock();
});

$('#sum-nav').addEventListener('click', () => { void startNavigation(); });
$('#nav-stop').addEventListener('click', () => stopNavigation(false));
$('#nav-exit').addEventListener('click', () => stopNavigation(false));

/** Disegna il percorso spezzandolo tra tratti normali e tratti in pavé. */
function drawRoute(g: Graph, coords: [number, number][], r: RouteResult) {
  if (!r.arcs.length) return;
  const features: any[] = [];
  const paveOf = (k: number) => (g.flags[r.arcs[k]] & F_PAVE ? 1 : 0);

  let curPave = paveOf(0);
  let cur: [number, number][] = [coords[0], coords[1]];

  for (let k = 1; k < r.arcs.length; k++) {
    const p = paveOf(k);
    if (p !== curPave) {
      features.push(feature(cur, curPave));
      cur = [coords[k]];
      curPave = p;
    }
    cur.push(coords[k + 1]);
  }
  features.push(feature(cur, curPave));

  (map.getSource('route') as any)?.setData({ type: 'FeatureCollection', features });

  // In "Se conviene" l'altro percorso resta visibile, tratteggiato.
  // Durante la navigazione mostro solo quello che stai seguendo.
  const other = !live.active && state.alts
    ? (state.alt === 'fast' ? state.alts.noPave : state.alts.fast)
    : null;
  setAltRoute(g, other && other !== r ? other : null);
}

function setAltRoute(g: Graph, r: RouteResult | null) {
  const src = map.getSource('route-alt') as any;
  if (!src) return;
  if (!r) { src.setData(EMPTY); return; }
  const coords: [number, number][] = r.path.map((i) => [g.lon[i] / 1e7, g.lat[i] / 1e7]);
  src.setData({
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      properties: {},
      geometry: { type: 'LineString', coordinates: coords }
    }]
  });
}

function feature(coords: [number, number][], pave: number) {
  return {
    type: 'Feature' as const,
    properties: { pave },
    geometry: { type: 'LineString' as const, coordinates: coords }
  };
}

type AlertKind = 'warn' | 'danger' | 'good';

function alertEl(kind: AlertKind, title: string, body: string, sub = '') {
  const d = document.createElement('div');
  d.className = 'alert ' + kind;
  const t = document.createElement('strong');
  t.textContent = title;
  const b = document.createElement('span');
  b.textContent = body;
  d.append(t, b);
  if (sub) {
    const s = document.createElement('span');
    s.className = 'sub';
    s.textContent = sub;
    d.appendChild(s);
  }
  return d;
}

function addAlert(kind: AlertKind, title: string, body: string, sub = '') {
  $('#sum-warn').appendChild(alertEl(kind, title, body, sub));
}

function renderWarnings(coords: [number, number][]) {
  const box = $('#sum-warn');
  box.innerHTML = '';
  if (!state.zones) return;

  // Area B e Area C hanno le stesse regole per le moto: se il percorso
  // attraversa tutte e due, un solo avviso è più chiaro di due identici.
  const areas = zonesCrossed(coords, [...state.zones.areaB, ...state.zones.areaC]);
  if (areas.length) {
    const hasB = areas.some((z) => z.props.tipo === 'AREA_B');
    const hasC = areas.some((z) => z.props.tipo === 'AREA_C');
    const name = hasB && hasC ? 'Area B e C' : hasC ? 'Area C' : 'Area B';

    const st = euroStatus(state.euro);
    const kind: AlertKind = st.state === 'banned' ? 'danger' : st.state === 'ok' ? 'good' : 'warn';
    const body = st.state === 'unknown'
      ? st.short
      : `${EURO_LABEL[state.euro]}: ${st.short}`;

    let sub = '';
    if (st.state === 'banned') {
      sub = (areaOpen() ? 'Ora il divieto è attivo.' : 'Ora il divieto non è attivo.')
        + ' Lun–ven 7:30–19:30, festivi esclusi.';
    } else if (st.state === 'future') {
      sub = 'Da quella data vale lun–ven 7:30–19:30, festivi esclusi.';
    } else if (st.state === 'unknown') {
      sub = 'Divieto attivo lun–ven 7:30–19:30, festivi esclusi.';
    }
    addAlert(kind, name, body, sub);
  }

  // ZTL: dico subito se le moto sono ammesse, leggendolo dalle deroghe.
  const seen = new Set<string>();
  const hits: ZonePoly[] = [];
  for (const z of zonesCrossed(coords, state.zones.ztl, 1)) {
    const key = z.props.id_amat != null
      ? 'id:' + z.props.id_amat
      : 'n:' + (z.props.nome || '') + '|' + z.bbox.join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    hits.push(z);
  }
  // prima quelle vietate: sono le più importanti
  hits.sort((a, b) => Number(motoAllowed(a)) - Number(motoAllowed(b)));

  for (const z of hits) {
    const ok = motoAllowed(z);
    const raw = (z.props.nome || '').trim();
    const title = /^ztl\b/i.test(raw) ? raw : `ZTL ${raw || 'senza nome'}`;
    const hours = zoneHours(z);
    const body = ok
      ? 'Moto ammesse al transito.'
      : hours ? 'Moto non ammesse quando è attiva.'
      : 'Moto non ammesse, salvo permesso o deroga.';
    addAlert(ok ? 'good' : 'warn', title, body, hours);
  }
}

function altSummary(r: RouteResult) {
  const bits = [`${(r.distance / 1000).toFixed(1)} km`, `${Math.round(r.duration / 60)} min`];
  bits.push(r.paveMeters > 0 ? `${Math.round(r.paveMeters)} m di pavé` : 'niente pavé');
  return bits.join(' · ');
}

const summaryEl = $('#summary');
const sumToggle = $('#sum-toggle');

function setSummaryCollapsed(collapsed: boolean) {
  summaryEl.classList.toggle('collapsed', collapsed);
  sumToggle.textContent = collapsed ? 'Dettagli ▾' : 'Meno ▴';
  sumToggle.setAttribute('aria-expanded', String(!collapsed));
  sumToggle.setAttribute('aria-label', collapsed ? 'Mostra dettagli' : 'Nascondi dettagli');
}

sumToggle.addEventListener('click', () => {
  setSummaryCollapsed(!summaryEl.classList.contains('collapsed'));
});

function renderAlternatives() {
  const box = $('#sum-alts');
  box.innerHTML = '';
  box.hidden = !state.alts;

  // Quando c'è da scegliere, il riepilogo parte compatto: si vede la mappa.
  if (state.alts && !summaryEl.dataset.altAuto) {
    summaryEl.dataset.altAuto = '1';
    setSummaryCollapsed(true);
  } else if (!state.alts && summaryEl.dataset.altAuto) {
    delete summaryEl.dataset.altAuto;
    setSummaryCollapsed(false);
  }

  if (!state.alts) return;

  const title = document.createElement('span');
  title.className = 'alt-title';
  title.textContent = 'Quale percorso?';

  const list = document.createElement('div');
  list.className = 'alt-list';
  const mk = (alt: Alt, label: string, r: RouteResult) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'alt' + (state.alt === alt ? ' on' : '');
    b.setAttribute('aria-pressed', String(state.alt === alt));
    const t = document.createElement('strong');
    t.textContent = label;
    const s = document.createElement('span');
    s.textContent = altSummary(r);
    b.append(t, s);
    b.addEventListener('click', () => selectAlt(alt));
    return b;
  };
  list.append(mk('noPave', 'Senza pavé', state.alts.noPave!));
  list.append(mk('fast', 'Più veloce', state.alts.fast));

  const extra = state.alts.noPave!.duration - state.alts.fast.duration;
  const diff = Math.abs(extra) < 30
    ? 'stesso tempo'
    : Math.abs(Math.round(extra / 60)) + ' min ' + (extra > 0 ? 'in più' : 'in meno');

  const hint = document.createElement('p');
  hint.className = 'sum-hint';
  hint.textContent = `Senza pavé: ${diff} rispetto al percorso veloce.`;
  box.append(title, list, hint);
}

function renderRouteNotes() {
  const box = $('#sum-notes');
  box.innerHTML = '';
  if (!state.route) return;

  if (state.paveFailed) {
    box.appendChild(alertEl('danger', 'Pavé non evitabile',
      `Nessun percorso senza pavé: il migliore ne ha ${Math.round(state.route.paveMeters)} m.`,
      'Cambia preferenza: scegli "Se conviene" o "Non conta".'));
  } else if (state.pave === 'ifCheap' && state.route.paveMeters > 0 && !state.alts) {
    box.appendChild(alertEl('warn', 'Nessun percorso senza pavé',
      'Non c\'è un giro alternativo completamente libero dal pavé.',
      'Uso "Solo lunghi": evito i tratti oltre 100 m.'));
  }
}

function renderSummary() {
  const r = state.route;
  const coords = state.lastCoords;
  if (!r || !coords) return;
  const sheet = $('#summary');
  sheet.hidden = false;

  const mins = Math.round(r.duration / 60);
  $('#sum-time').textContent = mins < 60 ? mins + ' min' : Math.floor(mins / 60) + 'h ' + (mins % 60) + 'm';
  $('#sum-dist').textContent = (r.distance / 1000).toFixed(1) + ' km';

  const tags = $('#sum-tags');
  tags.innerHTML = '';
  const add = (text: string, cls = '') => {
    const s = document.createElement('span');
    s.className = 'tag ' + cls;
    s.textContent = text;
    tags.appendChild(s);
  };

  if (r.paveMeters > 0) add(Math.round(r.paveMeters) + ' m di pavé', 'warn');
  else add('niente pavé', 'good');
  if (r.psvMeters > 0) add(Math.round(r.psvMeters) + ' m in corsia riservata', 'good');

  renderAlternatives();
  renderRouteNotes();
  renderWarnings(coords);
}

/** Nasconde il riepilogo e cancella la linea del percorso dalla mappa. */
function clearRoute() {
  const sheet = $('#summary');
  if (sheet) sheet.hidden = true;
  (map.getSource('route') as any)?.setData(EMPTY);
  (map.getSource('route-alt') as any)?.setData(EMPTY);
  state.route = null;
  state.lastCoords = null;
  state.alts = null;
  state.alt = null;
  delete summaryEl.dataset.altAuto;
  setSummaryCollapsed(false);
}

$('#sum-close').addEventListener('click', () => {
  clearRoute();
});

// ------------------------------------------------------------------ controlli
function bindSeg(id: string, attr: string, onPick: (v: string) => void) {
  const seg = $(id);
  seg.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b) return;
    seg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    onPick(b.dataset[attr]!);
  });
}

bindSeg('#seg-vehicle', 'v', (v) => {
  state.vehicle = v as Vehicle;
  localStorage.setItem('vehicle', v);
  if (state.route) compute().catch(() => {});
});

const PAVE_DESC: Record<PaveMode, string> = {
  ignore: 'Il pavé non conta: sceglie il percorso più veloce.',
  ifLong: `Evita solo i tratti di pavé oltre ${PAVE_THRESHOLD_M} m; quelli brevi restano.`,
  ifCheap: 'Evita tutto il pavé se il giro alternativo allunga poco; altrimenti evita solo i tratti lunghi.',
  never: 'Nessun metro di pavé: se non esiste un percorso pulito, te lo dice.'
};

function updatePaveHint() {
  $('#pave-desc').textContent = PAVE_DESC[state.pave];
}

bindSeg('#seg-pave', 'p', (v) => {
  state.pave = v as PaveMode;
  state.altPref = null;
  localStorage.setItem('pave', v);
  updatePaveHint();
  if (state.route) compute().catch(() => {});
});

// stato iniziale dei bottoni
$('#seg-vehicle').querySelectorAll('button').forEach((b) => {
  b.classList.toggle('on', (b as HTMLElement).dataset.v === state.vehicle);
});
$('#seg-pave').querySelectorAll('button').forEach((b) => {
  b.classList.toggle('on', (b as HTMLElement).dataset.p === state.pave);
});
updatePaveHint();

const euroSel = $('#sel-euro') as HTMLSelectElement;

function updateEuroHint() {
  const st = euroStatus(state.euro);
  $('#euro-desc').textContent = st.state === 'unknown'
    ? 'Lo trovi sul libretto, campo V9.'
    : st.short;
}

function syncEuro() {
  euroSel.value = state.euro;
  updateEuroHint();
}

euroSel.addEventListener('change', () => {
  state.euro = isEuroClass(euroSel.value) ? euroSel.value : 'unknown';
  localStorage.setItem('euro', state.euro);
  updateEuroHint();
  if (state.lastCoords) renderWarnings(state.lastCoords);
});

syncEuro();

// ------------------------------------------------------------------ salvati e link
type Saved = {
  id: string; name: string;
  a: Pt; b: Pt; al: string; bl: string;
  v: Vehicle; p: PaveMode; e: EuroClass;
  pa?: Alt;
  km: number; min: number; ts: number;
};

const readSaved = (): Saved[] => {
  try { return JSON.parse(localStorage.getItem('saved') || '[]'); } catch { return []; }
};
const writeSaved = (list: Saved[]) => localStorage.setItem('saved', JSON.stringify(list));

function syncSeg(sel: string, attr: string, value: string) {
  document.querySelectorAll(`${sel} button`).forEach((b) => {
    b.classList.toggle('on', (b as HTMLElement).dataset[attr] === value);
  });
}

/** Il link contiene sempre il percorso corrente: condividerlo è un click. */
function syncHash() {
  if (!state.start || !state.end) return;
  const p = new URLSearchParams();
  p.set('a', state.start.lat.toFixed(5) + ',' + state.start.lon.toFixed(5));
  p.set('b', state.end.lat.toFixed(5) + ',' + state.end.lon.toFixed(5));
  if (state.startLabel) p.set('al', state.startLabel);
  if (state.endLabel) p.set('bl', state.endLabel);
  p.set('v', state.vehicle);
  p.set('p', state.pave);
  p.set('e', state.euro);
  if (state.pave === 'ifCheap' && state.alts && state.alt) p.set('pa', state.alt);
  history.replaceState(null, '', '#' + p.toString());
}

/** Legge un percorso dal link. Restituisce true se c'era qualcosa da caricare. */
function applyHash(): boolean {
  if (location.hash.length < 2) return false;
  const p = new URLSearchParams(location.hash.slice(1));
  const pt = (s: string | null): Pt | null => {
    if (!s) return null;
    const [la, lo] = s.split(',').map(Number);
    return isFinite(la) && isFinite(lo) ? { lat: la, lon: lo } : null;
  };
  const a = pt(p.get('a')), b = pt(p.get('b'));
  if (!a || !b) return false;

  // Un link salvato con la partenza GPS di una sessione precedente non deve
  // riproporre una posizione vecchia: meglio ripartire dalla posizione reale.
  const al = p.get('al') || '';
  if (/^(posizione attuale|dove sono)/i.test(al)) {
    history.replaceState(null, '', location.pathname + location.search);
    return false;
  }

  const v = p.get('v');
  if (v === 'cc50' || v === 'cc125plus') { state.vehicle = v; syncSeg('#seg-vehicle', 'v', v); }
  const pv = p.get('p');
  if (pv === 'ignore' || pv === 'ifLong' || pv === 'ifCheap' || pv === 'never') {
    state.pave = pv;
    syncSeg('#seg-pave', 'p', pv);
    updatePaveHint();
  }
  const pa = p.get('pa');
  state.altPref = pa === 'fast' || pa === 'noPave' ? pa : null;
  const ev = p.get('e');
  if (isEuroClass(ev)) {
    state.euro = ev;
    syncEuro();
  }

  setPoint('start', a, p.get('al') || undefined);
  setPoint('end', b, p.get('bl') || undefined);
  setArm('end');
  // Il percorso resta condivisibile col tasto Condividi, ma non viene
  // ripristinato automaticamente alla riapertura dell'app.
  history.replaceState(null, '', location.pathname + location.search);
  return true;
}

function routeTitle(s: Saved) {
  return s.name || `${s.al || 'A'} → ${s.bl || 'B'}`;
}

function renderSaved() {
  const box = $('#saved-list');
  const list = readSaved();
  box.innerHTML = '';
  if (!list.length) {
    box.innerHTML = '<div class="empty">Nessun percorso salvato. Calcola un percorso e tocca "Salva percorso".</div>';
    return;
  }
  for (const s of list) {
    const row = document.createElement('div');
    row.className = 'saved-item';

    const grow = document.createElement('div');
    grow.className = 'grow';
    const nm = document.createElement('div');
    nm.className = 'name';
    nm.textContent = routeTitle(s);
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = `${s.km.toFixed(1)} km · ${s.min} min · ${s.v === 'cc50' ? '50 cc' : '125+'}`;
    grow.append(nm, meta);
    grow.addEventListener('click', () => {
      closeSaved();
      state.vehicle = s.v; state.pave = s.p;
      state.euro = isEuroClass(s.e) ? s.e : 'unknown';
      state.altPref = s.pa === 'fast' || s.pa === 'noPave' ? s.pa : null;
      syncSeg('#seg-vehicle', 'v', s.v);
      syncSeg('#seg-pave', 'p', s.p);
      updatePaveHint();
      syncEuro();
      setPoint('start', s.a, s.al || undefined);
      setPoint('end', s.b, s.bl || undefined);
      setArm('end');
      compute().catch(() => {});
    });

    const del = document.createElement('button');
    del.className = 'del';
    del.textContent = '×';
    del.setAttribute('aria-label', 'Elimina');
    del.addEventListener('click', () => {
      writeSaved(readSaved().filter((x) => x.id !== s.id));
      renderSaved();
    });

    row.append(grow, del);
    box.appendChild(row);
  }
}

const openSaved = () => { renderSaved(); $('#saved-panel').hidden = false; };
const closeSaved = () => { $('#saved-panel').hidden = true; };
const openSave = () => {
  if (!state.route) return;
  const input = $('#save-name') as HTMLInputElement;
  input.value = `${state.startLabel || 'A'} → ${state.endLabel || 'B'}`.slice(0, 40);
  $('#save-panel').hidden = false;
  input.focus();
  input.select();
};
const closeSave = () => { $('#save-panel').hidden = true; };

$('#btn-saved').addEventListener('click', openSaved);
$('#saved-close').addEventListener('click', closeSaved);
$('#saved-panel').addEventListener('click', (e) => { if (e.target === $('#saved-panel')) closeSaved(); });
$('#sum-save').addEventListener('click', openSave);
$('#save-close').addEventListener('click', closeSave);
$('#save-panel').addEventListener('click', (e) => { if (e.target === $('#save-panel')) closeSave(); });
$('#save-confirm').addEventListener('click', () => {
  if (!state.route || !state.start || !state.end) return;
  const name = ($('#save-name') as HTMLInputElement).value.trim();
  const s: Saved = {
    id: Date.now().toString(36),
    name,
    a: state.start, b: state.end,
    al: state.startLabel, bl: state.endLabel,
    v: state.vehicle, p: state.pave, e: state.euro,
    pa: state.pave === 'ifCheap' && state.alts && state.alt ? state.alt : undefined,
    km: state.route.distance / 1000,
    min: Math.round(state.route.duration / 60),
    ts: Date.now()
  };
  writeSaved([s, ...readSaved()].slice(0, 50));
  closeSave();
  showHint('Percorso salvato');
});
($('#save-name') as HTMLInputElement).addEventListener('keydown', (e) => {
  if (e.key === 'Enter') ($('#save-confirm') as HTMLButtonElement).click();
});

$('#sum-share').addEventListener('click', async () => {
  syncHash();
  const url = location.href;
  const title = `${state.startLabel || 'A'} → ${state.endLabel || 'B'}`;
  try {
    if (navigator.share) {
      await navigator.share({ title: 'ScooterMI', text: title, url });
      return;
    }
    await navigator.clipboard.writeText(url);
    showHint('Link copiato');
  } catch {
    showHint('Link nella barra degli indirizzi');
  }
});

$('#btn-theme').addEventListener('click', () => {
  state.theme = state.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('theme', state.theme);
  applyTheme(state.theme);
  map.setStyle(STYLE_URL[state.theme]);
});

setArm('end');
syncFavButtons();
updateGo();

// se il link contiene già un percorso, lo carico appena il grafo è pronto
const restored = applyHash();

// scarico grafo e zone in anticipo, senza bloccare l'interfaccia
ensureGraph()
  .then(() => { if (restored && state.start && state.end) return compute(); })
  .catch(() => {});
ensureZones();

$('#build-tag').textContent = 'versione ' + BUILD;
$('#loading-retry').addEventListener('click', () => location.reload());
$('#loading-reset').addEventListener('click', () => { void resetAppCache(); });

// ------------------------------------------------------------------ installazione
const standalone = matchMedia('(display-mode: standalone)').matches
  || (navigator as any).standalone === true;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const INSTALL_HIDE_MS = 14 * 24 * 60 * 60 * 1000;
const installBox = $('#install');
let installHiddenUntil = Number(localStorage.getItem('installHidden') || 0);
let installPrompt: any = null;

function showInstall() {
  if (standalone || Date.now() < installHiddenUntil) return;
  installBox.hidden = false;
}

function hideInstall(ms: number) {
  installBox.hidden = true;
  installHiddenUntil = Date.now() + ms;
  localStorage.setItem('installHidden', String(installHiddenUntil));
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  showInstall();
});

// se il prompt è arrivato prima che il modulo fosse pronto
if ((window as any).__scootermiInstall) {
  installPrompt = (window as any).__scootermiInstall;
  showInstall();
}

window.addEventListener('appinstalled', () => {
  installPrompt = null;
  hideInstall(365 * 24 * 60 * 60 * 1000);
  showHint('ScooterMI installata');
});

// Su iPhone non esiste il prompt automatico: mostro le istruzioni.
if (isIOS) showInstall();

$('#install-close').addEventListener('click', () => hideInstall(INSTALL_HIDE_MS));
$('#install-help-close').addEventListener('click', () => { $('#install-help').hidden = true; });
$('#install-help').addEventListener('click', (e) => {
  if (e.target === $('#install-help')) $('#install-help').hidden = true;
});
$('#install-go').addEventListener('click', async () => {
  if (!installPrompt) {
    $('#install-help').hidden = false;
    return;
  }
  installPrompt.prompt();
  const choice = await installPrompt.userChoice;
  installPrompt = null;
  if (choice.outcome === 'accepted') hideInstall(365 * 24 * 60 * 60 * 1000);
  else hideInstall(INSTALL_HIDE_MS);
});

// Aggiornamento dell'app: registra il service worker forzando il controllo di
// una nuova versione e ricarica quando prende il controllo. Senza questo, una
// versione vecchia può restare in cache e continuare a mostrarsi per giorni.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    reloading = true;
    location.reload();
  });

  navigator.serviceWorker
    .register('/sw.js', { scope: '/', updateViaCache: 'none' })
    .then((reg) => reg.update().catch(() => {}))
    .catch((err) => console.warn('ScooterMI: service worker non registrato', err));
}

// hook di diagnostica: utile sul telefono e per i test automatici
(window as any).scootermi = {
  map, state, compute, ensureGraph, ensureZones, build: BUILD,
  startNav: startNavigation, stopNav: stopNavigation, live
};
