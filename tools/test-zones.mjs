import fs from 'node:fs';
import { euroStatus } from '../src/euro.ts';
import { loadZones, motoAllowed, zoneHours } from '../src/zones.ts';

let failed = 0;
function ok(cond, msg) {
  if (cond) console.log('  ok   ' + msg);
  else { failed++; console.error('  FAIL ' + msg); }
}

// Data fissa: i test non devono cambiare risultato col passare dei mesi.
const now = new Date(2026, 11, 3);

console.log('== classi Euro (al 3/12/2026)');
ok(euroStatus('2t-01', now).state === 'banned', '2T Euro 0–1 vietato');
ok(euroStatus('diesel-01', now).state === 'banned', 'diesel Euro 0–1 vietato');
ok(euroStatus('4t-012', now).state === 'future', '4T Euro 0–2 ammesso ora');
ok(euroStatus('4t-012', now).date === '1° ottobre 2027', '4T Euro 0–2 vietato dal 2027');
ok(euroStatus('2t-23', now).date === '1° ottobre 2027', '2T Euro 2–3 vietato dal 2027');
ok(euroStatus('4t-3', now).date === '1° ottobre 2028', '4T Euro 3 vietato dal 2028');
ok(euroStatus('2t-4', now).date === '1° ottobre 2030', '2T Euro 4 vietato dal 2030');
ok(euroStatus('4t-4', now).state === 'ok', '4T Euro 4+ ammesso');
ok(euroStatus('electric', now).state === 'ok', 'elettrico ammesso');

console.log('== ZTL');
const url = new URL('../public/data/zones.geojson', import.meta.url);
const zones = loadZones(JSON.parse(fs.readFileSync(url, 'utf8')));
const unique = new Map();
for (const z of zones.ztl) unique.set(z.props.id_amat, z);
const yes = [...unique.values()].filter(motoAllowed);
const no = [...unique.values()].filter((z) => !motoAllowed(z));
ok(unique.size === 23, `23 ZTL (trovate ${unique.size})`);
ok(yes.length === 6, `6 ZTL aperte alle moto (trovate ${yes.length})`);
ok(no.length === 17, `17 ZTL chiuse alle moto (trovate ${no.length})`);
const arco = zones.ztl.find((z) => z.props.nome === 'Arco della Pace');
ok(!!arco && !motoAllowed(arco), 'Arco della Pace chiusa alle moto');
ok(!!arco && zoneHours(arco).includes('22:00'), 'Arco della Pace attiva 22–6');

if (failed) {
  console.error(`\n${failed} test falliti`);
  process.exit(1);
}
console.log('\ntutti i test passano');
