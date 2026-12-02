// Copia il grafo in public/data/graph.json.
// Cloudflare decide la compressione dal tipo dedotto dall'estensione: un .bin
// resta application/octet-stream e viaggia a 9 MB, un .json viene compresso
// (~3 MB). Il contenuto è identico e binario: il client lo legge con arrayBuffer().
import fs from 'fs';

const SRC = 'public/data/graph.bin';
const OUT = 'public/data/graph.json';

if (!fs.existsSync(SRC)) {
  console.error('manca', SRC);
  process.exit(1);
}

const src = fs.statSync(SRC);
const out = fs.existsSync(OUT) ? fs.statSync(OUT) : null;
if (!out || out.size !== src.size || out.mtimeMs < src.mtimeMs) {
  fs.copyFileSync(SRC, OUT);
  console.log('graph.json aggiornato:', (src.size / 1048576).toFixed(2), 'MB');
}
