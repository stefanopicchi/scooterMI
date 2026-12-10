# ScooterMI

Percorsi per scooter e moto a Milano, pensati per sfruttare le **corsie riservate**
dove la moto è ammessa, evitare il **pavé** e avvisare quando si entra in
**Area B / Area C** o in una **ZTL** vietata alle moto.

Il calcolo del percorso gira **interamente nel browser**: nessun server, nessuna
API a pagamento, nessuna chiave. Il sito è una PWA installabile: si apre una
volta, resta in cache e funziona anche con la rete ballerina.

Cosa fa, in breve:

- calcola il percorso sfruttando le corsie riservate dove la moto è ammessa;
- se un punto è fuori rete o su una particella isolata, aggancia partenza e arrivo al nodo collegato più vicino;
- evita il pavé, con quattro livelli di fastidio;
- esclude le tangenziali se hai un 50 cc;
- avvisa quando entri in Area B o Area C, in base alla classe Euro del mezzo;
- dice se le ZTL che attraversi ammettono le moto;
- salva i percorsi e li condivide con un link.

---

## Come funziona

1. Al primo avvio scarica il grafo (~9 MB, ~3 MB compressi sulla rete):
   è il grafo stradale di Milano, 308.547 nodi e 462.859 archi entro 13 km dal
   Duomo, costruito dall'estratto OSM della Lombardia.
2. Ogni arco porta con sé velocità, nome della via, se è **pavé**, se è
   **corsia riservata con moto ammessa** e se è **autostrada/tangenziale**.
3. Il percorso è un A\* sul grafo, con costi diversi per 50 cc e 125+.
4. Le zone Area B / Area C vengono caricate come poligoni e il percorso viene
   controllato punto per punto: se ci entra, compare un avviso.

Tutto il resto è MapLibre con la cartografia gratuita di OpenFreeMap.

---

## Dati e regole

| Cosa | Fonte | Note |
|---|---|---|
| Corsie riservate | DD 8556 del 02/10/2026, Allegato 2 | 198 tratti, 86 con moto ammessa (43%). Erede di DD 7633/2025 e DD 6004/2023 |
| Area B / Area C / ZTL | Geometrie del Comune di Milano (DS51) | 217 poligoni, di cui 1 Area B, 1 Area C e 23 ZTL |
| Classi Euro / Area B-C | Calendario del Comune di Milano (agg. 15/10/2026) | Stessi divieti in Area B e Area C |
| Pavé | OSM `surface=sett/paving_stones/...` | ~25% della rete dentro Area C |
| Rete stradale | Estratto OSM Lombardia | Aggiornato all'ultima estrazione disponibile |

**Mezzi.** Un solo interruttore: 50 cc oppure 125+. Con 50 cc le autostrade e le
tangenziali vengono escluse; con 125+ sono percorribili (art. 175 c.2-bis CdS,
come modificato dalla L. 177/2024).

**Pavé.** Quattro modalità:

- *Non conta* — il pavé non entra nel costo: vince il percorso più veloce.
- *Solo lunghi* — evita il pavé solo quando il tratto supera i 100 m consecutivi
  (penalità 3×); sotto quella soglia il costo cresce appena dell'1%.
