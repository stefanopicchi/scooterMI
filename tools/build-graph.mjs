// Costruisce il grafo di routing per ScooterMI.
// Uso: node tools/build-graph.mjs <lombardia.osm.pbf> <corsie_geo.geojson> <ztl.geojson> [outDir]
import fs from 'fs';
import path from 'path';
import PbfParser from 'osm-pbf-parser';

const [, , PBF, CORSIE_PATH, ZTL_PATH, OUT_DIR = 'public/data'] = process.argv;
if (!PBF || !CORSIE_PATH) {
  console.error('uso: node tools/build-graph.mjs <pbf> <corsie_geo.geojson> <ztl.geojson> [outDir]');
  process.exit(1);
}

const CENTER = { lat: 45.4642, lon: 9.1900 };
const RADIUS_KM = 13;

// ---------------------------------------------------------------- velocità
const SPEED = {
  motorway: 50, trunk: 50, primary: 40, secondary: 35, tertiary: 30,
  unclassified: 25, residential: 22, living_street: 14, service: 12, road: 22,
  motorway_link: 35, trunk_link: 35, primary_link: 30, secondary_link: 28, tertiary_link: 25
};
const USABLE = new Set(Object.keys(SPEED));
const PAVE_SURFACE = new Set(['sett', 'paving_stones', 'cobblestone', 'unhewn_cobblestone', 'stone', 'metal', 'wood']);
const BAD_ACCESS = new Set(['no', 'private']);

// regole: bit
const F_PSV = 1 << 0;   // corsia riservata dove la moto è ammessa
const F_PAVE = 1 << 1;  // pavé
const F_MOTORWAY = 1 << 2; // autostrada / extraurbana principale

const r1e7 = (v) => Math.round(v * 1e7);

// ---------------------------------------------------------------- geometria
const hav = (a, b) => {
  const R = 6371000, p = Math.PI / 180;
  const dLat = (b[0] - a[0]) * p, dLon = (b[1] - a[1]) * p;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * p) * Math.cos(b[0] * p) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
};
const dLat = RADIUS_KM / 111.32;
const dLon = RADIUS_KM / (111.32 * Math.cos((CENTER.lat * Math.PI) / 180));
const inBox = (lat, lon) => lat > CENTER.lat - dLat && lat < CENTER.lat + dLat && lon > CENTER.lon - dLon && lon < CENTER.lon + dLon;
const inRadius = (lat, lon) => hav([CENTER.lat, CENTER.lon], [lat, lon]) <= RADIUS_KM * 1000;

// ---------------------------------------------------------------- indice corsie
const corsie = JSON.parse(fs.readFileSync(CORSIE_PATH, 'utf8'));
const psv = []; // {a:[lon,lat], b:[lon,lat]}
for (const f of corsie.features) {
  if (f.properties.moto !== 'si') continue;
  const g = f.geometry;
  const lines = g.type === 'LineString' ? [g.coordinates] : g.coordinates;
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) {
      psv.push({ a: line[i - 1], b: line[i], props: f.properties });
    }
  }
}
console.log('segmenti di corsia riservata (moto ammesse):', psv.length);

// griglia per la ricerca spaziale (celle da ~0.001°)
const CELL = 0.001;
const grid = new Map();
const cellKey = (lon, lat) => Math.floor(lon / CELL) + ',' + Math.floor(lat / CELL);
for (let i = 0; i < psv.length; i++) {
  const s = psv[i];
  const x0 = Math.floor(Math.min(s.a[0], s.b[0]) / CELL), x1 = Math.floor(Math.max(s.a[0], s.b[0]) / CELL);
  const y0 = Math.floor(Math.min(s.a[1], s.b[1]) / CELL), y1 = Math.floor(Math.max(s.a[1], s.b[1]) / CELL);
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
    const k = x + ',' + y;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(i);
  }
}
// distanza punto-segmento in gradi (sufficiente a questa scala)
const segDist2 = (px, py, a, b) => {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L = dx * dx + dy * dy;
  let t = L ? ((px - a[0]) * dx + (py - a[1]) * dy) / L : 0;
  t = Math.max(0, Math.min(1, t));
  const qx = a[0] + t * dx, qy = a[1] + t * dy;
  return (px - qx) ** 2 + (py - qy) ** 2;
};
const nearPsv = (lon, lat) => {
  const tol = (12 / 111000) ** 2; // 12 m
  const cx = Math.floor(lon / CELL), cy = Math.floor(lat / CELL);
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
    const cand = grid.get(cx + dx + ',' + (cy + dy));
    if (!cand) continue;
    for (const i of cand) {
      const s = psv[i];
      if (segDist2(lon, lat, s.a, s.b) <= tol) return true;
    }
  }
  return false;
};

