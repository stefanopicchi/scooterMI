/**
 * Logica pura della navigazione: istruzioni svolta per svolta e avanzamento
 * lungo il percorso. Non tocca il DOM, così si può provare senza browser.
 */
import type { Graph, RouteResult } from './router';

export type Maneuver =
  | 'start' | 'straight' | 'left' | 'right'
  | 'slight-left' | 'slight-right' | 'uturn' | 'arrive';

export interface Step {
  kind: Maneuver;
  /** Via da prendere dopo la manovra (vuota se il grafo non ha il nome). */
  name: string;
  /** Metri dall'inizio del percorso. */
  at: number;
  /** Metri fino alla manovra successiva. */
  distance: number;
  /** Direzione da seguire dopo la manovra, in gradi. */
  bearing: number;
}

export interface NavRoute {
  steps: Step[];
  /** Distanza cumulata a ogni nodo del percorso. */
  cum: number[];
  /** Tempo cumulato a ogni nodo, in secondi. */
  cumTime: number[];
  distance: number;
  duration: number;
}

export interface Projection {
  /** Indice del segmento coords[i] -> coords[i + 1]. */
  index: number;
  /** Posizione lungo il segmento, 0..1. */
  t: number;
  /** Metri percorsi dall'inizio. */
  along: number;
  /** Metri fuori dal percorso. */
  off: number;
}

const RAD = Math.PI / 180;

/** Distanza in metri (formula dell'emisenoverso). */
export function distanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * RAD;
  const dLon = (lon2 - lon1) * RAD;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}

