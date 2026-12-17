# Kairos

Piattaforma di charting e trading locale per Windows, nata per l'oro (XAUUSD) e costruita su dati gratuiti, con la modalità Kairos Futures per i feed delle prop e dei broker. Gira sul tuo PC: niente abbonamento, niente limiti di indicatori o di alert.

**Sito e download: https://orsootr.github.io/Kairos/** · Open source con [licenza MIT](LICENSE) · Prima di fare trading leggi le [note legali](https://orsootr.github.io/Kairos/note-legali.html).

**English:** Kairos is a local charting, order-flow and futures trading app for Windows, built on free data. The app, the launcher and the [website](https://orsootr.github.io/Kairos/en/) are available in English and Italian; the language follows Windows and can be changed from the launcher's `•••` menu or in the settings. Release notes in English: [CHANGELOG.en.md](CHANGELOG.en.md). Before trading, read the [legal notes](https://orsootr.github.io/Kairos/en/legal.html).

## Avvio e aggiornamenti

Tutto passa da **Kairos Launcher** (`launcher/KairosLauncher.exe`, da mettere sul Desktop):
- **Installa Kairos**: la prima volta scarica l'app da questo repo in `%LOCALAPPDATA%\Kairos`. Se manca Python, installa Python 3.12 solo per il tuo utente (senza permessi di amministratore), poi installa i pacchetti in una finestra che mostra l'avanzamento. Servono 2–4 minuti e la connessione a internet.
- **Avvia Kairos**: apre Kairos nella sua finestra, con icona e voce propria nella barra delle applicazioni (nessun browser). Se Kairos è già aperto, porta la finestra in primo piano. La finestra ricorda dimensione e posizione.
- **Aggiorna**: a ogni apertura il launcher confronta la versione installata con il file `VERSION` di questo repo. Quando c'è una versione nuova, il pulsante diventa arancione. L'aggiornamento spegne Kairos se è acceso, sostituisce i file e aggiorna i pacchetti Python. Restano intatti `data\` (tick registrati, layout, disegni, alert), `config.json` (token OANDA) e l'ambiente Python.
- Se cambia anche il launcher, si sostituisce da solo e si riapre.
- Il menu `•••` offre: controlla aggiornamenti, reinstalla i file, spegni Kairos, apri la cartella, apri il log, apri il repo e la **lingua** (automatica, italiano o inglese).

### Lingua

App, launcher e sito sono in italiano e in inglese. Di partenza la lingua è quella di Windows: italiano se Windows è in italiano, inglese in tutti gli altri casi. Si cambia dal menu `•••` del launcher (*Lingua*) o da *Impostazioni → Aspetto → Lingua*; la scelta va in `config.json` (`"lang"`: `"it"`, `"en"` o vuoto per seguire Windows) e la finestra di Kairos già aperta si ricarica nella nuova lingua quando ci torni sopra. Il sito segue la lingua del browser e ricorda la scelta fatta con il pulsante IT / EN in alto.

Chiudendo la finestra Kairos resta nell'area di notifica, vicino all'orologio: alert e registrazione dei tick continuano. Dal menu di quell'icona si riapre o si spegne. Puoi spegnerlo anche dal pulsante di accensione in alto a destra o con Ctrl+K → *Spegni Kairos*. Gli screenshot si salvano in `Immagini\Kairos`.

La finestra usa WebView2, il motore di pagine integrato in Windows 10 e 11, attraverso `pywebview`. Se su un PC manca, Kairos ripiega sulla finestra app di Edge.

Altri modi di avvio, dalla cartella `%LOCALAPPDATA%\Kairos`:
- `Kairos.bat`: apre Kairos con una console visibile, utile per vedere eventuali errori. Con `Kairos.bat --debug` nella finestra si aprono gli strumenti di sviluppo con F12.
- `Kairos Demo.bat`: aggiunge un feed simulato, per provare l'app a mercati chiusi.
- Se qualcosa non parte, il dettaglio è in `data\kairos.log` (dal launcher: `•••` → *Apri il log*).

Windows potrebbe mostrare l'avviso SmartScreen al primo avvio del launcher, perché l'eseguibile non ha una firma digitale: clicca *Ulteriori informazioni* → *Esegui comunque*.

### Pubblicare una nuova versione

1. Modifica il codice. Se tocchi il frontend, ricompila con `cd web && npm run build`: `web/dist` è nel repo, così sul PC non serve Node.
2. Alza il numero in `VERSION` (es. `0.3.0` → `0.3.1`).
3. Fai commit e push su `main`. Alla prossima apertura il launcher propone l'aggiornamento.

## Dati: tutti gratuiti, nessuna piattaforma da tenere aperta

| Cosa | Fonte | Account | Dettaglio |
| --- | --- | --- | --- |
| Forex, metalli, indici, materie prime, obbligazioni | **OANDA** (o Swissquote + Dukascopy) | Conto demo gratuito per indici e materie prime | Catalogo completo degli strumenti del conto |
| Crypto spot e perpetual | **Binance** | Nessuno | Tutte le coppie in USDT/USDC/FDUSD/BTC/ETH/EUR e i perpetual, con trade e book |
| Azioni ed ETF USA | **Alpaca** (IEX) | Conto paper gratuito | Quotazioni e trade in tempo reale, storico delle barre |
| XAUUSD spot in tempo reale | **OANDA** | Conto demo gratuito + token API | Ogni tick bid/ask in streaming e storico candele da 5 secondi a 1 settimana |
| XAUUSD spot in tempo reale, senza account | **Swissquote** (quotazioni pubbliche) | Nessuno | Bid/ask aggiornati circa una volta al secondo |
| Storico tick XAUUSD | **Dukascopy** | Nessuno | Gli ultimi 10 giorni si scaricano da soli all'avvio; dal pannello Feed e dati ne prendi quanti vuoi |
| Order flow dell'oro | **Binance** e **Bybit**, perpetual XAUUSDT | Nessuno | Trade con lato aggressore e book in tempo reale |

Kairos parte subito con Swissquote + Dukascopy. Per avere i tick veri e lo storico completo senza buchi collega OANDA, una volta sola:
1. Apri un conto demo gratuito su oanda.com (email e nome, nessun deposito).
2. Nel profilo OANDA: *Gestione accesso API* → *Genera token*.
3. In Kairos: pannello **Feed e dati** (icona database a destra) → incolla il token → **Collega OANDA**. Il grafico passa a OANDA senza riavviare.

**Order flow sull'oro senza pagare.** Lo spot non ha volume reale. Kairos prende i trade veri dei perpetual XAUUSDT di Binance e Bybit e li proietta sul grafico XAUUSD spostandoli della *basis* (differenza di prezzo tra spot e perpetual, aggiornata di continuo). Così sul grafico spot hai volume, delta, CVD, footprint, big trades e heatmap del book. La basis corrente è nel pannello Feed e dati.

Limiti da sapere:
- Senza OANDA, tra l'ultima ora pubblicata da Dukascopy e l'avvio di Kairos può mancare un'ora o due di grafico: Dukascopy pubblica i tick a ore concluse. Da quando Kairos è acceso registra tutto, e con OANDA il problema non c'è.
- I volumi dell'order flow sono quelli dei perpetual crypto, non del COMEX: indicano la pressione su quelle venue, che di solito segue da vicino l'oro.
- Nel weekend i perpetual continuano a scambiare mentre lo spot è chiuso: in quelle ore la proiezione si ferma.
- Footprint e big trades storici partono al massimo da 6 ore prima; da lì in avanti Kairos registra tutto in locale.

## Kairos Futures

Una modalità separata per i futures (pulsante **Futures** in alto o Ctrl+Maiusc+F), con interfaccia, watchlist e disposizione proprie. Si entra solo con un data feed collegato. All'apertura ci sono solo il grafico e il SuperDOM: la watchlist sta nel menu del contratto in alto a sinistra, ticket e posizioni si aprono dal menu Pannelli.

**Trading dal grafico**: i pulsanti B e S sul mirino (bordo destro) mostrano l'ordine e lo inviano con un clic; Ctrl+clic compra, Ctrl+Maiusc+clic vende al prezzo. Limit dalla parte favorevole, stop da quella opposta. Gli ordini sul grafico si trascinano per spostarli e si annullano con ✕.

| Piattaforma | Prop e broker tipici | Cosa serve |
| --- | --- | --- |
| **Rithmic** | Apex, MyFundedFutures, Bulenox, Take Profit Trader, Earn2Trade, Elite, Phidias, AMP, EdgeClear | Utente, password e sistema Rithmic (quelli di R\|Trader). Rithmic accetta solo app con un nome registrato: se rifiuta il nome «Kairos» serve quello assegnato da Rithmic |
| **Tradovate / NinjaTrader** | Conti Tradovate e NinjaTrader, prop su Tradovate | Utente, password, CID e Secret da *API Access* (abbonamento API) |
| **ProjectX** | Topstep (TopstepX) e le prop su ProjectX | Nome utente e API key (abbonamento API di ProjectX) |
| **Interactive Brokers** | Conto IB personale | TWS o IB Gateway aperti con le API abilitate |
| **Sierra Chart / DTC** | Denali, Teton, CQG o Rithmic dentro Sierra | Server DTC di Sierra attivo con codifica JSON |
| CQG | — | In arrivo: l'API richiede l'autorizzazione di CQG. Nel frattempo si usa tramite Sierra Chart |

- Le credenziali si scrivono solo nei campi di Kairos e restano cifrate su questo PC (Windows DPAPI) in `config.json`, che non viene mai inviato a nessuno.
- Ordini: mercato, limite, stop, stop limite, MIT, LIT, trailing, iceberg, OCO, DAY/GTC/IOC/FOK, template ATM con stop, più target, breakeven e trailing. Quello che la piattaforma non offre lo gestisce Kairos sui prezzi del feed.
- SuperDOM con click trading, ticket, posizioni/ordini/eseguiti/conti, linee trascinabili sul grafico, heatmap sul book L2, indicatori dedicati (sessioni CME, squilibrio del DOM, iceberg, delta per barra).
- **Kairos Sim**: conto simulato sui dati veri del feed, sempre disponibile.
- **Protezioni**: i conti reali e funded hanno gli ordini bloccati finché non attivi *Impostazioni → Trading → Ordini sui conti reali e funded*. Ci sono anche il massimo di contratti per ordine e il limite di perdita giornaliera. Il tipo di ogni conto si corregge dal pannello Conti.
- «Zero lag» vuol dire connessioni dirette sempre aperte, senza piattaforme in mezzo: il ritardo che resta è quello della rete fino ai server della piattaforma e dell'exchange. La latenza misurata è nella barra in alto.

**Broker della modalità mercati**: OANDA oppure Interactive Brokers (forex, oro e argento, azioni USA), da *Impostazioni → Feed e broker*. Il pulsante **Trading** apre il ticket a esecuzione istantanea.

## Cosa c'è in questa versione

**Grafico**
- Tipi: candele, candele vuote, barre OHLC, Heikin Ashi, linea, area, footprint bid × ask con imbalance diagonali e POC per barra.
- Timeframe da 1 secondo a 1 settimana, anche personalizzati (digita es. `7m`, `45s`, `2h`).
- Barre non temporali: tick, volume, range, renko e delta (digita es. `500t`, `1000v`, `8r`, `10rk`, `500dl` o scegli dal ▾). Si costruiscono dai trade delle ultime ore; più indietro range, renko e volume vengono ricostruiti dalle barre a 1 minuto.
- Zoom con la rotella, pan, scala del prezzo trascinabile, scala logaritmica, scala automatica, riquadri ridimensionabili.
- Crosshair con legenda OHLC, volume e delta, countdown alla chiusura della barra, linee bid/ask.
- Interfaccia da terminale istituzionale. Temi: Neutro (predefinito: candele bianche e grigie, indicatori e interfaccia a colori), Terminal (candele verdi e rosse) o Graphite. Il pulsante con la luna li alterna.
- Striscia quotazioni live: ultimo, bid/ask, spread in tick, variazione, massimo e minimo di sessione, volume e delta di sessione, basis.
- Dock laterale a due pannelli (watchlist sopra, DOM o time & sales sotto). Barra di stato con orari UTC e Roma, piazze aperte, ritardo e messaggi al secondo di ogni feed.
- Griglia di 1, 2 o 4 grafici, screenshot.

**Indicatori**
- Pannello rapido (pulsante Indicatori, Ctrl+I o «＋ Indicatori» nella legenda): interruttore per accendere e spegnere ogni indicatore, ✕ per toglierlo, «Rimossi di recente» per rimetterlo con gli stessi parametri, «Usati spesso» e ricerca per aggiungerne. Nella legenda: clic sul nome per nascondere o mostrare, doppio clic per le impostazioni.
- **Medie e trend:** SMA, EMA, WMA, HMA, VWMA, DEMA, TEMA, ribbon, incrocio con segnali, Supertrend, Parabolic SAR, Ichimoku con nuvola proiettata, Zig Zag.
- **Bande:** Bollinger, Keltner, Donchian, Envelope.
- **Livelli:** VWAP con bande σ, pivot classici/Fibonacci/Camarilla, PDH/PDL/PDC e PWH/PWL, sessioni Asia/Londra/New York, opening range.
- **Order flow:** volume profile del visibile, profilo di sessione con POC/VAH/VAL e naked POC, big trades, zone di assorbimento con punteggio e numero di test.
- **Riquadri:** volume colorato per delta, delta, CVD a candele, velocità del nastro, RSI, stocastico, StochRSI, MACD, CCI, ADX/DMI, ATR, %B/ampiezza Bollinger, Choppiness, OBV, MFI, Williams %R, ROC, Z-score sul VWAP, pendenza della regressione.

**Disegni:** trendline, raggio, linea orizzontale/verticale, raggio orizzontale, rettangolo, Fibonacci, posizione long/short con R:R, intervallo di prezzo e di date, VWAP ancorato, volume profile a intervallo fisso, testo. Magnete su OHLC, spostamento con le maniglie, salvataggio per simbolo.

**Pannelli:** watchlist, DOM a 5 colonne con cumulato e squilibrio del book (sul grafico spot usa il book del perpetual spostato della basis), time & sales con lato e trade grandi evidenziati, alert, stato dei feed con ritardo in ms, download dello storico Dukascopy.

**Alert:** illimitati. Quelli di prezzo e sulle trendline li calcola il server sui tick; quelli sugli indicatori (incroci col prezzo o con un valore, segnali ABS) vengono controllati a barra chiusa ogni 15 secondi. Arrivano come notifica di Windows (anche con Kairos ridotto nell'area di notifica), suono e Telegram opzionale. Alt + clic sul grafico crea un alert di prezzo; col tasto destro su una trendline selezionata, uno sulla linea.

### Heatmap della liquidità e pannelli liberi (0.10)

- **Analisi intermarket** (pulsante *Intermarket* o Ctrl+Maiusc+I): confronta l'asset con i mercati collegati consigliati (o scelti da te) con correlazioni, beta, anticipo/ritardo, Granger, cointegrazione, z-score dello spread e divergenza; ne ricava un sentiment da −100 a +100 spiegato segnale per segnale. È statistica sul passato, non un consiglio di investimento.
- **Dollar Index continuo** (`ctx:DXY`): ricostruito ogni minuto dai 6 cambi con la formula ICE, senza buchi né gap di apertura.
- **Heatmap stile Bookmap** (pulsante *Heatmap*): book completo ricostruito da snapshot + aggiornamenti differenziali di Binance (fino a 1000 livelli) e Bybit (200), sommabili. Campioni ogni 0,5 s, conservati a 0,5 s per alcune ore e a 5 s / 30 s su disco per 3 giorni (`heatmap.keep_days`). Le sorgenti in `heatmap.record` (di default l'oro su Binance e Bybit) vengono registrate sempre.
- Di predefinito solo i livelli importanti (ordini molto più grandi della liquidità tipica, rimasti in piedi almeno un paio di secondi); la heatmap completa si riaccende dalle impostazioni.
- Bolle dei volumi aggressivi (piatte o 3D), best bid/ask, DOM e profilo dei volumi, sottopannelli di volume/CVD, imbalance del book e liquidità ritirata, iceberg, liquidazioni, muri comparsi e ritirati, elenco eventi, vista 3D ruotabile.
- **Pannelli liberi:** trascina l'intestazione di qualsiasi pannello: il fantasma mostra se finirà a sinistra, a destra, sotto i grafici, sopra/sotto un altro pannello o in una finestra flottante. Fuori dalla finestra diventa una finestra separata; da lì *⇱ Rimetti in Kairos* si trascina sopra la finestra principale.

### Asset, finestre multiple e guide agli indicatori (0.9)

- **Catalogo di tutti gli asset gratuiti.** Lettera qualsiasi o clic sul simbolo in alto: forex (tutte le coppie), metalli, indici, materie prime e obbligazioni CFD (OANDA; senza conto le coppie principali e i metalli con Swissquote e Dukascopy), crypto spot e perpetual di Binance, azioni ed ETF USA di Alpaca (feed IEX gratuito, massimo 30 simboli in streaming insieme). Filtri per categoria, icone, preferiti e recenti.
- **Multi-monitor.** Il pulsante ⧉ stacca qualsiasi pannello, finestra di analisi o grafico in una finestra nativa da spostare sul secondo o terzo schermo. Le finestre staccate seguono il simbolo attivo della principale (o uno fisso) e condividono watchlist e alert. Tutte le voci anche nel menu Pannelli → Nuova finestra.
- **Guida a ogni indicatore.** Il pulsante ⓘ apre una scheda con l'indicatore su un grafico reale, i segnali evidenziati e numerati, l'elenco degli ultimi segnali (clic per andare alla barra) e la spiegazione tecnica: funzionamento, uso operativo, limiti, parametri.

### Pannelli, tabelle e indicatori personalizzabili (0.8)

- **Pannelli dedicati** (menu *Pannelli* in alto, Ctrl+K, oppure ▦ nella legenda dell'indicatore). Ogni pannello si stacca in una finestra separata con *⧉ Stacca*.
  - *Volatilità e opzioni*: livelli chiave in XAUUSD con distanza dal prezzo, catena delle opzioni per scadenza, esposizioni greche per strike (gamma, delta, vanna, charm), open interest e volumi per strike, flussi insoliti (volume alto rispetto all'open interest), scadenze e skew, smile, viste 3D, storico dei livelli.
  - *COT*: posizioni di tutte le categorie, indice COT a 52 settimane e 3 anni, storico di 104 settimane, estremi del managed money con il movimento dell'oro nelle 4 e 12 settimane dopo, concentrazione dei grandi operatori.
  - *Derivati*: Binance e Bybit a confronto (prezzo, mark, index, basis, funding, open interest, volumi), regime prezzo/open interest su più finestre, funding storico e cumulato, long/short con fascia degli estremi, flusso taker e delta cumulato.
  - *Liquidazioni*: totali per lato, nel tempo, profilo per prezzo, elenco completo e mappa stimata con i livelli più pesanti sopra e sotto il prezzo.
- **Tabelle sul grafico**: ▤ nella legenda accende la tabella dell'indicatore; posizione e dimensione si scelgono nelle impostazioni. Quando lo spazio è poco la tabella si rimpicciolisce da sola.
- **Impostazioni a schede** (doppio clic sul nome o ⚙): *Parametri* raggruppati, *Stile* con colore, spessore, tratto e tipo di ogni linea, opacità, riempimenti, livelli e fasce, *Tabella*, *Visibilità* per gruppi di timeframe. *Salva come predefinito* usa quelle impostazioni ogni volta che aggiungi l'indicatore.

Lo storico delle opzioni non è disponibile gratis: Kairos lo costruisce da solo salvando i livelli circa ogni 10 minuti mentre è acceso (file `data/options_hist.jsonl`).

### Volatilità e opzioni (0.7)

Pulsante **Opzioni** in alto, oppure Ctrl+K → *Volatilità e opzioni*. I dati sono le opzioni sull'ETF GLD e il GVZ (volatilità implicita dell'oro a 30 giorni) da FRED. Fonti delle opzioni, tutte gratuite: **Alpaca** con un conto paper (catena completa con IV e greche; incolla Key ID e Secret nel pannello Opzioni o in Fonti dati, restano solo su questo PC) e **OCC** senza conto (solo open interest ufficiale, IV dal GVZ). CBOE dal 2026 blocca l'accesso automatico. I prezzi GLD vengono convertiti in XAUUSD con il rapporto oro/GLD misurato allo stesso istante.
- **Superficie di volatilità implicita 3D**: IV per strike e scadenza. Si ruota trascinando, si ingrandisce con la rotella, il valore compare sotto il mouse.
- **Gamma exposure 3D**: la gamma dei market maker per strike e scadenza. In ciano la gamma positiva (frena il prezzo), in magenta quella negativa (lo amplifica).
- **Profilo volumi 3D**: volumi per prezzo e per giorno del grafico attivo.
- **Smile e struttura**: smile per scadenza, term structure dell'IV ATM, risk reversal e butterfly a 25 delta.
- **GEX e livelli**: GEX per strike, curva della GEX totale con il livello di gamma zero, tabella per scadenza con IV, skew, movimento atteso, max pain e put/call.
- Indicatori sul grafico: *Livelli opzioni* (gamma zero, call wall, put wall, strike con più gamma, max pain), *Movimento atteso* (bande 1σ e 2σ giornaliere o settimanali), *GVZ e IV rank*, *Premio di volatilità* (implicita contro realizzata).

### Novità della 0.5

**Contesto dell'oro**
- Calendario economico (feed gratuito di ForexFactory): pannello con filtri, linee verticali sul grafico e conto alla rovescia al prossimo evento USD nella striscia quotazioni.
- Mercati di contesto apribili come grafici: argento, sei cambi, DXY ricostruito con la formula ICE, S&P 500 (con OANDA), rendimento del Treasury a 10 anni nominale e reale (FRED).
- Pannello Correlazioni con l'oro e indicatori "Correlazione mobile" e "Mercato di contesto" sotto il grafico.
- Derivati dei perpetual XAUUSDT: open interest, funding, rapporto long/short, acquisti/vendite dei taker.
- COT della CFTC sull'oro COMEX: posizione netta dei managed money e dei produttori.
- Liquidazioni reali dei perpetual sul grafico, con profilo per prezzo, e mappa stimata dei livelli di liquidazione (dall'open interest, leve 10×–100×).

**Order flow**
- Market profile TPO per sessione (Asia, Londra, New York o giornaliero) con POC, value area, initial balance e single print.
- Volume profile composito multi-giorno con nodi HVN e LVN.
- ABS Zones: assorbimento calcolato sempre sul minuto e mostrato su ogni timeframe, con tre metodi (divergenze prezzo/CVD, volume assorbito, esaurimento del delta), punteggio, test e segnali di rifiuto. Le zone passate restano visibili.
- Imbalance impilate dal footprint, muri di liquidità del book, heatmap del book in scala logaritmica.

**Analisi**
- Editor di script (icona `</>`): indicatori tuoi in JavaScript, salvati e disponibili come gli altri, e strategie con backtest rapido (spread e commissioni, operazioni disegnate sul grafico, curva dell'equity).
- Replay di mercato: si sceglie un punto, poi si riproduce barra per barra (la barra corrente cresce minuto per minuto) a velocità da 1× a 60×.
- Statistiche di sessione: range medio di Asia, Londra e New York, per ora e per giorno della settimana.
- Crosshair sincronizzato tra i grafici, opzione "stesso simbolo su tutti", disegni condivisi tra grafici dello stesso simbolo.
- Template di layout e di indicatori.

**Trading e journal**
- Pannello Trading OANDA: ticket a mercato, limit e stop con stop loss e take profit; posizioni e ordini anche sul grafico, con linee trascinabili per spostare stop, target e ordini. Tasto destro sul grafico per ordini al prezzo cliccato. Solo conto demo, salvo attivazione esplicita del reale.
- Journal: ogni trade OANDA chiuso entra da solo con screenshot del grafico; note, tag, setup, voto; statistiche per sessione e giorno, curva dell'equity, export CSV. Si possono aggiungere trade manuali.

**App**
- Icona nell'area di notifica: chiudendo la finestra Kairos resta attivo; dal menu dell'icona si riapre o si spegne.
- Grafici staccati in finestre separate da spostare su un altro monitor.
- Export in CSV delle barre del grafico e dei tick (fino a 7 giorni).
- Il launcher mostra le novità di ogni versione.

## Scorciatoie

| Tasto | Azione |
| --- | --- |
| Ctrl+K | Cerca qualsiasi comando |
| Lettere | Cerca simbolo in tutti gli asset (Invio apre, Ctrl+Invio in watchlist, Maiusc+Invio in nuova finestra, Tab cambia categoria) |
| Numeri + Invio | Timeframe (15 = 15m, 1h, 4h, 1d) |
| / | Indicatori |
| Alt+T / H / V / R / F | Trendline, orizzontale, verticale, rettangolo, Fibonacci |
| Alt + clic | Alert al prezzo |
| Shift + trascina | Righello rapido |
| Canc · Esc · Ctrl+Z | Elimina disegno · annulla strumento · annulla ultimo disegno |
| Fine | Torna all'ultima barra |
| Ctrl+Shift+S | Screenshot |
| Ctrl+, | Impostazioni |
| Ctrl+Shift+F | Kairos ↔ Kairos Futures |
| Ctrl + clic · Ctrl+Maiusc + clic | Kairos Futures: compra · vendi al prezzo (limit o stop secondo il lato) |
| Shift+B / S / F / X | Compra, vendi, chiudi, annulla ordini (se le scorciatoie di trading sono attive) |

## Configurazione

Al primo avvio si crea `config.json`. Le voci utili:
- `sources.spot.symbols`: strumenti spot, es. `["XAUUSD", "XAGUSD", "EURUSD"]`.
- `sources.spot.oanda`: token e tipo di conto (`practice` o `live`). Si compila da solo quando colleghi OANDA dall'app.
- `sources.spot.dukascopy_days`: quanti giorni di storico Dukascopy scaricare in automatico (default 10).
- `flow_mapping`: quali perpetual proiettare su quale grafico spot.
- `telegram.bot_token` e `telegram.chat_id`: per ricevere gli alert sul telefono.
- `trading.allow_live`: lascialo `false` per operare solo su conti demo e paper (OANDA, Interactive Brokers). Si cambia anche da *Impostazioni → Trading*.
- `trading.broker`: `oanda` o `ibkr`, il broker della modalità mercati.
- `futures`: connessioni salvate (credenziali cifrate), `allow_live`, `max_qty`, `daily_loss_limit`, conto simulato e template ATM. Si gestisce dall'app.
- `lang`: lingua dell'interfaccia, `it` o `en`; vuoto per usare quella di Windows.
- `app.close_to_tray`: con `true` (predefinito) chiudere la finestra lascia Kairos nell'area di notifica; con `false` la chiusura lo spegne.
- `heatmap.record`: sorgenti della heatmap registrate sempre (`bf:` Binance Futures, `bs:` Binance Spot, `by:` Bybit), `heatmap.keep_days` i giorni di storia su disco.
- `heatmap.auto_record` (di predefinito attivo): registra sempre anche i contratti futures di watchlist e grafici, i simboli crypto seguiti e le ultime `heatmap.auto_record_max` (16) sorgenti aperte nella heatmap, così il pannello è già pieno quando lo apri. Il book storico non si può scaricare gratis: la storia parte da quando Kairos inizia a registrare.
- `sources.ctx`: mercati di contesto. `history_days` indica quanti giorni di storico a 1 minuto scaricare da Dukascopy, `poll_s` ogni quanti secondi aggiornare senza OANDA.

I tick ricevuti vengono salvati in `data/ticks` (pochi MB al giorno). Layout, disegni e alert stanno in `data/state.json` e `data/alerts.json`.

## Prossimi passi della roadmap

- Convertitore da Pine Script per portare in Kairos gli indicatori di TradingView.
- Backtest tick per tick con walk-forward e Monte Carlo.
- Rendering su GPU per gli storici molto lunghi.

## Sviluppo

- `launcher/`: sorgente C del launcher, icona ed eseguibile già compilato. Per ricompilarlo: `python -m ziglang build-exe kairos_launcher.c launcher.rc -lc -lws2_32 -lshell32 -luser32 -lgdi32 -lurlmon -lwininet -lole32 -luuid -ldwmapi -target x86_64-windows-gnu -O ReleaseSmall --subsystem windows -femit-bin=KairosLauncher.exe`.
- `server/app.py`: l'app desktop (server e finestra nativa nello stesso processo); `server/tray.py` l'icona nell'area di notifica.
- `server/insights.py`, `server/trading.py`, `server/journal.py`, `server/feeds/context.py`: calendario, COT, derivati e liquidazioni; trading OANDA; journal; mercati di contesto.
- `CHANGELOG.md` e `CHANGELOG.en.md`: le novità che il launcher mostra a ogni aggiornamento, in italiano e in inglese.
- `tools/i18n/`: traduzioni. Il testo sorgente è l'italiano scritto nel codice; `node tools/i18n/extract.js` raccoglie i testi del frontend e del server, `python3 tools/i18n/sync.py` aggiunge quelli nuovi in `tools/i18n/chunks/addNN.txt` (con id stabili), le traduzioni stanno in `tools/i18n/tr/en/` (righe `id<TAB>testo`, `=` se uguale) e `python3 tools/i18n/build.py` crea `web/public/i18n/en.json` controllando i segnaposto `{0}`, `{1}`. Nella pagina `web/src/i18n.ts` traduce testi, attributi, canvas e finestre di dialogo; `server/i18n.py` fa lo stesso per notifiche di Windows, icona nell'area di notifica e Telegram. Per provare una lingua senza cambiarla: aggiungi `?lang=en` all'indirizzo.
- `server/`: backend Python (FastAPI). Ci sono i feed (spot OANDA/Swissquote/Dukascopy e perpetual), l'archivio tick, la mappatura della basis e gli alert.
- `docs/`: il sito pubblicato con GitHub Pages (HTML e CSS statici, senza build).
- `web/`: interfaccia TypeScript con il motore grafico su canvas.
  - Per svilupparla: `cd web`, poi `npm install` e `npm run dev`, con il server avviato.
  - `npm run build` aggiorna `web/dist`, la cartella servita dall'app.
