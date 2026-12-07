// Test delle etichette degli indirizzi usate toccando la mappa.
import { formatAddress, nearestStreetName } from '../src/address.ts';

let failed = 0;
function ok(cond, msg) {
  if (!cond) { failed++; console.error('✗', msg); }
  else console.log('✓', msg);
}

ok(formatAddress({ street: 'Via Roma', housenumber: '12' }) === 'Via Roma 12', 'via e civico');
ok(formatAddress({ street: 'Via Roma' }) === 'Via Roma', 'solo via');
ok(formatAddress({ name: 'Duomo' }) === 'Duomo', 'solo luogo');
ok(formatAddress({ street: ' Via Roma ', housenumber: ' 12 ' }) === 'Via Roma 12', 'spazi rimossi');
ok(formatAddress({}) === null, 'indirizzo vuoto');
ok(formatAddress(null) === null, 'risposta assente');

const index = [
  { name: 'Via Roma', lat: 45.0, lon: 9.0 },
  { name: 'Via Milano', lat: 45.01, lon: 9.01 },
  { name: 'Duomo', lat: 45.0001, lon: 9.0001, poi: true }
];
ok(nearestStreetName(index, 45.0002, 9.0002) === 'Via Roma', 'via più vicina');
ok(nearestStreetName(index, 45.0001, 9.0001) === 'Via Roma', 'i luoghi noti non contano come vie');
ok(nearestStreetName(index, 45.02, 9.02) === null, 'nessuna via entro il raggio');
ok(nearestStreetName(index, 45.0101, 9.0101) === 'Via Milano', 'seconda via');

if (failed) {
  console.error(`${failed} test degli indirizzi falliti`);
  process.exit(1);
}
console.log('test degli indirizzi superati');
