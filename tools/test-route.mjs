// Verifica il grafo e il routing senza browser.
// Uso: node tools/test-route.mjs
import fs from 'fs';
import { loadGraph, snap, snapMany, nearestNodes, findRoute, haversine, paveDetourOk,
  buildGraphIndex, connectableCombos, buildReverse, reachableTo } from '../src/router.ts';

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
      const r = findRoute(g, a, b, { vehicle, pave, avoidPave: pave === 'never' });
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

// "Se conviene": confronto tra percorso veloce e percorso senza pavé.
console.log('\n== senza pavé (125+)');
for (const [label, la, lo, lb, lob] of cases) {
  const a = snap(g, la, lo), b = snap(g, lb, lob);
  const fast = findRoute(g, a, b, { vehicle: 'cc125plus', pave: 'ifLong' });
  const clean = findRoute(g, a, b, { vehicle: 'cc125plus', pave: 'ignore', avoidPave: true });
  if (!fast) { console.log(`  ${label}: NESSUN PERCORSO`); continue; }
  if (!clean) { console.log(`  ${label}: nessun percorso senza pavé (veloce ${Math.round(fast.paveMeters)} m di pavé)`); continue; }
  const extra = Math.round((clean.duration - fast.duration) / 60);
  console.log(`  ${label}: senza pavé ${(clean.distance / 1000).toFixed(2)} km, ${Math.round(clean.duration / 60)} min ` +
    `(${extra >= 0 ? '+' : ''}${extra} min) | veloce ${Math.round(fast.paveMeters)} m di pavé | ` +
    `automatico ${paveDetourOk(fast, clean) ? 'sì' : 'no'} | pavé residuo ${Math.round(clean.paveMeters)} m`);
}

// Soglia di convenienza: 15% del tempo, almeno 90 s, al massimo 4 min.
const fake = (duration) => ({ duration, path: [], distance: 0, paveMeters: 0, psvMeters: 0, arcs: [] });
let failed = 0;
const ok = (cond, msg) => { if (!cond) failed++; console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${msg}`); };

console.log('\n== soglia "se conviene"');
ok(paveDetourOk(fake(600), fake(690)), '+90 s su 10 min: conviene');
ok(!paveDetourOk(fake(600), fake(691)), '+91 s su 10 min: non conviene');
ok(paveDetourOk(fake(1200), fake(1380)), '+3 min su 20 min (15%): conviene');
ok(!paveDetourOk(fake(1200), fake(1381)), '+3 min e 1 s su 20 min: non conviene');
ok(paveDetourOk(fake(1800), fake(2040)), '+4 min su 30 min: conviene');
ok(!paveDetourOk(fake(1800), fake(2041)), '+4 min e 1 s su 30 min: non conviene');

// La modalità "evita sempre" deve produrre zero metri di pavé quando ci riesce.
const deepA = snap(g, 45.5140, 9.2120), deepB = snap(g, 45.4500, 9.1900);
const strict = findRoute(g, deepA, deepB, { vehicle: 'cc125plus', pave: 'ignore', avoidPave: true });
ok(!!strict && strict.paveMeters === 0, 'Bicocca -> Bocconi: percorso senza pavé con 0 m');

// Un click su una particella isolata del grafo deve agganciarsi alla rete vera.
const lonely = { lat: 45.450321, lon: 9.258751 };
const duomo = { lat: 45.4642, lon: 9.1919 };
const lonelyStarts = snapMany(g, lonely.lat, lonely.lon, 4);
const duomoEnds = snapMany(g, duomo.lat, duomo.lon, 4);
const lonelyDirect = lonelyStarts.some((a) => duomoEnds.some((b) =>
  a !== b && findRoute(g, a, b, { vehicle: 'cc125plus', pave: 'ifLong' })));
ok(!lonelyDirect, 'click su particella isolata: nessun percorso diretto');

const gidx = buildGraphIndex(g);
const rescued = connectableCombos(g, gidx, lonely.lat, lonely.lon, duomo.lat, duomo.lon, 4)
  .some((c) => findRoute(g, c.a, c.b, { vehicle: 'cc125plus', pave: 'ifLong' }));
ok(rescued, 'click su particella isolata: percorso dal punto più vicino');

// Anche quando la destinazione è raggiungibile solo da nodi un po' più lontani,
// il ripiego sul grafo trasposto deve trovare una partenza valida.
const edgeA = { lat: 45.352023, lon: 9.310808 };
const edgeB = { lat: 45.521748, lon: 9.029513 };
const rev = buildReverse(g);
const edgeEnds = nearestNodes(g, edgeB.lat, edgeB.lon, 8,
  (i) => gidx.comp[i] === gidx.main && gidx.hasIn[i] === 1);
const canReach = reachableTo(g, rev, edgeEnds, { vehicle: 'cc125plus', pave: 'ifLong' });
const edgeStarts = nearestNodes(g, edgeA.lat, edgeA.lon, 6,
  (i) => canReach[i] === 1 && g.offset[i] !== g.offset[i + 1]);
const edgeRoute = edgeStarts.some((a) => edgeEnds.some((b) =>
  findRoute(g, a, b, { vehicle: 'cc125plus', pave: 'ifLong' })));
ok(edgeStarts.length > 0 && edgeRoute, 'click fuori rete: partenza agganciata al nodo raggiungibile più vicino');

if (failed) {
  console.error(`\n${failed} test falliti`);
  process.exit(1);
}
console.log('test del pavé superati');
