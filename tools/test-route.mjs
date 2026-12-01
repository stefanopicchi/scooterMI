// Verifica il grafo e il routing senza browser.
// Uso: node tools/test-route.mjs
import fs from 'fs';
import { loadGraph, snap, findRoute, haversine } from '../src/router.ts';

const buf = fs.readFileSync('public/data/graph.bin');
const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
const g = loadGraph(ab);
console.log('grafo:', g.meta.nodeCount, 'nodi,', g.meta.arcCount, 'archi,', g.meta.nameCount, 'nomi');

let lenSum = 0, zero = 0;
for (let a = 0; a < g.meta.arcCount; a++) { lenSum += g.len[a]; if (!g.len[a]) zero++; }
console.log('lunghezza archi:', (lenSum / 2000).toFixed(0), 'km (direzionale/2) | archi a lunghezza 0:', zero);

const cases = [
  ['Duomo -> Centrale', 45.4641, 9.1919, 45.4845, 9.2045],
  ['Navigli -> Loreto', 45.4520, 9.1770, 45.4930, 9.2340],
  ['San Siro -> Duomo', 45.4780, 9.1250, 45.4641, 9.1919],
  ['Bicocca -> Bocconi', 45.5140, 9.2120, 45.4500, 9.1900],
  ['Lambrate -> Navigli', 45.4850, 9.2400, 45.4520, 9.1770]
];

for (const vehicle of ['cc125plus', 'cc50']) {
  for (const pave of ['ifLong', 'never', 'ignore']) {
    const rows = [];
    for (const [label, la, lo, lb, lob] of cases) {
      const a = snap(g, la, lo), b = snap(g, lb, lob);
      const t0 = performance.now();
      const r = findRoute(g, a, b, { vehicle, pave });
      const ms = performance.now() - t0;
      if (!r) { rows.push(label + ': NESSUN PERCORSO'); continue; }
      // controllo geometrico: la lunghezza dichiarata deve coincidere con la polilinea
      let geo = 0;
      for (let i = 1; i < r.path.length; i++) {
        geo += haversine(g.lat[r.path[i - 1]] / 1e7, g.lon[r.path[i - 1]] / 1e7,
                         g.lat[r.path[i]] / 1e7, g.lon[r.path[i]] / 1e7);
      }
      const straight = haversine(la, lo, lb, lob);
      const err = Math.abs(geo - r.distance) / Math.max(1, geo);
      rows.push(`${label}: ${(r.distance / 1000).toFixed(2)} km (geo ${(geo / 1000).toFixed(2)}, dritto ${(straight / 1000).toFixed(2)}) ` +
        `${Math.round(r.duration / 60)} min | pavé ${Math.round(r.paveMeters)} m | corsia ${Math.round(r.psvMeters)} m | ${ms.toFixed(0)} ms` +
        (err > 0.02 ? '  <-- ERRORE LUNGHEZZA ' + (err * 100).toFixed(0) + '%' : ''));
    }
    console.log(`\n== ${vehicle} / pavé ${pave}`);
    for (const r of rows) console.log('  ' + r);
  }
}