/** Direzione da un punto all'altro, 0 = nord, 90 = est. */
export function bearingBetween(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const p1 = lat1 * RAD, p2 = lat2 * RAD;
  const dl = (lon2 - lon1) * RAD;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

/** Differenza tra due direzioni, positiva a destra e negativa a sinistra. */
export function turnAngle(from: number, to: number): number {
  return ((to - from + 540) % 360) - 180;
}

export function classifyTurn(angle: number): Maneuver {
  const a = Math.abs(angle);
  if (a < 18) return 'straight';
  if (a < 45) return angle > 0 ? 'slight-right' : 'slight-left';
  if (a < 140) return angle > 0 ? 'right' : 'left';
  return 'uturn';
}

interface Segment {
  name: string;
  key: string;
  start: number;
  end: number;
  /** Direzione all'inizio e alla fine del tratto. */
  b0: number;
  b1: number;
}

/**
 * Trasforma il percorso del router in una sequenza di istruzioni.
 * I tratti con lo stesso nome vengono uniti: le curve dentro la stessa via
 * non generano avvisi, mentre ogni cambio di via sì.
 */
export function buildNavRoute(g: Graph, route: RouteResult): NavRoute {
  const path = route.path;
  const arcs = route.arcs;
  const cum = new Array<number>(path.length).fill(0);
  const cumTime = new Array<number>(path.length).fill(0);

  for (let i = 0; i < arcs.length; i++) {
    const a = arcs[i];
    cum[i + 1] = cum[i] + g.len[a];
    cumTime[i + 1] = cumTime[i] + g.len[a] / (g.speed[a] / 3.6);
  }

  const segs: Segment[] = [];
  let cur: Segment | null = null;

  for (let i = 0; i < arcs.length; i++) {
    const a = arcs[i];
    const id = g.name[a];
    const raw = id === 0xffff ? '' : (g.names[id] || '').trim();
    const b = bearingBetween(
      g.lat[path[i]] / 1e7, g.lon[path[i]] / 1e7,
      g.lat[path[i + 1]] / 1e7, g.lon[path[i + 1]] / 1e7
    );
    const prevKey: string = cur ? cur.key : '';
    const key: string = raw ? raw.toLowerCase() : prevKey;

    if (!cur || (raw && key !== cur.key)) {
      if (cur) { cur.end = cum[i]; segs.push(cur); }
      cur = {
        name: raw || (segs.length ? segs[segs.length - 1].name : ''),
        key,
        start: cum[i],
        end: cum[i + 1],
        b0: b,
        b1: b
      };
    } else {
      cur.end = cum[i + 1];
      cur.b1 = b;
    }
  }
  if (cur) { cur.end = cum[path.length - 1]; segs.push(cur); }

  // I tratti di pochi metri sono rumore: li assorbo nel precedente.
  const merged: Segment[] = [];
  for (const s of segs) {
    const prev = merged[merged.length - 1];
    if (prev && s.end - s.start < 10) {
      prev.end = s.end;
      prev.b1 = s.b1;
      continue;
    }
    merged.push({ ...s });
  }

  const steps: Step[] = [];
  for (let i = 0; i < merged.length; i++) {
    const s = merged[i];
    const prev = merged[i - 1];
    steps.push({
      kind: prev ? classifyTurn(turnAngle(prev.b1, s.b0)) : 'start',
      name: s.name,
      at: s.start,
      distance: Math.max(0, s.end - s.start),
      bearing: s.b0
    });
  }
  steps.push({
    kind: 'arrive',
    name: merged.length ? merged[merged.length - 1].name : '',
    at: route.distance,
    distance: 0,
    bearing: merged.length ? merged[merged.length - 1].b1 : 0
  });

  return {
    steps,
    cum,
    cumTime,
    distance: cum[path.length - 1] || route.distance,
    duration: cumTime[path.length - 1] || route.duration
  };
}

/**
 * Proietta la posizione sul percorso, cercando solo nei segmenti vicini a
 * `from` per non saltare su un'altra strada che incrocia il percorso. Se il
 * punto locale è molto lontano (GPS che salta avanti, app ripresa in background)
 * cerco anche più avanti lungo il percorso e tengo il risultato migliore.
 */
export function projectOnRoute(
  coords: [number, number][],
  cum: number[],
  lat: number,
  lon: number,
  from = 0,
  ahead = 45,
  behind = 8
): Projection | null {
  const n = coords.length;
  if (n < 2) return null;

  const first = Math.max(0, from - behind);
  const last = Math.min(n - 2, from + ahead);
  const cos = Math.cos(lat * RAD);

  let best = projectRange(coords, cum, first, last, lat, lon, cos);

  // Salto avanti: se qui siamo lontani dal percorso, guardo il resto della
  // traccia. Non torno indietro, così l'avanzamento non si confonde.
  if (best && best.off > 120 && last < n - 2) {
    const far = projectRange(coords, cum, last + 1, n - 2, lat, lon, cos);
    if (far && far.off < best.off * 0.6) best = far;
  }

  return best;
}

function projectRange(
  coords: [number, number][],
  cum: number[],
  first: number,
  last: number,
  lat: number,
  lon: number,
  cos: number
): Projection | null {
  let best: Projection | null = null;

  for (let i = first; i <= last; i++) {
    const [lonA, latA] = coords[i];
    const [lonB, latB] = coords[i + 1];
    const ax = (lonA - lon) * cos * 111320;
    const ay = (latA - lat) * 110540;
    const bx = (lonB - lon) * cos * 111320;
    const by = (latB - lat) * 110540;
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const off = Math.hypot(ax + dx * t, ay + dy * t);
    if (!best || off < best.off) {
      best = {
        index: i,
        t,
        off,
        along: cum[i] + (cum[i + 1] - cum[i]) * t
      };
    }
  }
  return best;
}

/** Secondi che mancano alla fine, interpolando i tempi cumulati. */
export function remainingSeconds(route: NavRoute, p: Projection): number {
  const i = Math.min(p.index, route.cumTime.length - 2);
  const t0 = route.cumTime[i];
  const t1 = route.cumTime[i + 1];
  const at = t0 + (t1 - t0) * p.t;
  return Math.max(0, route.duration - at);
}

/** Prima manovra davanti alla posizione attuale. */
export function nextStep(steps: Step[], progress: number): Step | null {
  for (const s of steps) {
    if (s.kind === 'start') continue;
    if (s.at > progress + 1) return s;
  }
  return steps.length ? steps[steps.length - 1] : null;
}

/** Tratto che si sta percorrendo adesso. */
export function currentStep(steps: Step[], progress: number): Step | null {
  let cur: Step | null = null;
  for (const s of steps) {
    if (s.at <= progress + 1) cur = s;
    else break;
  }
  return cur;
}

export function formatDistance(m: number): string {
  if (!isFinite(m) || m <= 0) return '0 m';
  if (m < 1000) {
    const r = m < 50 ? Math.round(m / 5) * 5 : Math.round(m / 10) * 10;
    return Math.max(5, r) + ' m';
  }
  return (m / 1000).toFixed(1).replace('.', ',') + ' km';
}

const VERB: Record<Maneuver, string> = {
  start: 'parti',
  straight: 'continua dritto',
  left: 'gira a sinistra',
  right: 'gira a destra',
  'slight-left': 'svolta leggermente a sinistra',
  'slight-right': 'svolta leggermente a destra',
  uturn: 'fai inversione a U',
  arrive: 'arrivi a destinazione'
};

function capitalise(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Testo pronto per il banner di navigazione. */
export function instructionText(step: Step, distance: number): string {
  if (step.kind === 'arrive') {
    return distance > 40
      ? `Tra ${formatDistance(distance)} arrivi a destinazione`
      : 'Sei arrivato a destinazione';
  }
  if (step.kind === 'start') {
    return step.name ? `Parti su ${step.name}` : 'Parti';
  }

  const name = step.name ? ` in ${step.name}` : '';
  const verb = VERB[step.kind];
  if (distance > 25) {
    return `Tra ${formatDistance(distance)} ${verb}${name}`;
  }
  return `${capitalise(verb)}${name}`;
}

export function turnGlyph(kind: Maneuver): string {
  switch (kind) {
    case 'left': return '←';
    case 'right': return '→';
    case 'slight-left': return '↖';
    case 'slight-right': return '↗';
    case 'uturn': return '↩';
    case 'arrive': return '⚑';
    default: return '↑';
  }
}
