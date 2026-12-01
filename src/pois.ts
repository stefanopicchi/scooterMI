/**
 * Punti notevoli di Milano per la ricerca.
 * Le vie arrivano dal grafo OSM; questi sono i luoghi che la gente cerca
 * per nome e che non sono strade (stazioni, parchi, ospedali, stadi).
 */
export interface Poi {
  name: string;
  lat: number;
  lon: number;
}

export const POIS: Poi[] = [
  { name: 'Duomo', lat: 45.46410, lon: 9.19190 },
  { name: 'Stazione Centrale', lat: 45.48610, lon: 9.20470 },
  { name: 'Stazione Cadorna', lat: 45.46860, lon: 9.17570 },
  { name: 'Stazione Garibaldi', lat: 45.48430, lon: 9.18740 },
  { name: 'Stazione Lambrate', lat: 45.48530, lon: 9.23690 },
  { name: 'Stazione Rogoredo', lat: 45.43220, lon: 9.23890 },
  { name: 'Stazione Porta Genova', lat: 45.45230, lon: 9.16900 },
  { name: 'Castello Sforzesco', lat: 45.47030, lon: 9.17940 },
  { name: 'Parco Sempione', lat: 45.47410, lon: 9.17520 },
  { name: 'Brera', lat: 45.47200, lon: 9.18770 },
  { name: 'Navigli', lat: 45.45160, lon: 9.17460 },
  { name: 'Darsena', lat: 45.45230, lon: 9.17590 },
  { name: 'Porta Nuova', lat: 45.48240, lon: 9.19240 },
  { name: 'Bosco Verticale', lat: 45.48530, lon: 9.19070 },
  { name: 'Isola', lat: 45.48810, lon: 9.18900 },
  { name: 'Corso Como', lat: 45.48260, lon: 9.18770 },
  { name: 'San Siro', lat: 45.47800, lon: 9.12400 },
  { name: 'Ippodromo San Siro', lat: 45.48240, lon: 9.12970 },
  { name: 'Fiera Milano City', lat: 45.47880, lon: 9.15470 },
  { name: 'Bocconi', lat: 45.45070, lon: 9.19010 },
  { name: 'Politecnico', lat: 45.47810, lon: 9.22700 },
  { name: 'Bicocca', lat: 45.51400, lon: 9.21200 },
  { name: 'Città Studi', lat: 45.47810, lon: 9.23000 },
  { name: 'Policlinico', lat: 45.46430, lon: 9.19590 },
  { name: 'Ospedale Niguarda', lat: 45.50850, lon: 9.19150 },
  { name: 'Ospedale Sacco', lat: 45.50420, lon: 9.13550 },
  { name: 'Fatebenefratelli', lat: 45.47810, lon: 9.19020 },
  { name: 'IEO', lat: 45.46590, lon: 9.19830 },
  { name: 'Parco Nord', lat: 45.52260, lon: 9.19400 },
  { name: 'Idroscalo', lat: 45.46560, lon: 9.27900 },
  { name: 'Linate', lat: 45.44950, lon: 9.27830 },
  { name: 'Porta Romana', lat: 45.45200, lon: 9.20340 },
  { name: 'Porta Venezia', lat: 45.47420, lon: 9.20560 },
  { name: 'Porta Vittoria', lat: 45.46050, lon: 9.21130 },
  { name: 'Porta Genova', lat: 45.45230, lon: 9.16900 },
  { name: 'Sant\'Ambrogio', lat: 45.46240, lon: 9.17570 },
  { name: 'San Babila', lat: 45.46670, lon: 9.19850 },
  { name: 'Missori', lat: 45.46030, lon: 9.18840 },
  { name: 'Loreto', lat: 45.48520, lon: 9.21730 },
  { name: 'Piazzale Lotto', lat: 45.47900, lon: 9.14260 },
  { name: 'Viale Certosa', lat: 45.49730, lon: 9.14200 },
  { name: 'Viale Rubicone', lat: 45.52500, lon: 9.22100 },
  { name: 'Viale Zara', lat: 45.50390, lon: 9.19330 },
  { name: 'Corvetto', lat: 45.44030, lon: 9.22010 },
  { name: 'Barona', lat: 45.44690, lon: 9.14430 },
  { name: 'Affori', lat: 45.51520, lon: 9.16830 },
  { name: 'Bruzzano', lat: 45.52050, lon: 9.23300 },
  { name: 'Rogoredo', lat: 45.43250, lon: 9.24020 }
];
