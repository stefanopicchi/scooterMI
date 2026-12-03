/**
 * Caricamento del grafo e calcolo del percorso.
 * Formato binario prodotto da tools/build-graph.mjs (little endian).
 */

export const F_PSV = 1 << 0;
export const F_PAVE = 1 << 1;
export const F_MOTORWAY = 1 << 2;

export type PaveMode = 'never' | 'ifCheap' | 'ifLong' | 'ignore';
export type Vehicle = 'cc50' | 'cc125plus';

/** Soglia oltre la quale un tratto in pavé conta come "da evitare". */
export const PAVE_THRESHOLD_M = 100;

/** Quanto può allungare il giro senza pavé per essere preso in automatico. */
export const PAVE_DETOUR_MAX_RATIO = 0.15;
export const PAVE_DETOUR_MAX_S = 240;
export const PAVE_DETOUR_MIN_S = 90;

export interface GraphMeta {
  minLon: number; minLat: number; maxLon: number; maxLat: number;
  nodeCount: number; arcCount: number; nameCount: number;
}

export interface Graph {
  meta: GraphMeta;
  lat: Int32Array;      // 1e7
  lon: Int32Array;      // 1e7
  offset: Uint32Array;  // nodeCount + 1
  to: Uint32Array;
  len: Uint16Array;     // metri
  speed: Uint8Array;    // km/h
  flags: Uint8Array;
  name: Uint16Array;
  paveRun: Uint16Array; // metri di pavé contiguo
  nameOffsets: Uint32Array;
  nameBlob: Uint8Array;
  names: string[];
}

export function loadGraph(buffer: ArrayBuffer): Graph {
  const dv = new DataView(buffer);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== 'SCMI') throw new Error('file grafo non valido');
  const version = dv.getUint16(4, true);
  if (version !== 1) throw new Error('versione grafo non supportata: ' + version);

  const nodeCount = dv.getUint32(8, true);
  const arcCount = dv.getUint32(12, true);
  const nameCount = dv.getUint32(16, true);
  const meta: GraphMeta = {
    minLon: dv.getFloat64(20, true), minLat: dv.getFloat64(28, true),
    maxLon: dv.getFloat64(36, true), maxLat: dv.getFloat64(44, true),
    nodeCount, arcCount, nameCount
  };

  let o = 64;
  const lat = new Int32Array(buffer, o, nodeCount); o += nodeCount * 4;
  const lon = new Int32Array(buffer, o, nodeCount); o += nodeCount * 4;
  const offset = new Uint32Array(buffer, o, nodeCount + 1); o += (nodeCount + 1) * 4;
  const to = new Uint32Array(buffer, o, arcCount); o += arcCount * 4;
  const len = new Uint16Array(buffer, o, arcCount); o += arcCount * 2;
  const speed = new Uint8Array(buffer, o, arcCount); o += arcCount;
  const flags = new Uint8Array(buffer, o, arcCount); o += arcCount;
  const name = new Uint16Array(buffer, o, arcCount); o += arcCount * 2;
  const paveRun = new Uint16Array(buffer, o, arcCount); o += arcCount * 2;

  // i nomi vanno allineati a 4 byte
  o = (o + 3) & ~3;
  const nameOffsets = new Uint32Array(buffer, o, nameCount + 1); o += (nameCount + 1) * 4;
  const nameBlob = new Uint8Array(buffer, o);

  const dec = new TextDecoder();
  const names: string[] = new Array(nameCount);
  for (let i = 0; i < nameCount; i++) {
    names[i] = dec.decode(nameBlob.subarray(nameOffsets[i], nameOffsets[i + 1]));
  }

  return { meta, lat, lon, offset, to, len, speed, flags, name, paveRun, nameOffsets, nameBlob, names };
}

const R = 6371000;
const rad = Math.PI / 180;

export function haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** Nodo più vicino a una coordinata, solo tra quelli da cui si può partire. */
export function snap(g: Graph, lat: number, lon: number): number {
  return snapMany(g, lat, lon, 1)[0];
}

/**
 * I k nodi più vicini da cui esiste almeno un arco in uscita.
 * Serve perché il nodo più vicino in linea d'aria può essere un vicolo chiuso
 * o l'estremo di una strada a senso unico: da lì il percorso non parte.
 */
export function snapMany(g: Graph, lat: number, lon: number, k = 3): number[] {
  const best: { i: number; d: number }[] = [];
  const cosLat = Math.cos(lat * rad);
  for (let i = 0; i < g.meta.nodeCount; i++) {
    if (g.offset[i] === g.offset[i + 1]) continue;
    const dLat = g.lat[i] / 1e7 - lat;
    const dLon = (g.lon[i] / 1e7 - lon) * cosLat;
    const d = dLat * dLat + dLon * dLon;
    if (best.length === k && d >= best[best.length - 1].d) continue;
    let pos = best.length;
    while (pos > 0 && best[pos - 1].d > d) pos--;
    best.splice(pos, 0, { i, d });
    if (best.length > k) best.pop();
  }
  return best.map((b) => b.i);
}