// ---------------------------------------------------------------- lettura OSM
const osmToIdx = new Map();
const lat = [], lon = [];
const ways = [];

const t0 = Date.now();
const stream = fs.createReadStream(PBF).pipe(PbfParser());

stream.on('data', (batch) => {
  for (const it of batch) {
    if (it.type === 'node') {
      if (!inBox(it.lat, it.lon)) continue;
      const i = lat.length;
      lat.push(r1e7(it.lat));
      lon.push(r1e7(it.lon));
      osmToIdx.set(it.id, i);
      continue;
    }
    if (it.type !== 'way') continue;
    const t = it.tags || {};
    if (!USABLE.has(t.highway)) continue;
    if (t.access && BAD_ACCESS.has(t.access)) continue;
    if (t.motor_vehicle === 'no' || t.motorcycle === 'no') continue;
    // aree pedonali: ammesse solo se il motorino è espressamente autorizzato
    if (t.highway === 'pedestrian') {
      const mot = t.motor_vehicle || t.motorcycle || t.vehicle;
      if (!mot || !['yes', 'permissive', 'destination', 'designated'].includes(mot)) continue;
    }
    if (t.highway === 'service' && t.service === 'parking_aisle' && t.access === 'private') continue;
    const refs = it.refs || [];
    if (refs.length < 2) continue;
    // tieni solo le way che toccano il nostro riquadro
    let touch = false;
    for (let i = 0; i < refs.length; i++) { if (osmToIdx.has(refs[i])) { touch = true; break; } }
    if (!touch) continue;
    ways.push({ refs, tags: t });
  }
});

