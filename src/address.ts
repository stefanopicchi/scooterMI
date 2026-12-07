export type AddressIndex = ReadonlyArray<{ name: string; lat: number; lon: number; poi?: boolean }>;

const RAD = Math.PI / 180;
const EARTH_R = 6371000;

function distanceM(lat1: number, lon1: number, lat2: number, lon2: number) {
  const dLat = (lat2 - lat1) * RAD;
  const dLon = (lon2 - lon1) * RAD;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.sqrt(a));
}

export type AddressProps = {
  street?: string;
  housenumber?: string;
  name?: string;
};

/**
 * Compone l'etichetta di un indirizzo: "Via Roma 12".
 * Se manca il civico usa solo la via; se manca anche la via ripiega sul nome
 * del luogo (piazza, stazione, negozio...).
 */
export function formatAddress(p: AddressProps | null | undefined): string | null {
  if (!p) return null;
  const street = (p.street || '').trim();
  const number = (p.housenumber || '').trim();
  const name = (p.name || '').trim();
  if (street) return number ? `${street} ${number}` : street;
  if (name) return name;
  return null;
}

/**
 * Via più vicina nell'indice locale del grafo. Serve da ripiego immediato
 * (e da riserva quando il servizio di reverse geocoding non risponde).
 */
export function nearestStreetName(
  index: AddressIndex,
  lat: number,
  lon: number,
  maxM = 500
): string | null {
  let best: string | null = null;
  let bestD = Infinity;
  for (const x of index) {
    if (x.poi) continue;
    const d = distanceM(lat, lon, x.lat, x.lon);
    if (d < bestD) {
      bestD = d;
      best = x.name;
    }
  }
  return best !== null && bestD <= maxM ? best : null;
}