// ------------------------------------------------------------------ heap
class Heap {
  private f: number[] = [];
  private n: number[] = [];
  push(node: number, f: number) {
    this.f.push(f); this.n.push(node);
    let i = this.f.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.f[p] <= this.f[i]) break;
      this.swap(p, i); i = p;
    }
  }
  pop(): number {
    const top = this.n[0];
    const lastF = this.f.pop()!, lastN = this.n.pop()!;
    if (this.f.length) {
      this.f[0] = lastF; this.n[0] = lastN;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1;
        let m = i;
        if (l < this.f.length && this.f[l] < this.f[m]) m = l;
        if (r < this.f.length && this.f[r] < this.f[m]) m = r;
        if (m === i) break;
        this.swap(m, i); i = m;
      }
    }
    return top;
  }
  get size() { return this.f.length; }
  private swap(a: number, b: number) {
    const tf = this.f[a]; this.f[a] = this.f[b]; this.f[b] = tf;
    const tn = this.n[a]; this.n[a] = this.n[b]; this.n[b] = tn;
  }
}

export interface RouteOptions {
  vehicle: Vehicle;
  pave: PaveMode;
  /** Se true gli archi in pavé vengono esclusi: o il percorso è pulito, o non esiste. */
  avoidPave?: boolean;
}

export interface RouteResult {
  path: number[];          // nodi
  distance: number;        // metri
  duration: number;        // secondi
  paveMeters: number;
  psvMeters: number;
  /** segmenti del percorso con attributi, per disegno e avvisi */
  arcs: number[];
}

/** Moltiplicatore di costo per il pavé. */
export function paveCost(runMeters: number, mode: PaveMode): number {
  if (mode === 'ignore') return 1;
  if (mode === 'never') return 6;
  // ifLong / ifCheap: fastidio solo se il tratto è lungo
  return runMeters > PAVE_THRESHOLD_M ? 3 : 1.03;
}

/**
 * "Se conviene": il percorso senza pavé viene preso in automatico solo se
 * allunga poco rispetto a quello veloce.
 */
export function paveDetourOk(fast: RouteResult, noPave: RouteResult): boolean {
  const extra = noPave.duration - fast.duration;
  const limit = Math.min(
    Math.max(fast.duration * PAVE_DETOUR_MAX_RATIO, PAVE_DETOUR_MIN_S),
    PAVE_DETOUR_MAX_S
  );
  return extra <= limit;
}

export function findRoute(
  g: Graph,
  startNode: number,
  endNode: number,
  opts: RouteOptions
): RouteResult | null {
  const N = g.meta.nodeCount;
  const dist = new Float32Array(N).fill(Infinity);
  const prevArc = new Int32Array(N).fill(-1);
  const done = new Uint8Array(N);
  const targetLat = g.lat[endNode] / 1e7;
  const targetLon = g.lon[endNode] / 1e7;
  const maxSpeed = 50 / 3.6; // m/s, limite per l'euristica

  const heap = new Heap();
  dist[startNode] = 0;
  heap.push(startNode, 0);

  while (heap.size) {
    const u = heap.pop();
    if (done[u]) continue;
    done[u] = 1;
    if (u === endNode) break;

    const start = g.offset[u], end = g.offset[u + 1];
    for (let a = start; a < end; a++) {
      const v = g.to[a];
      if (done[v]) continue;
      const f = g.flags[a];
      if (opts.vehicle === 'cc50' && (f & F_MOTORWAY)) continue;
      if (opts.avoidPave && (f & F_PAVE)) continue;

      const seconds = g.len[a] / (g.speed[a] / 3.6);
      let cost = seconds;
      if (f & F_PAVE) cost *= paveCost(g.paveRun[a], opts.pave);

      const nd = dist[u] + cost;
      if (nd < dist[v]) {
        dist[v] = nd;
        prevArc[v] = a;
        const h = haversine(g.lat[v] / 1e7, g.lon[v] / 1e7, targetLat, targetLon) / maxSpeed;
        heap.push(v, nd + h);
      }
    }
  }

  if (!isFinite(dist[endNode])) return null;

  // ricostruzione
  const path: number[] = [];
  const arcs: number[] = [];
  let cur = endNode;
  while (cur !== startNode) {
    const a = prevArc[cur];
    if (a < 0) return null;
    path.push(cur);
    arcs.push(a);
    // il nodo di partenza dell'arco è il nodo da cui proveniamo
    cur = originOf(g, a, cur);
    if (cur < 0) return null;
  }
  path.push(startNode);
  path.reverse();
  arcs.reverse();

  let distance = 0, duration = 0, paveMeters = 0, psvMeters = 0;
  for (const a of arcs) {
    distance += g.len[a];
    // il tempo mostrato è quello reale: la penalità del pavé serve solo a scegliere
    duration += g.len[a] / (g.speed[a] / 3.6);
    if (g.flags[a] & F_PAVE) paveMeters += g.len[a];
    if (g.flags[a] & F_PSV) psvMeters += g.len[a];
  }

  return { path, distance, duration, paveMeters, psvMeters, arcs };
}

/**
 * Dato un arco e il nodo di arrivo, restituisce il nodo di partenza.
 * Gli archi sono memorizzati per nodo sorgente, quindi cerco nell'adiacenza.
 */
function originOf(g: Graph, arc: number, dest: number): number {
  // ricerca binaria sul CSR: l'arco a appartiene al nodo u tale che offset[u] <= a < offset[u+1]
  let lo = 0, hi = g.meta.nodeCount - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arc < g.offset[mid]) hi = mid - 1;
    else if (arc >= g.offset[mid + 1]) lo = mid + 1;
    else return g.to[arc] === dest ? mid : -1;
  }
  return -1;
}
