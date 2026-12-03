/**
 * Classe Euro dei motoveicoli e divieti di Area B / Area C.
 *
 * Fonte: Comune di Milano, "Area B | Calendario dei divieti"
 * (aggiornato il 15/10/2026). Le stesse limitazioni valgono in Area C.
 *
 * La classe si legge sul libretto di circolazione, campo V9.
 */

export type EuroClass =
  | 'unknown'
  | 'electric'
  | '2t-01'
  | '2t-23'
  | '2t-4'
  | '4t-012'
  | '4t-3'
  | '4t-4'
  | 'diesel-01'
  | 'diesel-23'
  | 'diesel-45';

export const EURO_CLASSES: EuroClass[] = [
  'unknown',
  'electric',
  '4t-4', '4t-3', '4t-012',
  '2t-4', '2t-23', '2t-01',
  'diesel-45', 'diesel-23', 'diesel-01'
];

export const EURO_LABEL: Record<EuroClass, string> = {
  unknown: 'Non so',
  electric: 'Elettrico',
  '4t-4': '4 tempi Euro 4+',
  '4t-3': '4 tempi Euro 3',
  '4t-012': '4 tempi Euro 0–2',
  '2t-4': '2 tempi Euro 4+',
  '2t-23': '2 tempi Euro 2–3',
  '2t-01': '2 tempi Euro 0–1',
  'diesel-45': 'Diesel Euro 4–5',
  'diesel-23': 'Diesel Euro 2–3',
  'diesel-01': 'Diesel Euro 0–1'
};

export function isEuroClass(v: string | null | undefined): v is EuroClass {
  return !!v && (EURO_CLASSES as string[]).includes(v);
}

type Rule =
  | { kind: 'ok' }
  | { kind: 'banned' }
  | { kind: 'from'; date: [number, number, number] };

const RULES: Record<Exclude<EuroClass, 'unknown'>, Rule> = {
  electric: { kind: 'ok' },
  '4t-4': { kind: 'ok' },
  '4t-3': { kind: 'from', date: [2028, 10, 1] },
  '4t-012': { kind: 'from', date: [2027, 10, 1] },
  '2t-4': { kind: 'from', date: [2030, 10, 1] },
  '2t-23': { kind: 'from', date: [2027, 10, 1] },
  '2t-01': { kind: 'banned' },
  'diesel-45': { kind: 'from', date: [2030, 10, 1] },
  'diesel-23': { kind: 'from', date: [2027, 10, 1] },
  'diesel-01': { kind: 'banned' }
};

const MONTHS = [
  'gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno',
  'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'
];

export type EuroState = 'ok' | 'banned' | 'future' | 'unknown';

export interface EuroStatus {
  state: EuroState;
  /** Frase breve, senza il nome della classe. */
  short: string;
  /** Data del prossimo divieto, se c'è. */
  date?: string;
}

function dateLabel([y, m, d]: [number, number, number]) {
  return `${d}° ${MONTHS[m - 1]} ${y}`;
}

export function euroStatus(e: EuroClass, now = new Date()): EuroStatus {
  if (e === 'unknown') {
    return { state: 'unknown', short: 'Scegli la classe Euro per sapere se puoi entrare in Area B e C.' };
  }

  const rule = RULES[e];
  if (rule.kind === 'ok') return { state: 'ok', short: 'Nessun divieto per classe Euro.' };
  if (rule.kind === 'banned') return { state: 'banned', short: 'Vietato in Area B e C.' };

  const [y, m, d] = rule.date;
  const from = new Date(y, m - 1, d);
  const label = dateLabel(rule.date);
  if (now >= from) return { state: 'banned', short: 'Vietato in Area B e C.', date: label };
  return { state: 'future', short: `Ammesso ora, vietato dal ${label}.`, date: label };
}

/** Pasqua gregoriana: serve per il lunedì dell'Angelo. */
function easter(year: number): Date {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

function isHoliday(d: Date): boolean {
  const key = `${d.getMonth() + 1}-${d.getDate()}`;
  if (['1-1', '1-6', '4-25', '5-1', '6-2', '8-15', '11-1', '12-8', '12-25', '12-26'].includes(key)) {
    return true;
  }
  const e = easter(d.getFullYear());
  const monday = new Date(e.getFullYear(), e.getMonth(), e.getDate() + 1);
  return d.getMonth() === monday.getMonth() && d.getDate() === monday.getDate();
}

/** Area B e Area C sono attive lun–ven 7:30–19:30, festivi esclusi. */
export function areaOpen(now = new Date()): boolean {
  const day = now.getDay();
  if (day === 0 || day === 6 || isHoliday(now)) return false;
  const minutes = now.getHours() * 60 + now.getMinutes();
  return minutes >= 7 * 60 + 30 && minutes < 19 * 60 + 30;
}
