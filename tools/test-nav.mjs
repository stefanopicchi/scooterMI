// Verifica la logica della navigazione senza browser.
// Uso: node tools/test-nav.mjs
import fs from 'fs';
import { loadGraph, findRoute } from '../src/router.ts';
import {
  buildNavRoute, projectOnRoute, remainingSeconds, nextStep, currentStep,
  instructionText, formatDistance, turnAngle, classifyTurn, bearingBetween
} from '../src/nav.ts';

let failed = 0;
const ok = (cond, msg) => {
  if (cond) console.log('  ok   ' + msg);
  else { console.error('  FAIL ' + msg); failed++; }
};

const buf = fs.readFileSync('public/data/graph.bin');
const g = loadGraph(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));

const opts = { vehicle: 'cc125plus', pave: 'ifLong' };
const A = 45.4641, B = 45.4845;
const a = (() => {
  let best = 0, bd = Infinity;
  for (let i = 0; i < g.meta.nodeCount; i++) {
    const d = (g.lat[i] / 1e7 - A) ** 2 + (g.lon[i] / 1e7 - 9.1919) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  return best;
})();
const b = (() => {
  let best = 0, bd = Infinity;
  for (let i = 0; i < g.meta.nodeCount; i++) {
    const d = (g.lat[i] / 1e7 - B) ** 2 + (g.lon[i] / 1e7 - 9.2045) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  return best;
})();

const route = findRoute(g, a, b, opts);
ok(!!route, 'percorso Duomo -> Centrale trovato');
if (!route) process.exit(1);

const coords = route.path.map((i) => [g.lon[i] / 1e7, g.lat[i] / 1e7]);
const nav = buildNavRoute(g, route);

console.log('  passi:', nav.steps.map((s) => `${s.kind}@${Math.round(s.at)}m ${s.name}`).join(' | '));

ok(nav.steps.length >= 3, 'almeno partenza, una manovra e arrivo');
ok(nav.steps[0].kind === 'start', 'il primo passo è la partenza');
ok(nav.steps[nav.steps.length - 1].kind === 'arrive', 'l’ultimo passo è l’arrivo');
ok(Math.abs(nav.distance - route.distance) <= 1, 'distanza coerente con il router');
ok(Math.abs(nav.duration - route.duration) <= 1, 'durata coerente con il router');
ok(nav.cum.every((v, i) => i === 0 || v >= nav.cum[i - 1]), 'distanze cumulate monotone');
ok(nav.steps.every((s) => s.at >= 0 && s.at <= nav.distance + 1), 'manovre dentro il percorso');

let stepOk = true;
for (let i = 0; i < nav.steps.length - 2; i++) {
  const gap = nav.steps[i + 1].at - nav.steps[i].at;
  if (Math.abs(gap - nav.steps[i].distance) > 1) stepOk = false;
}
ok(stepOk, 'la distanza di ogni passo arriva alla manovra successiva');

const mid = Math.floor(route.path.length / 2);
const proj = projectOnRoute(coords, nav.cum, g.lat[route.path[mid]] / 1e7, g.lon[route.path[mid]] / 1e7, 0, coords.length);
ok(!!proj, 'proiezione di un punto del percorso');
ok(proj && proj.off < 1, 'punto sulla traccia: fuori percorso ~0 m');
ok(proj && Math.abs(proj.along - nav.cum[mid]) < 2, 'distanza percorsa coerente');

const offPoint = projectOnRoute(coords, nav.cum, g.lat[route.path[mid]] / 1e7 + 0.0015, g.lon[route.path[mid]] / 1e7, 0, coords.length);
ok(offPoint && offPoint.off > 80, 'punto lontano: fuori percorso oltre 80 m');

// GPS che salta avanti (app ripresa in background): la proiezione deve
// ritrovare il punto giusto e non segnalare un falso fuori percorso.
const jump = projectOnRoute(coords, nav.cum, g.lat[route.path[mid]] / 1e7, g.lon[route.path[mid]] / 1e7, 0, 45, 8);
ok(jump && jump.off < 5, 'salto GPS avanti: punto ritrovato sul percorso');
ok(jump && Math.abs(jump.along - nav.cum[mid]) < 5, 'salto GPS avanti: avanzamento corretto');

const ahead = nextStep(nav.steps, 0);
ok(!!ahead && ahead.kind !== 'start', 'la prossima manovra non è la partenza');
ok(nextStep(nav.steps, nav.distance)?.kind === 'arrive', 'a fine percorso la prossima è l’arrivo');
ok(currentStep(nav.steps, 0)?.kind === 'start', 'all’inizio il tratto corrente è la partenza');

const rem = remainingSeconds(nav, proj);
ok(rem > 0 && rem < nav.duration, 'tempo rimanente compreso tra 0 e durata');

ok(Math.abs(turnAngle(10, 350)) === 20 && turnAngle(10, 350) < 0, 'turnAngle normalizzato a sinistra');
ok(classifyTurn(90) === 'right' && classifyTurn(-90) === 'left', 'destra/sinistra');
ok(classifyTurn(30) === 'slight-right' && classifyTurn(0) === 'straight', 'leggera/dritto');
ok(classifyTurn(170) === 'uturn', 'inversione a U');

ok(/Tra .* gira a destra/.test(instructionText({ kind: 'right', name: 'Via Roma', at: 0, distance: 0, bearing: 0 }, 200)), 'istruzione con distanza');
ok(instructionText({ kind: 'right', name: 'Via Roma', at: 0, distance: 0, bearing: 0 }, 10) === 'Gira a destra in Via Roma', 'istruzione immediata');
ok(formatDistance(950) === '950 m' && formatDistance(1200) === '1,2 km', 'formato distanze');

const brg = bearingBetween(45.46, 9.19, 45.47, 9.19);
ok(Math.abs(brg - 0) < 1, 'bearing verso nord');

if (failed) {
  console.error(`\n${failed} test falliti`);
  process.exit(1);
}
console.log('test della navigazione superati');