- *Se conviene* — calcola anche un percorso completamente senza pavé e lo sceglie
  se allunga poco (al massimo il 15%, con almeno 90 secondi di tolleranza e non
  oltre 4 minuti). In ogni caso mostra i due percorsi e lascia scegliere; se il
  giro pulito allunga troppo, resta selezionato quello "solo lunghi". Entrambi
  restano disegnati sulla mappa (lo scelto pieno, l'altro tratteggiato) e il
  riepilogo si compatta per non nasconderli.
- *Evita sempre* — gli archi in pavé vengono esclusi dal calcolo: o il percorso
  è senza pavé, o l'app dice esplicitamente che non è possibile evitarlo e
  suggerisce di cambiare preferenza.

**Zone.** L'app non blocca mai: avvisa soltanto.

- **Area B / Area C** — attive lun–ven 7:30–19:30, festivi esclusi. Scegliendo la
  classe Euro nel riepilogo l'app dice se il mezzo è ammesso oggi o da quando
  sarà vietato. Calendario del Comune (agg. 15/10/2026): già vietati i 2 tempi
  Euro 0–1 e i diesel Euro 0–1; dal 1° ottobre 2027 2 tempi Euro 2–3, diesel
  Euro 2–3 e benzina 4 tempi Euro 0–2; dal 1° ottobre 2028 i benzina 4 tempi
  Euro 3; dal 1° ottobre 2030 i 2 tempi Euro 4 e i diesel Euro 4–5. Le moto
  non pagano il ticket di Area C, ma restano soggette a questi divieti.
- **ZTL** — l'app legge le deroghe pubblicate dal Comune: se compare "moto",
  "motocicli" o "ciclomotori" la ZTL è aperta alle moto, altrimenti avvisa che
  serve un permesso o essere residenti. Quando la nota riporta un orario o una
  condizione (es. "attiva 22–6", "solo eventi") lo mostra accanto all'avviso.

Permessi, residenza e targhe registrate non sono gestiti: l'avviso è un
promemoria, non una verifica.

**Navigazione dal vivo.** Dal riepilogo, *Naviga* avvia il GPS e segue il
percorso: la mappa insegue la posizione, il pannello dice la manovra successiva
con la distanza, il tempo rimanente e l'ora di arrivo. Se esci dal percorso per
qualche decina di metri, ricalcola da dove sei. La bussola in alto a destra
riporta sempre la mappa a nord su. Lo schermo resta acceso con il Wake Lock
dove il browser lo supporta.

**Ricerca.** Cerca tra le ~6.900 vie del grafo più una lista di luoghi noti
(stazioni, ospedali, parchi, stadi) scritta a mano in `src/pois.ts`. Se nel
testo scrivi anche un numero (es. *Via Roma 12*), l'app cerca l'indirizzo
esatto con via e civico e te lo fa selezionare.

**Indirizzo toccando la mappa.** Un tocco per la partenza o l'arrivo non mostra
le coordinate: l'app cerca l'indirizzo più vicino (via e civico), lo salva in
`localStorage` e lo riusa per i tocchi successivi. Se la rete non risponde,
ripiega sulla via più vicina del grafo.

**Percorsi salvati e link.** Il percorso corrente finisce nell'hash dell'URL
(`#a=…&b=…&v=…&p=…&e=…`, più `pa=fast|noPave` quando in "Se conviene" hai
scelto un percorso): il tasto *Condividi* manda quel link, e chi lo apre
vede lo stesso percorso già calcolato. I percorsi salvati stanno in
`localStorage`.

**Installazione sul telefono.** Aprendo il sito da mobile compare un banner
*Installa ScooterMI*: su Android usa il prompt del browser, su iPhone mostra i
passaggi (Condividi → Aggiungi alla schermata Home). L'app si apre a schermo
intero con l'icona dello scooter e, dopo il primo avvio, parte anche senza rete.

---

## Sviluppo

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # genera dist/
npm run preview    # serve dist/ in locale
```

La cartografia (MapLibre + tile OpenFreeMap) richiede rete al primo caricamento.
Il routing no: una volta scaricato il grafo funziona offline.

### Ricostruire il grafo

Serve l'estratto PBF della Lombardia e i due GeoJSON prodotti dall'analisi dati:

```bash
node --max-old-space-size=8192 tools/build-graph.mjs \
  lombardia.osm.pbf corsie_geo.geojson ztl.geojson public/data
```

Rigenera `public/data/graph.bin` (9 MB). Va rifatto quando il Comune pubblica il
nuovo elenco annuale delle corsie riservate.

### Verifiche

```bash
node tools/test-route.mjs                  # distanze e tempi su 5 tragitti
node tools/test-zones.mjs                  # classi Euro e ZTL
node tools/test-nav.mjs                    # istruzioni e avanzamento della navigazione
node tools/test-address.mjs                # etichette via/civico e via più vicina
node tools/show-route.mjs 45.4641 9.1919 45.4845 9.2045   # sequenza di vie
node tools/make-icons.mjs                  # rigenera le icone PNG
```

`test-route.mjs` controlla anche che la lunghezza dichiarata coincida con la
polilinea: è il test che avrebbe scoperto il bug delle lunghezze sfasate.

---

## Deploy

Il sito è statico: qualsiasi hosting va bene. La via prevista è GitHub +
Cloudflare Pages.

1. Crea un repo (anche privato) e pusha questo progetto.
2. Cloudflare → Workers & Pages → Create → Pages → Connect to Git.
3. Build command `npm run build`, output directory `dist`.
4. Il sito è su `https://<progetto>.pages.dev`. Da telefono: "Aggiungi a
   schermata Home".

Cloudflare comprime in base all'estensione del file: `application/octet-stream`
resta non compresso (9 MB pieni), mentre un `.json` viene compresso (~3 MB).
Per questo la build copia `graph.bin` in `graph.json` (`tools/prepare-graph.mjs`):
il contenuto è identico e binario, il client lo legge con `arrayBuffer()`.

Quando rigeneri `graph.bin`, incrementa `GRAPH_REV` in `src/main.ts`: cambia
l'URL (`?v=N`) e invalida la cache vecchia.

---

## Limiti noti

- Nessun turn-by-turn: si vede la rotta e la si segue. La posizione GPS si può
  mostrare con il controllo di geolocalizzazione sulla mappa.
- Nessuna informazione su traffico o cantieri.
- Le ZTL "da evento" sono segnalate, ma l'app non sa se l'evento è in corso;
  permessi, residenza e targhe registrate non sono verificati.
- Il grafo copre 13 km dal Duomo. Fuori, l'app aggancia il punto più vicino
  dentro il raggio.
- La cartografia (MapLibre + OpenFreeMap) richiede rete la prima volta; le tile
  già viste restano in cache, il routing funziona comunque offline.
- Le corsie riservate cambiano per ordinanza (es. corridoio 90/91 chiuso alle
  moto da febbraio a marzo 2026): l'elenco va rigenerato quando cambia.
