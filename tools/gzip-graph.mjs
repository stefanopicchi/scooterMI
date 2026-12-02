// Comprime il grafo per il trasferimento.
// Cloudflare non comprime application/octet-stream, quindi il file viaggerebbe
// a 9 MB: lo comprimiamo noi e il browser lo decomprime con DecompressionStream.
import fs from 'fs';
import zlib from 'zlib';

const SRC = 'public/data/graph.bin';
const OUT = 'public/data/graph.bin.gz';

if (!fs.existsSync(SRC)) {
  console.error('manca', SRC);
  process.exit(1);
}

const raw = fs.readFileSync(SRC);
const gz = zlib.gzipSync(raw, { level: 9 });
fs.writeFileSync(OUT, gz);

const mb = (n) => (n / 1048576).toFixed(2) + ' MB';
console.log(`grafo: ${mb(raw.length)} -> ${mb(gz.length)} (${Math.round((gz.length / raw.length) * 100)}%)`);