stream.on('end', () => {
  console.log('nodi letti:', lat.length, '| way usabili:', ways.length, '| parse', ((Date.now() - t0) / 1000).toFixed(0) + 's');

  // -------------------------------------------------------------- indici nomi
  const nameIdx = new Map();
  const names = [];

  // -------------------------------------------------------------- archi
  const arcTarget = [];
  const arcLen = [];
  const arcSpeed = [];
  const arcFlags = [];
  const arcName = [];
  const arcPaveRun = [];
  const adj = new Map(); // nodeIdx -> [arcIdx]

  const addArc = (from, to, lenM, speed, flags, nameId, paveRun) => {
    const id = arcTarget.length;
    arcTarget.push(to);
    arcLen.push(Math.min(65535, Math.round(lenM)));
    arcSpeed.push(Math.min(255, Math.round(speed)));
    arcFlags.push(flags);
    arcName.push(nameId);
    arcPaveRun.push(Math.min(65535, Math.round(paveRun)));
    let a = adj.get(from);
    if (!a) { a = []; adj.set(from, a); }
    a.push(id);
  };

  let skippedOut = 0;
  for (const w of ways) {
    const t = w.tags;
    const hw = t.highway;
    let speed = SPEED[hw] ?? 20;

    let nameId = 0xffff;
    if (t.name) {
      let id = nameIdx.get(t.name);
      if (id === undefined) { id = names.length; names.push(t.name); nameIdx.set(t.name, id); }
      nameId = id;
    }

    const isPave = PAVE_SURFACE.has(t.surface || '');
    const isMotorway = hw === 'motorway' || hw === 'trunk' || hw === 'motorway_link' || hw === 'trunk_link';

    // direzione consentita
    const onewayTag = t.oneway || (t.junction === 'roundabout' || t.junction === 'circular' ? 'yes' : '');
    const forward = onewayTag !== '-1' && onewayTag !== 'reverse';
    const backward = onewayTag !== 'yes' && onewayTag !== 'true' && onewayTag !== '1' && onewayTag !== '-1';

    // lunghezza del tratto in pavé dentro questa way (per la soglia "evita se possibile")
    const pts = w.refs.map((r) => osmToIdx.get(r));
    const segLen = [];
    const segPave = [];
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      if (a === undefined || b === undefined) { segLen.push(0); segPave.push(false); continue; }
      const la = lat[a] / 1e7, lo = lon[a] / 1e7;
      const lb = lat[b] / 1e7, lob = lon[b] / 1e7;
      const d = hav([la, lo], [lb, lob]);
      segLen.push(d); segPave.push(isPave);
      total += d;
    }
    // run: lunghezza totale del pavé contiguo nella way
    const paveTotal = segPave.reduce((s, p, i) => s + (p ? segLen[i] : 0), 0);

    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      if (a === undefined || b === undefined) continue;
      const la = lat[a] / 1e7, lo = lon[a] / 1e7;
      const lb = lat[b] / 1e7, lob = lon[b] / 1e7;
      if (!inRadius((la + lb) / 2, (lo + lob) / 2)) { skippedOut++; continue; }

      let flags = 0;
      if (isPave) flags |= F_PAVE;
      if (isMotorway) flags |= F_MOTORWAY;

      // corsia riservata: verifico il punto medio
      const midLon = (lo + lob) / 2, midLat = (la + lb) / 2;
      let s = speed;
      if (nearPsv(midLon, midLat)) {
        flags |= F_PSV;
        s = Math.min(40, speed * 1.4);
      }

      const L = i > 0 ? segLen[i - 1] : 0;
      if (forward) addArc(a, b, L, s, flags, nameId, isPave ? paveTotal : 0);
      if (backward) addArc(b, a, L, s, flags, nameId, isPave ? paveTotal : 0);
    }
  }

  console.log('archi:', arcTarget.length, '| segmenti fuori raggio:', skippedOut, '| nomi:', names.length);

  // -------------------------------------------------------------- nodi usati -> compattazione
  const usedSet = new Set();
  for (const [from, list] of adj) {
    usedSet.add(from);
    for (const id of list) usedSet.add(arcTarget[id]);
  }
  const oldIds = [...usedSet].sort((a, b) => a - b);
  const remap = new Map();
  oldIds.forEach((old, i) => remap.set(old, i));
  const N = oldIds.length;
  const A = arcTarget.length;

  // CSR
  const nodeLat = new Int32Array(N), nodeLon = new Int32Array(N);
  oldIds.forEach((old, i) => { nodeLat[i] = lat[old]; nodeLon[i] = lon[old]; });

  const arcOffset = new Uint32Array(N + 1);
  const arcTo = new Uint32Array(A);
  const arcLength = new Uint16Array(A);
  const arcSpeedA = new Uint8Array(A);
  const arcFlagsA = new Uint8Array(A);
  const arcNameA = new Uint16Array(A);
  const arcPaveA = new Uint16Array(A);

  // conta per nodo
  for (const [from, list] of adj) arcOffset[remap.get(from) + 1] += list.length;
  for (let i = 0; i < N; i++) arcOffset[i + 1] += arcOffset[i];

  const cursor = arcOffset.slice(0, N);
  for (const [from, list] of adj) {
    const f = remap.get(from);
    for (const id of list) {
      const k = cursor[f]++;
      arcTo[k] = remap.get(arcTarget[id]);
      arcLength[k] = arcLen[id];
      arcSpeedA[k] = arcSpeed[id];
      arcFlagsA[k] = arcFlags[id];
      arcNameA[k] = arcName[id];
      arcPaveA[k] = arcPaveRun[id];
    }
  }

  // -------------------------------------------------------------- nomi (blob utf8)
  const nameOffsets = new Uint32Array(names.length + 1);
  let blobLen = 0;
  const parts = names.map((n) => Buffer.from(n, 'utf8'));
  parts.forEach((p, i) => { nameOffsets[i] = blobLen; blobLen += p.length; });
  nameOffsets[names.length] = blobLen;
  const nameBlob = Buffer.concat(parts);

  // -------------------------------------------------------------- scrittura
  const HEADER = 64;
  const size =
    HEADER +
    8 + N * 4 * 2 +            // lat + lon
    4 * (N + 1) +              // arcOffset
    A * (4 + 2 + 1 + 1 + 2 + 2) + // arcTo, len, speed, flags, name, pave
    4 * (names.length + 1) + blobLen;

  const buf = Buffer.alloc(size);
  let o = 0;
  buf.write('SCMI', o, 'ascii'); o += 4;
  buf.writeUInt16LE(1, o); o += 2;
  buf.writeUInt16LE(0, o); o += 2;
  buf.writeUInt32LE(N, o); o += 4;
  buf.writeUInt32LE(A, o); o += 4;
  buf.writeUInt32LE(names.length, o); o += 4;
  buf.writeDoubleLE(CENTER.lon - dLon, o); o += 8;
  buf.writeDoubleLE(CENTER.lat - dLat, o); o += 8;
  buf.writeDoubleLE(CENTER.lon + dLon, o); o += 8;
  buf.writeDoubleLE(CENTER.lat + dLat, o); o += 8;
  o = HEADER;

  Buffer.from(nodeLat.buffer, 0, N * 4).copy(buf, o); o += N * 4;
  Buffer.from(nodeLon.buffer, 0, N * 4).copy(buf, o); o += N * 4;
  Buffer.from(arcOffset.buffer, 0, (N + 1) * 4).copy(buf, o); o += (N + 1) * 4;
  Buffer.from(arcTo.buffer, 0, A * 4).copy(buf, o); o += A * 4;
  Buffer.from(arcLength.buffer, 0, A * 2).copy(buf, o); o += A * 2;
  Buffer.from(arcSpeedA.buffer, 0, A).copy(buf, o); o += A;
  Buffer.from(arcFlagsA.buffer, 0, A).copy(buf, o); o += A;
  Buffer.from(arcNameA.buffer, 0, A * 2).copy(buf, o); o += A * 2;
  Buffer.from(arcPaveA.buffer, 0, A * 2).copy(buf, o); o += A * 2;
  Buffer.from(nameOffsets.buffer, 0, (names.length + 1) * 4).copy(buf, o); o += (names.length + 1) * 4;
  nameBlob.copy(buf, o); o += blobLen;

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'graph.bin'), buf);

  // zone per gli avvisi
  if (ZTL_PATH && fs.existsSync(ZTL_PATH)) {
    const z = JSON.parse(fs.readFileSync(ZTL_PATH, 'utf8'));
    fs.writeFileSync(path.join(OUT_DIR, 'zones.geojson'), JSON.stringify(z));
  }

  const stats = { nodes: N, arcs: A, names: names.length, bytes: buf.length, psvArcs: 0, paveArcs: 0 };
  for (let i = 0; i < A; i++) {
    if (arcFlagsA[i] & F_PSV) stats.psvArcs++;
    if (arcFlagsA[i] & F_PAVE) stats.paveArcs++;
  }
  fs.writeFileSync(path.join(OUT_DIR, 'graph-meta.json'), JSON.stringify(stats, null, 1));
  console.log('scritto graph.bin:', (buf.length / 1048576).toFixed(1), 'MB');
  console.log('nodi', N, '| archi', A, '| corsia', stats.psvArcs, '| pavé', stats.paveArcs);
});
