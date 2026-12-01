import maplibregl, { type Map as MlMap, LngLatBounds } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import {
  loadGraph, snapMany, findRoute, haversine,
  type Graph, type PaveMode, type Vehicle, type RouteResult, F_PAVE
} from './router';
import { loadZones, zonesCrossed, type Zones } from './zones';
import { POIS } from './pois';

type Pt = { lat: number; lon: number };
type Theme = 'light' | 'dark';

const STYLE_URL: Record<Theme, string> = {
  light: 'https://tiles.openfreemap.org/styles/liberty',
  dark: 'https://tiles.openfreemap.org/styles/dark'
};

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

const state = {
  vehicle: (localStorage.getItem('vehicle') as Vehicle) || 'cc125plus',
  pave: (localStorage.getItem('pave') as PaveMode) || 'ifLong',
  theme: (localStorage.getItem('theme') as Theme) || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
  start: null as Pt | null,
  end: null as Pt | null,
  startLabel: '',
  endLabel: '',
  arm: 'end' as 'start' | 'end',
  graph: null as Graph | null,
  graphPromise: null as Promise<Graph> | null,
  index: null as { name: string; lat: number; lon: number; poi?: boolean }[] | null,
  zones: null as Zones | null,
  route: null as RouteResult | null,
  lastCoords: null as [number, number][] | null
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
map.addControl(new maplibregl.GeolocateControl({ trackUserLocation: false }), 'bottom-right');

const EMPTY = { type: 'FeatureCollection' as const, features: [] as any[] };

function ensureOverlays() {
  if (!map.getSource('areas')) {
    map.addSource('areas', { type: 'geojson', data: EMPTY });
    map.addLayer({
      id: 'areas-fill', type: 'fill', source: 'areas',
      filter: ['in', ['get', 'tipo'], ['literal', ['AREA_B', 'AREA_C']]],
      paint: { 'fill-color': ['match', ['get', 'tipo'], 'AREA_C', '#dc2626', '#ea580c'], 'fill-opacity': 0.07 }
    });
    map.addLayer({
      id: 'areas-line', type: 'line', source: 'areas',
      filter: ['in', ['get', 'tipo'], ['literal', ['AREA_B', 'AREA_C']]],
      paint: { 'line-color': ['match', ['get', 'tipo'], 'AREA_C', '#dc2626', '#ea580c'], 'line-width': 1.5, 'line-opacity': .45 }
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
}

map.on('load', ensureOverlays);
map.on('style.load', ensureOverlays);

const markerA = new maplibregl.Marker({ element: pinEl('a') }).setLngLat([0, 0]);
const markerB = new maplibregl.Marker({ element: pinEl('b') }).setLngLat([0, 0]);

function pinEl(kind: 'a' | 'b') {
  const d = document.createElement('div');
  d.className = 'pin ' + kind;
  return d;
}

// ------------------------------------------------------------------ grafo
const loading = $('#loading');
const loadingTxt = $('#loading-txt');

async function ensureGraph(): Promise<Graph> {
  if (state.graph) return state.graph;
  if (state.graphPromise) return state.graphPromise;

  state.graphPromise = (async () => {
    loading.hidden = false;
    loadingTxt.textContent = 'Scarico la mappa di Milano…';
    const res = await fetch('/data/graph.bin');
    if (!res.ok) throw new Error('grafo non disponibile (' + res.status + ')');

    const total = Number(res.headers.get('content-length') || 0);
    let buf: ArrayBuffer;
    if (res.body && total) {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        got += value.length;
        loadingTxt.textContent = 'Scarico la mappa di Milano… ' + Math.round((got / total) * 100) + '%';
      }
      const out = new Uint8Array(got);
      let off = 0;
      for (const c of chunks) { out.set(c, off); off += c.length; }
      buf = out.buffer;
    } else {
      buf = await res.arrayBuffer();
    }

    loadingTxt.textContent = 'Preparo il routing…';
    const g = loadGraph(buf);
    state.graph = g;
    state.index = buildIndex(g);
    loading.hidden = true;
    return g;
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
    }
  } catch { /* le zone sono un extra, non bloccano */ }
  return state.zones;
}

// ------------------------------------------------------------------ ricerca
const q = $('#q') as HTMLInputElement;
const results = $('#results');
const clearBtn = $('#btn-clear') as HTMLButtonElement;

function norm(s: string) {
  return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

let searchTimer = 0;
q.addEventListener('input', () => {
  clearBtn.hidden = !q.value;
  clearTimeout(searchTimer);
  searchTimer = window.setTimeout(runSearch, 120);
});
clearBtn.addEventListener('click', () => {
  q.value = '';
  clearBtn.hidden = true;
  results.hidden = true;
  q.focus();
});

async function runSearch() {
  const v = norm(q.value.trim());
  if (v.length < 2) { results.hidden = true; return; }

  if (!state.index) {
    // serve il grafo: lo scarico in background senza bloccare l'input
    ensureGraph().catch(() => {});
    results.hidden = true;
    return;
  }

  const hits = state.index
    .filter((x) => norm(x.name).includes(v))
    .sort((a, b) => {
      const sa = norm(a.name).startsWith(v) ? 0 : 1;
      const sb = norm(b.name).startsWith(v) ? 0 : 1;
      if (sa !== sb) return sa - sb;
      // un luogo noto vale più di una via con lo stesso nome
      if (!!a.poi !== !!b.poi) return a.poi ? -1 : 1;
      return a.name.length - b.name.length;
    })
    .slice(0, 8);

  if (!hits.length) {
    results.innerHTML = '<button disabled style="color:var(--muted)">Nessun risultato</button>';
    results.hidden = false;
    return;
  }

  results.innerHTML = '';
  for (const h of hits) {
    const b = document.createElement('button');
    b.textContent = h.name;
    if (h.poi) {
      const s = document.createElement('small');
      s.textContent = 'luogo';
      b.appendChild(s);
    }
    b.addEventListener('click', () => {
      const pt = { lat: h.lat, lon: h.lon };
      setPoint(state.arm, pt, h.name);
      map.flyTo({ center: [h.lon, h.lat], zoom: 15 });
      q.value = h.name;
      results.hidden = true;
    });
    results.appendChild(b);
  }
  results.hidden = false;
}

q.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const first = results.querySelector('button') as HTMLButtonElement | null;
  if (first && !first.disabled) first.click();
});

document.addEventListener('click', (e) => {
  if (!(e.target as HTMLElement).closest('#searchbar')) results.hidden = true;
});

// ------------------------------------------------------------------ punti A/B
function setPoint(which: 'start' | 'end', pt: Pt, label?: string) {
  state[which] = pt;
  const name = label || pt.lat.toFixed(4) + ', ' + pt.lon.toFixed(4);
  if (which === 'start') state.startLabel = name; else state.endLabel = name;

  const el = $(`#field-${which === 'start' ? 'a' : 'b'}`);
  el.classList.add('filled');
  (el.querySelector('.txt') as HTMLElement).textContent = name;

  const marker = which === 'start' ? markerA : markerB;
  marker.setLngLat([pt.lon, pt.lat]).addTo(map);

  // dopo aver scelto la destinazione, guido la scelta della partenza
  if (which === 'end' && !state.start) armField('start');
  updateGo();
}

function armField(which: 'start' | 'end') {
  state.arm = which;
  $('#field-a').classList.toggle('armed', which === 'start');
  $('#field-b').classList.toggle('armed', which === 'end');
  showHint(which === 'start' ? 'Tocca la mappa per la partenza (A)' : 'Tocca la mappa per la destinazione (B)');
}

$('#field-a').addEventListener('click', () => armField('start'));
$('#field-b').addEventListener('click', () => armField('end'));

let hintTimer = 0;
function showHint(msg: string) {
  const h = $('#hint');
  h.textContent = msg;
  h.hidden = false;
  clearTimeout(hintTimer);
  hintTimer = window.setTimeout(() => { h.hidden = true; }, 3200);
}

map.on('click', (e) => {
  const pt = { lat: e.lngLat.lat, lon: e.lngLat.lng };
  setPoint(state.arm, pt);
});

function updateGo() {
  const btn = $('#btn-go') as HTMLButtonElement;
  btn.disabled = !(state.start && state.end);
}

// ------------------------------------------------------------------ percorso
const btnGo = $('#btn-go') as HTMLButtonElement;
btnGo.addEventListener('click', () => compute().catch((err) => showHint(String(err.message || err))));

async function compute() {
  if (!state.start || !state.end) return;
  const g = await ensureGraph();

  // il nodo più vicino può essere cieco (senso unico, vicolo): provo i primi tre
  const starts = snapMany(g, state.start.lat, state.start.lon, 3);
  const ends = snapMany(g, state.end.lat, state.end.lon, 3);
  const combos: { a: number; b: number; d: number }[] = [];
  for (const a of starts) for (const b of ends) {
    if (a === b) continue;
    combos.push({ a, b, d: haversine(g.lat[a] / 1e7, g.lon[a] / 1e7, state.start!.lat, state.start!.lon) +
      haversine(g.lat[b] / 1e7, g.lon[b] / 1e7, state.end!.lat, state.end!.lon) });
  }
  combos.sort((x, y) => x.d - y.d);

  let r: RouteResult | null = null;
  for (const c of combos) {
    r = findRoute(g, c.a, c.b, { vehicle: state.vehicle, pave: state.pave });
    if (r) break;
  }
  if (!r) { showHint('Nessun percorso trovato'); return; }
  state.route = r;

  const coords: [number, number][] = r.path.map((i) => [g.lon[i] / 1e7, g.lat[i] / 1e7]);
  state.lastCoords = coords;
  drawRoute(g, coords, r);
  renderSummary(r, coords);

  const bnd = new LngLatBounds();
  for (const c of coords) bnd.extend(c);
  map.fitBounds(bnd, { padding: { top: 90, bottom: 220, left: 40, right: 40 }, duration: 600 });
}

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
}

function feature(coords: [number, number][], pave: number) {
  return {
    type: 'Feature' as const,
    properties: { pave },
    geometry: { type: 'LineString' as const, coordinates: coords }
  };
}

function renderSummary(r: RouteResult, coords: [number, number][]) {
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

  const warn = $('#sum-warn');
  warn.innerHTML = '';
  const crossed = state.zones ? zonesCrossed(coords, [...state.zones.areaB, ...state.zones.areaC]) : [];
  for (const z of crossed) {
    const d = document.createElement('div');
    d.className = 'alert';
    d.textContent = z.props.tipo === 'AREA_C'
      ? 'Area C — controlla che il tuo mezzo sia ammesso'
      : 'Area B — controlla la classe Euro del tuo mezzo';
    warn.appendChild(d);
  }
}

$('#sum-close').addEventListener('click', () => {
  $('#summary').hidden = true;
  (map.getSource('route') as any)?.setData(EMPTY);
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

bindSeg('#seg-pave', 'p', (v) => {
  state.pave = v as PaveMode;
  localStorage.setItem('pave', v);
  if (state.route) compute().catch(() => {});
});

// stato iniziale dei bottoni
$('#seg-vehicle').querySelectorAll('button').forEach((b) => {
  b.classList.toggle('on', (b as HTMLElement).dataset.v === state.vehicle);
});
$('#seg-pave').querySelectorAll('button').forEach((b) => {
  b.classList.toggle('on', (b as HTMLElement).dataset.p === state.pave);
});

$('#btn-theme').addEventListener('click', () => {
  state.theme = state.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('theme', state.theme);
  applyTheme(state.theme);
  map.setStyle(STYLE_URL[state.theme]);
});

armField('end');
updateGo();

// scarico grafo e zone in anticipo, senza bloccare l'interfaccia
ensureGraph().catch(() => {});
ensureZones();

// hook di diagnostica: utile sul telefono e per i test automatici
(window as any).scootermi = { map, state, compute, ensureGraph, ensureZones };
