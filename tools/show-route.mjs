// Mostra la sequenza di vie di un percorso, per controllare a occhio che sia sensato.
// Uso: node tools/show-route.mjs <latA> <lonA> <latB> <lonB> [vehicle] [pave]
import fs from 'fs';
import { loadGraph, snap, findRoute, haversine } from '../src/router.ts';

const [, , la, lo, lb, lob, veh = 'cc125plus', pave = 'ifLong'] = process.argv;
const buf = fs.readFileSync('public/data/graph.bin');
const g = loadGraph(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));

const a = snap(g, +la, +lo), b = snap(g, +lb, +lob);
const r = findRoute(g, a, b, { vehicle: veh, pave });
if (!r) { console.log('nessun percorso'); process.exit(0); }

console.log(`snap A: ${Math.round(haversine(+la, +lo, g.lat[a] / 1e7, g.lon[a] / 1e7))} m | snap B: ${Math.round(haversine(+lb, +lob, g.lat[b] / 1e7, g.lon[b] / 1e7))} m`);
console.log(`${(r.distance / 1000).toFixed(2)} km, ${Math.round(r.duration / 60)} min, pavé ${Math.round(r.paveMeters)} m\n`);

const runs = [];
for (let k = 0; k < r.arcs.length; k++) {
  const arc = r.arcs[k];
  const id = g.name[arc];
  const nm = id === 0xffff ? '(senza nome)' : g.names[id];
  const len = g.len[arc];
  const last = runs[runs.length - 1];
  if (last && last.name === nm) { last.len += len; continue; }
  runs.push({ name: nm, len, pave: !!(g.flags[arc] & 2), psv: !!(g.flags[arc] & 1) });
}
for (const x of runs) {
  if (x.len < 30) continue;
  console.log(`  ${String(Math.round(x.len)).padStart(5)} m  ${x.name}${x.pave ? '  [PAVÉ]' : ''}${x.psv ? '  [corsia]' : ''}`);
}
