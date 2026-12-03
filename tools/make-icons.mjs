// Genera le icone PNG della PWA senza dipendenze esterne.
// Uso: node tools/make-icons.mjs
import fs from 'fs';
import zlib from 'zlib';

const BG = [15, 23, 42];
const GREEN = [74, 222, 128];
const LIGHT = [226, 232, 240];

// ------------------------------------------------------------------ disegno
const segDist = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax, dy = by - ay;
  const L = dx * dx + dy * dy;
  let t = L ? ((px - ax) * dx + (py - ay) * dy) / L : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};

const RING = (cx, cy, r, w) => ({ type: 'ring', cx, cy, r, w });
const LINE = (pts, w) => ({ type: 'line', pts, w });

// coordinate su una griglia 512
const SHAPES = [
  RING(146, 340, 56, 26),
  RING(366, 340, 56, 26),
  LINE([[146, 340], [224, 340], [266, 200], [338, 200]], 26),
  LINE([[330, 200], [382, 200]], 26)
];

const hit = (x, y, s, t) => (s.type === 'ring'
  ? Math.abs(Math.hypot(x - s.cx, y - s.cy) - s.r) < s.w / 2
  : s.pts.some((p, i) => i > 0 && segDist(x, y, s.pts[i - 1][0], s.pts[i - 1][1], p[0], p[1]) < s.w / 2));

const sample = (x, y, scale = 1) => {
  // dall'alto in basso: le linee chiare coprono i cerchi verdi
  let c = BG;
  if (scale !== 1) {
    // per l'icona maskable il disegno resta dentro la zona sicura
    x = 256 + (x - 256) / scale;
    y = 256 + (y - 256) / scale;
  }
  for (const s of SHAPES) if (hit(x, y, s)) c = s.type === 'ring' ? GREEN : LIGHT;
  return c;
};

function draw(size, scale = 1) {
  const SS = 3; // supersampling per bordi morbidi
  const buf = Buffer.alloc(size * size * 4);
  const k = size / 512;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0;
      for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
        const c = sample((px + (sx + 0.5) / SS) / k, (py + (sy + 0.5) / SS) / k, scale);
        r += c[0]; g += c[1]; b += c[2];
      }
      const n = SS * SS;
      const o = (py * size + px) * 4;
      buf[o] = Math.round(r / n);
      buf[o + 1] = Math.round(g / n);
      buf[o + 2] = Math.round(b / n);
      buf[o + 3] = 255;
    }
  }
  return buf;
}

// ------------------------------------------------------------------ png
const crcTable = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};

function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filtro nullo
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

for (const [size, file, scale] of [
  [192, 'public/icon-192.png', 1],
  [512, 'public/icon-512.png', 1],
  [512, 'public/icon-maskable-512.png', 0.86],
  [180, 'public/apple-touch-icon.png', 0.94]
]) {
  fs.writeFileSync(file, png(size, draw(size, scale)));
  console.log('scritto', file, (fs.statSync(file).size / 1024).toFixed(1), 'KB');
}
