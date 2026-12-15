# Kairos

Piattaforma di charting locale per Windows, pensata per l'oro (XAUUSD) e costruita solo su dati gratuiti. Gira sul tuo PC: niente abbonamento, niente limiti di indicatori o di alert.

## Avvio e aggiornamenti

Tutto passa da **Kairos Launcher** (`launcher/KairosLauncher.exe`, da mettere sul Desktop):
- **Installa Kairos**: la prima volta scarica l'app da questo repo in `%LOCALAPPDATA%\Kairos`. Se manca Python, installa Python 3.12 solo per il tuo utente (senza permessi di amministratore), poi installa i pacchetti in una finestra che mostra l'avanzamento. Servono 2–4 minuti e la connessione a internet.
- **Avvia Kairos**: apre Kairos nella sua finestra, con icona e voce propria nella barra delle applicazioni (nessun browser). Se Kairos è già aperto, porta la finestra in primo piano. La finestra ricorda dimensione e posizione.
- **Aggiorna**: a ogni apertura il launcher confronta la versione installata con il file `VERSION` di questo repo. Quando c'è una versione nuova, il pulsante diventa arancione. L'aggiornamento spegne Kairos se è acceso, sostituisce i file e aggiorna i pacchetti Python. Restano intatti `data\` (tick registrati, layout, disegni, alert), `config.json` (token OANDA) e l'ambiente Python.
- Se cambia anche il launcher, si sostituisce da solo e si riapre.
- Il menu `•••` offre: controlla aggiornamenti, reinstalla i file, spegni Kairos, apri la cartella, apri il log, apri il repo.

Chiudere la finestra chiude Kairos: alert e registrazione dei tick funzionano mentre Kairos è aperto. Puoi spegnerlo anche dal pulsante di accensione in alto a destra o con Ctrl+K → *Spegni Kairos*. Gli screenshot si salvano in `Immagini\Kairos`.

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

## Cosa c'è in questa versione

**Grafico**
- Tipi: candele, candele vuote, barre OHLC, Heikin Ashi, linea, area, footprint bid × ask con imbalance diagonali e POC per barra.
- Timeframe da 1 secondo a 1 settimana, anche personalizzati (digita es. `7m`, `45s`, `2h`).
- Zoom con la rotella, pan, scala del prezzo trascinabile, scala logaritmica, scala automatica, riquadri ridimensionabili.
- Crosshair con legenda OHLC, volume e delta, countdown alla chiusura della barra, linee bid/ask.
- Interfaccia da terminale istituzionale: tema Terminal nero puro (predefinito) o Graphite.
- Striscia quotazioni live: ultimo, bid/ask, spread in tick, variazione, massimo e minimo di sessione, volume e delta di sessione, basis.
- Dock laterale a due pannelli (watchlist sopra, DOM o time & sales sotto). Barra di stato con orari UTC e Roma, piazze aperte, ritardo e messaggi al secondo di ogni feed.
- Griglia di 1, 2 o 4 grafici, screenshot.

**Indicatori (46)**
- **Medie e trend:** SMA, EMA, WMA, HMA, VWMA, DEMA, TEMA, ribbon, incrocio con segnali, Supertrend, Parabolic SAR, Ichimoku con nuvola proiettata, Zig Zag.
- **Bande:** Bollinger, Keltner, Donchian, Envelope.
- **Livelli:** VWAP con bande σ, pivot classici/Fibonacci/Camarilla, PDH/PDL/PDC e PWH/PWL, sessioni Asia/Londra/New York, opening range.
- **Order flow:** volume profile del visibile, profilo di sessione con POC/VAH/VAL e naked POC, big trades, zone di assorbimento con punteggio e numero di test, heatmap della liquidità del book.
- **Riquadri:** volume colorato per delta, delta, CVD a candele, velocità del nastro, RSI, stocastico, StochRSI, MACD, CCI, ADX/DMI, ATR, %B/ampiezza Bollinger, Choppiness, OBV, MFI, Williams %R, ROC, Z-score sul VWAP, pendenza della regressione.

**Disegni:** trendline, raggio, linea orizzontale/verticale, raggio orizzontale, rettangolo, Fibonacci, posizione long/short con R:R, intervallo di prezzo e di date, VWAP ancorato, volume profile a intervallo fisso, testo. Magnete su OHLC, spostamento con le maniglie, salvataggio per simbolo.

**Pannelli:** watchlist, DOM a 5 colonne con cumulato e squilibrio del book (sul grafico spot usa il book del perpetual spostato della basis), time & sales con lato e trade grandi evidenziati, alert, stato dei feed con ritardo in ms, download dello storico Dukascopy.

**Alert:** illimitati, calcolati dal server sui tick (scattano anche a finestra chiusa), notifica di Windows, suono, Telegram opzionale. Alt + clic sul grafico ne crea uno.

## Scorciatoie

| Tasto | Azione |
| --- | --- |
| Ctrl+K | Cerca qualsiasi comando |
| Lettere | Cerca simbolo |
| Numeri + Invio | Timeframe (15 = 15m, 1h, 4h, 1d) |
| / | Indicatori |
| Alt+T / H / V / R / F | Trendline, orizzontale, verticale, rettangolo, Fibonacci |
| Alt + clic | Alert al prezzo |
| Shift + trascina | Righello rapido |
| Canc · Esc · Ctrl+Z | Elimina disegno · annulla strumento · annulla ultimo disegno |
| Fine | Torna all'ultima barra |
| Ctrl+Shift+S | Screenshot |

## Configurazione

Al primo avvio si crea `config.json`. Le voci utili:
- `sources.spot.symbols`: strumenti spot, es. `["XAUUSD", "XAGUSD", "EURUSD"]`.
- `sources.spot.oanda`: token e tipo di conto (`practice` o `live`). Si compila da solo quando colleghi OANDA dall'app.
- `sources.spot.dukascopy_days`: quanti giorni di storico Dukascopy scaricare in automatico (default 10).
- `flow_mapping`: quali perpetual proiettare su quale grafico spot.
- `telegram.bot_token` e `telegram.chat_id`: per ricevere gli alert sul telefono.

I tick ricevuti vengono salvati in `data/ticks` (pochi MB al giorno). Layout, disegni e alert stanno in `data/state.json` e `data/alerts.json`.

## Prossimi passi della roadmap

Questa versione copre il motore grafico, i dati gratuiti, gli indicatori e l'order flow di base. Nelle prossime versioni arrivano:
- Kairos Script con editor, debugger e convertitore Pine per portare i tuoi indicatori TradingView.
- Backtest su tick, walk-forward e Monte Carlo.
- Journal dei trade.
- Trading dal grafico tramite il conto OANDA.
- Replay.
- Renko, range bar e grafici a tick.
- Pacchetto installabile nativo (Tauri) con rendering su GPU.

## Sviluppo

- `launcher/`: sorgente C del launcher, icona ed eseguibile già compilato. Per ricompilarlo: `python -m ziglang build-exe kairos_launcher.c launcher.rc -lc -lws2_32 -lshell32 -luser32 -lgdi32 -lurlmon -lwininet -lole32 -luuid -ldwmapi -target x86_64-windows-gnu -O ReleaseSmall --subsystem windows -femit-bin=KairosLauncher.exe`.
- `server/app.py`: l'app desktop (server e finestra nativa nello stesso processo).
- `server/`: backend Python (FastAPI). Ci sono i feed (spot OANDA/Swissquote/Dukascopy e perpetual), l'archivio tick, la mappatura della basis e gli alert.
- `web/`: interfaccia TypeScript con il motore grafico su canvas.
  - Per svilupparla: `cd web`, poi `npm install` e `npm run dev`, con il server avviato.
  - `npm run build` aggiorna `web/dist`, la cartella servita dall'app.
