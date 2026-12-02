// Diagnostica del grafo: connettività e percentuale di percorsi trovati.
// Uso: node tools/diagnose-graph.mjs
import fs from 'fs';
import { loadGraph, snapMany, findRoute, haversine } from '../src/router.ts';

const buf = fs.readFileSync('public/data/graph.bin');
const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
const g = loadGraph(ab);
const N = g.meta.nodeCount;
const A = g.meta.arcCount;

console.log(`grafo: ${N} nodi, ${A} archi, ${g.meta.nameCount} nomi`);

// ---------------------------------------------------------------- gradi
const outDeg = new Uint32Array(N);
const inDeg = new Uint32Array(N);
for (let u = 0; u < N; u++) outDeg[u] = g.offset[u + 1] - g.offset[u];
for (let a = 0; a < A; a++) inDeg[g.to[a]]++;
let out0 = 0, in0 = 0, both0 = 0;
for (let i = 0; i < N; i++) {
  if (!outDeg[i]) out0++;
  if (!inDeg[i]) in0++;
  if (!outDeg[i] && !inDeg[i]) both0++;
}
console.log(`nodi senza uscite: ${out0} | senza entrate: ${in0} | isolati: ${both0}`);

// ---------------------------------------------------------------- componenti deboli
const parent = new Int32Array(N);
for (let i = 0; i < N; i++) parent[i] = i;
function find(x) { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; }
function union(a, b) { a = find(a); b = find(b); if (a !== b) parent[b] = a; }
for (let u = 0; u < N; u++) for (let a = g.offset[u]; a < g.offset[u + 1]; a++) union(u, g.to[a]);
const weak = new Map();
for (let i = 0; i < N; i++) { const r = find(i); weak.set(r, (weak.get(r) || 0) + 1); }
const weakSizes = [...weak.values()].sort((a, b) => b - a);
console.log(`componenti deboli: ${weakSizes.length} | più grande: ${weakSizes[0]} (${(weakSizes[0] / N * 100).toFixed(1)}%) | prime 5: ${weakSizes.slice(0, 5).join(', ')}`);

// ---------------------------------------------------------------- componenti forti (Kosaraju)
const order = new Int32Array(N);
let orderLen = 0;
const seen = new Uint8Array(N);
const sn = new Int32Array(N), se = new Int32Array(N);
for (let s = 0; s < N; s++) {
  if (seen[s]) continue;
  let sp = 0;
  sn[0] = s; se[0] = g.offset[s]; seen[s] = 1;
  while (sp >= 0) {
    const u = sn[sp];
    const e = se[sp];
    if (e < g.offset[u + 1]) {
      se[sp] = e + 1;
      const v = g.to[e];
      if (!seen[v]) { seen[v] = 1; sp++; sn[sp] = v; se[sp] = g.offset[v]; }
    } else {
      order[orderLen++] = u;
      sp--;
    }
  }
}
const inStart = new Uint32Array(N + 1);
for (let a = 0; a < A; a++) inStart[g.to[a] + 1]++;
for (let i = 0; i < N; i++) inStart[i + 1] += inStart[i];
const rev = new Uint32Array(A);
const cursor = inStart.slice(0, N);
for (let u = 0; u < N; u++) for (let a = g.offset[u]; a < g.offset[u + 1]; a++) rev[cursor[g.to[a]]++] = u;

const comp = new Int32Array(N).fill(-1);
const compSizes = [];
const st = new Int32Array(N);
for (let i = orderLen - 1; i >= 0; i--) {
  const s = order[i];
  if (comp[s] !== -1) continue;
  const id = compSizes.length;
  let size = 0, sp = 0;
  st[0] = s; comp[s] = id;
  while (sp >= 0) {
    const u = st[sp--];
    size++;
    for (let a = inStart[u]; a < inStart[u + 1]; a++) {
      const v = rev[a];
      if (comp[v] === -1) { comp[v] = id; st[++sp] = v; }
    }
  }
  compSizes.push(size);
}
const sccSizes = compSizes.slice().sort((a, b) => b - a);
const bigId = compSizes.indexOf(sccSizes[0]);
let inBig = 0;
for (let i = 0; i < N; i++) if (comp[i] === bigId) inBig++;
console.log(`componenti forti: ${sccSizes.length} | più grande: ${sccSizes[0]} (${(inBig / N * 100).toFixed(1)}%) | prime 5: ${sccSizes.slice(0, 5).join(', ')}`);

