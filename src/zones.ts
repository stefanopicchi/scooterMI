/**
 * Zone a traffico limitato: caricamento e verifica di attraversamento.
 */
export interface ZoneProps {
  id_amat?: number;
  tipo: 'AP' | 'DT' | 'ZTL' | 'AREA_B' | 'AREA_C' | 'DA';
  nome?: string;
  tratto?: string;
  deroghe?: string;
  note?: string;
  cartello?: string;
}

export interface Poly {
  props: ZoneProps;
  rings: number[][][]; // [ [ [lon,lat], ... ] ]
  bbox: [number, number, number, number];
}

export type ZonePoly = Poly;

export interface Zones {
  all: Poly[];
  areaB: Poly[];
  areaC: Poly[];
  ztl: Poly[];
}

function bboxOf(ring: number[][]): [number, number, number, number] {
  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
  for (const [lon, lat] of ring) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return [minLon, minLat, maxLon, maxLat];
}

export function loadZones(fc: any): Zones {
  const all: Poly[] = [];
  for (const f of fc.features) {
    const g = f.geometry;
    if (!g) continue;
    // un MultiPolygon è più poligoni distinti, non un poligono con più anelli
    const polys: number[][][][] =
      g.type === 'Polygon' ? [g.coordinates]
      : g.type === 'MultiPolygon' ? g.coordinates
      : [];
    for (const rings of polys) {
      if (!rings.length) continue;
      all.push({ props: f.properties, rings, bbox: bboxOf(rings[0]) });
    }
  }
  return {
    all,
    areaB: all.filter((z) => z.props.tipo === 'AREA_B'),
    areaC: all.filter((z) => z.props.tipo === 'AREA_C'),
    ztl: all.filter((z) => z.props.tipo === 'ZTL')
  };
}

/** Ray casting su un anello. */
function inRing(lon: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    if ((yi > lat) !== (yj > lat) &&
        lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

export function inZone(z: Poly, lon: number, lat: number): boolean {
  const [x0, y0, x1, y1] = z.bbox;
  if (lon < x0 || lon > x1 || lat < y0 || lat > y1) return false;
  // primo anello = contorno, gli altri = buchi
  if (!inRing(lon, lat, z.rings[0])) return false;
  for (let i = 1; i < z.rings.length; i++) if (inRing(lon, lat, z.rings[i])) return false;
  return true;
}

/** Quali zone vengono attraversate dal percorso. */
export function zonesCrossed(coords: [number, number][], zones: Poly[], step = 3): Poly[] {
  const hit = new Set<Poly>();
  for (let i = 0; i < coords.length; i += step) {
    const [lon, lat] = coords[i];
    for (const z of zones) {
      if (hit.has(z)) continue;
      if (inZone(z, lon, lat)) hit.add(z);
    }
  }
  return [...hit];
}

/**
 * Le moto possono entrare nella ZTL? Nelle deroghe del Comune compare
 * "moto", "motocicli", "ciclomotori" o "cicli-moto" quando il transito è
 * consentito; altrimenti la ZTL vale anche per noi.
 */
const MOTO_RE = /\b(moto|motocicli|motociclo|motoveicoli|motoveicolo|ciclomotori|ciclomotore|cicli[\s-]*moto)\b/i;

export function motoAllowed(z: ZonePoly): boolean {
  return MOTO_RE.test(`${z.props.deroghe || ''} ${z.props.note || ''}`);
}

/**
 * Orario o condizione di attività, se la nota la riporta in modo leggibile.
 * Le note tipo "c/s 8-11" (carico/scarico) vengono ignorate.
 */
export function zoneHours(z: ZonePoly): string {
  const note = (z.props.note || '').replace(/\s+/g, ' ').trim();
  if (!/attiv|dalle\s+\d|vietato\s+dalle/i.test(note)) return '';
  return note
    .replace(/\bdalle\s+dalle\b/gi, 'dalle')
    .replace(/^./, (c) => c.toUpperCase());
}