// ---------------------------------------------------------------- campionamento
let seed = 123456789;
function rnd() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; }
function pick(arr) { return arr[Math.floor(rnd() * arr.length)]; }

const routable = [];
for (let i = 0; i < N; i++) if (outDeg[i] > 0) routable.push(i);
console.log(`nodi da cui si può partire: ${routable.length}`);

function tryCombo(a, b) {
  return findRoute(g, a, b, { vehicle: 'cc125plus', pave: 'ifLong' });
}

// 1) coppie di nodi casuali
const nodeTrials = 300;
let nodeOk = 0;
const nodeFail = [];
for (let t = 0; t < nodeTrials; t++) {
  const a = pick(routable), b = pick(routable);
  if (a === b) { t--; continue; }
  if (tryCombo(a, b)) nodeOk++;
  else if (nodeFail.length < 12) nodeFail.push({ a, b, compA: comp[a], compB: comp[b], sizeA: compSizes[comp[a]], sizeB: compSizes[comp[b]] });
}
console.log(`\nnodi casuali: ${nodeOk}/${nodeTrials} percorsi trovati (${(nodeOk / nodeTrials * 100).toFixed(1)}%)`);
for (const f of nodeFail) console.log(`  fallito: ${(g.lat[f.a] / 1e7).toFixed(5)},${(g.lon[f.a] / 1e7).toFixed(5)} -> ${(g.lat[f.b] / 1e7).toFixed(5)},${(g.lon[f.b] / 1e7).toFixed(5)} | SCC ${f.sizeA} -> ${f.sizeB}`);

// 2) coordinate casuali, stessa logica dell'app (3x3 combinazioni)
const { minLat, minLon, maxLat, maxLon } = g.meta;
const coordTrials = 300;
let coordOk = 0;
const coordFail = [];
for (let t = 0; t < coordTrials; t++) {
  const la = minLat + rnd() * (maxLat - minLat);
  const lo = minLon + rnd() * (maxLon - minLon);
  const lb = minLat + rnd() * (maxLat - minLat);
  const lob = minLon + rnd() * (maxLon - minLon);
  const starts = snapMany(g, la, lo, 3);
  const ends = snapMany(g, lb, lob, 3);
  let ok = false;
  outer: for (const a of starts) for (const b of ends) {
    if (a === b) continue;
    if (tryCombo(a, b)) { ok = true; break outer; }
  }
  if (ok) coordOk++;
  else if (coordFail.length < 12) coordFail.push({ la, lo, lb, lob, starts, ends });
}
console.log(`\ncoordinate casuali (snap 3x3): ${coordOk}/${coordTrials} percorsi trovati (${(coordOk / coordTrials * 100).toFixed(1)}%)`);
for (const f of coordFail) console.log(`  fallito: ${f.la.toFixed(5)},${f.lo.toFixed(5)} -> ${f.lb.toFixed(5)},${f.lob.toFixed(5)} | snap ${f.starts.map((i) => compSizes[comp[i]]).join('/')} -> ${f.ends.map((i) => compSizes[comp[i]]).join('/')}`);

// 3) per nome di via, come la ricerca dell'app
const nameSeen = new Uint8Array(g.meta.nameCount);
const streets = [];
for (let a = 0; a < A; a++) {
  const id = g.name[a];
  if (id === 0xffff || nameSeen[id]) continue;
  nameSeen[id] = 1;
  const to = g.to[a];
  streets.push({ name: g.names[id], lat: g.lat[to] / 1e7, lon: g.lon[to] / 1e7 });
}
const nameTrials = 300;
let nameOk = 0;
const nameFail = [];
for (let t = 0; t < nameTrials; t++) {
  const s = pick(streets), e = pick(streets);
  const starts = snapMany(g, s.lat, s.lon, 3);
  const ends = snapMany(g, e.lat, e.lon, 3);
  let ok = false;
  outer2: for (const a of starts) for (const b of ends) {
    if (a === b) continue;
    if (tryCombo(a, b)) { ok = true; break outer2; }
  }
  if (ok) nameOk++;
  else if (nameFail.length < 20) nameFail.push(`${s.name} -> ${e.name}`);
}
console.log(`\ncoppie di vie casuali: ${nameOk}/${nameTrials} percorsi trovati (${(nameOk / nameTrials * 100).toFixed(1)}%)`);
for (const f of nameFail) console.log('  fallito: ' + f);
