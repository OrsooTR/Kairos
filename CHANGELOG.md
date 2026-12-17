# Novità di Kairos

## 0.14.0
- **Kairos in inglese**: app, launcher e sito sono in italiano e in inglese. Di partenza vale la lingua di Windows (italiano se Windows è in italiano, inglese negli altri casi); si cambia dal menu ••• del launcher, voce Lingua, o da Impostazioni → Aspetto → Lingua. La finestra di Kairos già aperta passa alla nuova lingua quando ci torni sopra
- Tradotti tutti i testi dell'interfaccia, i messaggi del server e delle connessioni futures, le guide dei 69 indicatori, i testi disegnati sui grafici (date comprese), le notifiche di Windows degli alert, il menu dell'icona vicino all'orologio e i messaggi Telegram. Numeri e date seguono il formato della lingua scelta
- Sito in inglese su /en/, con il pulsante IT / EN in alto a destra: alla prima visita segue la lingua del browser, poi ricorda la scelta. Screenshot dell'app in inglese e note legali tradotte (in caso di differenze vale la versione italiana)
- Launcher 1.4.0: menu Lingua, testi in italiano e in inglese, novità di versione nella lingua scelta
- Il giornaliero nei selettori di timeframe (intermarket, heatmap, statistiche) si chiama 1D come nella barra in alto

## 0.13.4
- Dollar Index: se lo storico orario di Dukascopy non arriva, si usano i 30 giorni a 1 minuto (prima restavano solo 5 giorni, e l'analisi intermarket a 1h trovava poche barre)
- Analisi intermarket: nei grafici le linee passano sopra le ore in cui un mercato è chiuso (weekend del forex) invece di spezzarsi; «in linea» solo per divergenze sotto 0,25σ, coerente con la freccia del segnale
- Sito: nuova schermata Intermarket, schermata Mercati aggiornata, funzioni nuove (barre non temporali, trading dal grafico, heatmap solo livelli e registrata in background, Dollar Index continuo, watchlist per categorie)

## 0.13.3
- Materie prime: l'oro della watchlist è XAUUSDT di Binance (book reale, trade con lato aggressore) al posto dello spot. Nelle liste già create lo spot viene sostituito nella stessa posizione e il doppione eventuale sparisce
- I perpetual sui metalli (XAUUSDT, XAGUSDT di Binance e Bybit) stanno nel gruppo Materie prime, non tra le Crypto
- Analisi intermarket: per l'oro usa per primo XAUUSDT di Binance
- Corretto: la watchlist predefinita non viene più riproposta dopo che è stata creata

## 0.13.2
- Corretto: dopo un aggiornamento la finestra di Kairos poteva continuare a mostrare l'interfaccia della versione precedente, perché la sua cache teneva la pagina vecchia (per questo il pulsante Intermarket e la nuova watchlist non comparivano). Ora la pagina si ricontrolla sempre, la finestra si apre con un indirizzo diverso a ogni versione e, se la pagina non coincide con la versione del server, si ricarica da sola
- Se all'avvio trova un Kairos di un'altra versione ancora acceso (per esempio nell'area di notifica), lo spegne e riparte con quella aggiornata

## 0.13.1
- Il pulsante Intermarket nella barra in alto si vede sempre, con la scritta: nella 0.13.0 una vecchia regola grafica con lo stesso nome lo riduceva a un'icona di 22 pixel quasi invisibile. Sotto i 1650 pixel di larghezza Opzioni, Pannelli e Trading passano a sola icona per fargli posto; a 1366 pixel la barra ora ci sta tutta

## 0.13.0
- **Analisi intermarket** (pulsante Intermarket in alto, Ctrl+Maiusc+I): l'asset di base confrontato con i mercati che hanno senso per lui, scelti in automatico (per l'oro: Dollar Index, argento, rendimento reale USA, USDJPY, minatori, S&P 500, platino; per l'EURUSD: DXY, sterlina, franco, DAX; per BTC: ETH, SOL, Nasdaq, dollaro, oro; per le azioni: Nasdaq, S&P 500 e le grandi USA…), più qualsiasi altro mercato aggiunto a mano. Modelli calcolati da soli su 15m, 1h, 4h o 1g e 250–1000 barre: correlazione di Pearson e Spearman, correlazione recente e mobile, beta e R², anticipo/ritardo dalla correlazione incrociata, causalità di Granger, cointegrazione di Engle-Granger con tempo di dimezzamento, z-score dello spread e divergenza recente. Ne esce un sentiment da −100 a +100 con la solidità delle prove e la spiegazione di ogni segnale, il grafico dell'andamento relativo, la correlazione mobile e lo spread. In Kairos Futures usa prima i contratti della watchlist
- **Dollar Index continuo, senza gap**: ricostruito con la formula ICE dai 6 cambi tenendo ogni minuto (i cambi fermi restano sull'ultima chiusura, prima si perdevano i minuti in cui la corona svedese non scambiava) e con ogni candela che apre sulla chiusura della precedente, anche dopo il weekend. Storico a 1 minuto fino a 30 giorni e orario fino a 3 anni da Dukascopy
- **Watchlist per categorie**: Forex, Materie prime, Indici e macro, Crypto, Azioni ed ETF (in Kairos Futures: indici, metalli, energia, tassi, valute, agricoli, crypto), gruppi richiudibili con il conteggio
- Watchlist predefinita essenziale: Dollar Index, EURUSD, GBPUSD, USDJPY, AUDUSD, USDCHF, oro, argento, petrolio WTI, gas naturale, rame, S&P 500, Nasdaq 100, BTC, ETH, SOL e, con Alpaca collegato, AAPL, NVDA, MSFT, TSLA (solo quelli disponibili con le fonti collegate). Sostituisce una volta la lista attuale
- Volume profile a intervallo fisso (strumenti di disegno): righe molto più fitte (circa una ogni 2-3 pixel, multiple del tick), colori neutri in grigio con l'area di valore più chiara, POC, VAH e VAL con il prezzo

## 0.12.2
- Heatmap già piena all'apertura: Kairos registra in background, finché è acceso (anche ridotto nell'area di notifica), il book di tutti i contratti futures della watchlist e dei grafici quando un feed è collegato, i perpetual e spot crypto seguiti nella modalità mercati, l'oro e ogni sorgente aperta almeno una volta nella heatmap (le ultime 16). Aprendo il pannello trovi la storia già registrata, conservata su disco per 3 giorni anche dopo un riavvio
- All'apertura la heatmap mostra gli ultimi 15 minuti invece degli ultimi minuti
- Nuove opzioni `heatmap.auto_record` (spegne la registrazione automatica) e `heatmap.auto_record_max` (quante sorgenti aperte ricordare)

## 0.12.1
- Heatmap: di predefinito mostra **solo i livelli importanti**. In ogni istante restano gli ordini che superano di N volte la liquidità tipica del book (mediana, 3× di predefinito) e che restano in piedi almeno un paio di secondi; il resto del book e gli ordini lampo non si disegnano. Il nuovo «Soglia dei livelli» nelle impostazioni regola quanto devono essere grandi, «Solo i livelli importanti» spento torna alla heatmap completa

## 0.12.0
- **Barre non temporali** su tutti i grafici: tick (N trade), volume (N contratti), range (N tick tra minimo e massimo), renko (mattoni di N tick, inversione dopo 2) e delta (si chiude quando acquisti meno vendite aggressive arrivano a ±N). Si costruiscono dai trade delle ultime ore (fino a 24, `kairos.aggHours`); prima di quella finestra range, renko e volume sono ricostruiti dalle barre a 1 minuto. Sui simboli senza trade usano i cambi di prezzo. Il countdown sull'asse mostra i tick mancanti in su e in giù (range), i trade o il volume che mancano
- Nuovo selettore del tipo di barra (▾ accanto ai timeframe): tempo in secondi, minuti, ore e giorni, tutti i tipi non temporali con valori proposti e un campo per il valore libero. Clic destro su un valore per fissarlo nella barra in alto; preferiti separati tra Kairos e Kairos Futures. Si digitano anche `500t`, `1000v`, `8r`, `10rk`, `500dl`
- **Trading dal grafico** in Kairos Futures: due pulsanti B e S seguono il mirino sul bordo destro e mostrano l'ordine prima del clic (es. BUY LMT 2 @ 6039,75); Ctrl+clic compra e Ctrl+Maiusc+clic vende al prezzo. Limit dalla parte favorevole, stop dalla parte opposta; gli ordini restano trascinabili sul grafico. Si spegne da Impostazioni → Trading
- **Kairos Futures più pulito**: all'apertura solo grafico e SuperDOM. La watchlist è nel menu del contratto in alto a sinistra (ultimo, variazione, ricerca dei contratti, aggiunta e rimozione); basta digitare lettere per cercare. Ticket, posizioni e gli altri pannelli si aprono dal menu Pannelli o dalla palette
- SuperDOM ridisegnato: righe senza alternanza con un riferimento ogni 10 tick, colonna prezzi distinta, ultimo eseguito marcato a lato, quantità con − e +, spiegazione dei clic nel suggerimento invece che a schermo
- **Heatmap ridisegnata**: fondo nero, nuova scala blu → bianco, griglia e assi più leggeri, bolle piatte con l'anello degli acquisti (le sfere 3D restano tra le impostazioni), barra degli strumenti e riga di stato compatte, book e profilo più sobri. Di predefinito restano liquidità, best bid/ask, bolle grandi, iceberg e il sottopannello volume e CVD; liquidazioni, muri e gli altri sottopannelli si accendono dalle impostazioni, con un pulsante per tornare ai predefiniti. Le impostazioni salvate con lo stile vecchio ripartono dai nuovi predefiniti
- La finestra separata della heatmap segue anche i contratti futures

## 0.11.0
- **Kairos Futures**: una modalità a parte (pulsante «Futures» in alto o Ctrl+Maiusc+F) con interfaccia, colori, watchlist e disposizione propri; si entra solo con un data feed collegato
- Feed e prop supportati: Rithmic (Apex, MyFundedFutures, Bulenox, Take Profit Trader, Earn2Trade e le altre prop su Rithmic), Tradovate / NinjaTrader, ProjectX (Topstep e le prop su ProjectX), Interactive Brokers (TWS o IB Gateway), Sierra Chart e qualsiasi server DTC. CQG in arrivo (richiede l'autorizzazione di CQG; intanto funziona tramite Sierra Chart)
- Credenziali solo nei campi di Kairos, salvate cifrate su questo PC con Windows (DPAPI); ricollegamento automatico all'avvio
- Ordini diretti alla piattaforma su connessioni sempre aperte: mercato, limite, stop, stop limite, MIT, LIT, trailing stop, iceberg, OCO, validità DAY/GTC/IOC/FOK
- Template ATM: stop, fino a 6 target con quote, breakeven automatico e trailing dello stop; lo stop si riduce quando un target viene eseguito; niente bracket sugli ordini che chiudono una posizione
- Gli ordini che la piattaforma non ha (MIT, LIT, trailing, iceberg, OCO, bracket) li gestisce Kairos sui prezzi del feed
- SuperDOM a scala di prezzi con click trading: limite o stop secondo il lato, Ctrl per stop limite, Alt per MIT, ordini trascinabili, eseguiti degli ultimi secondi per prezzo, profilo dei volumi, posizione con P&L in dollari e tick, Flatten, Reverse, Annulla
- Ticket ordini completo, pannello Posizioni / Ordini / Eseguiti / Storico / Conti, linee di ordini, stop, target e posizione sul grafico (trascinabili), menu del grafico con ordini al prezzo
- Conto simulato Kairos Sim sui dati veri del feed (code dei limiti stimate, commissioni)
- Protezioni: gli ordini sui conti reali e funded restano bloccati finché non attivi l'interruttore nelle impostazioni (con conferma scritta); massimo contratti per ordine e limite di perdita giornaliera
- Heatmap della liquidità costruita sul book L2 del feed futures, un livello per tick
- Indicatori futures: sessioni CME (RTH, overnight, Initial Balance con estensioni, livelli di ieri e settlement stimato), squilibrio del DOM, iceberg rilevati da trade e book, delta per barra
- **Impostazioni** (rotella in alto o Ctrl+,): colori di accento, rialzo e ribasso, candele, sfondo e griglia, croce del mouse, densità, carattere dei numeri, animazioni; nuovi grafici; conferme degli ordini, click trading, scorciatoie di trading; suoni e avvisi; feed e broker; scorciatoie; esporta, importa e ripristina
- **Broker della modalità mercati**: OANDA oppure Interactive Brokers (forex, oro e argento, azioni USA) con lo stesso pannello e le stesse linee sul grafico
- Ticket di esecuzione istantanea (pulsante «Trading»): un clic, quantità rapide, stop e target a prezzo o a distanza, chiudi tutto sul simbolo
- Kairos si riapre nella modalità in cui l'hai lasciato

## 0.10.1
- Calendario economico con analisi direzionale per il simbolo del grafico (oro, cambi, indici, azioni, crypto)
- Prima dell'uscita: per ogni notizia dice cosa fare se il dato esce sopra o sotto le attese (▲ LONG / ▼ SHORT) e se il consenso rispetto al dato precedente è già a favore o contro
- All'uscita: misura la sorpresa rispetto al consenso, somma gli eventi usciti insieme (es. NFP, disoccupazione e salari) e dà il verdetto LONG o SHORT con la forza, una freccia sul grafico e una notifica
- Nei minuti successivi confronta il verdetto con la reazione reale del prezzo: ✓ confermato, ⚠ contrario; se il prezzo va con forza dall'altra parte conta il prezzo
- Dato effettivo delle principali uscite USA (CPI, PPI, NFP, disoccupazione, salari, sussidi, vendite al dettaglio, PCE, PIL, JOLTS, tassi Fed…) dalle serie ufficiali FRED, con aggiornamento ogni minuto vicino alle uscite
- Scenari e verdetti anche nel pannello del calendario

## 0.10.0
- Heatmap della liquidità come pannello dedicato in stile Bookmap (pulsante Heatmap in alto): book completo ricostruito dagli aggiornamenti differenziali (fino a 1000 livelli su Binance, 200 su Bybit), non più solo i 20 migliori
- Binance e Bybit sommati sullo stesso grafico (o una venue alla volta), qualsiasi perpetual o coppia spot di Binance
- Bolle dei volumi in 3D con anello acquisti/vendite, best bid e ask, book attuale e profilo dei volumi a destra, volume aggressivo con CVD, imbalance del book e liquidità ritirata sotto
- Iceberg, liquidazioni, muri ritirati (possibile spoofing) e muri nuovi segnati sulla heatmap, con elenco degli eventi cliccabile
- Vista 3D della liquidità: rilievo tempo × prezzo × quantità con le sfere dei volumi, da ruotare col mouse
- L'oro (Binance e Bybit) viene registrato sempre, anche a pannello chiuso: aprendo la heatmap c'è già la storia (3 giorni su disco)
- Palette Bookmap, Termica, Ghiaccio, Oro e Monocromatica; contrasto, saturazione, soglia, filtro delle bolle; prezzi in XAUUSD spot con la basis
- Pannelli liberi: trascina l'intestazione di un pannello dove vuoi (a sinistra, a destra, sotto i grafici, sopra o sotto un altro pannello, oppure come finestra flottante); un fantasma semitrasparente mostra dove finirà
- Trascinato fuori dalla finestra diventa una finestra separata; dalla finestra separata «⇱ Rimetti in Kairos» si trascina sopra Kairos e rientra dove indica il fantasma
- Zone e pannelli ridimensionabili, disposizione salvata
- HVN e LVN del profilo composito: solo i nodi significativi (LVN solo tra due HVN veri), niente più LVN a raffica nella coda del profilo
- Nuovo logo: finestre, barra delle applicazioni, area di notifica e launcher (il launcher si aggiorna da solo alla 1.3.0)

## 0.9.0
- Tutti gli asset gratuiti in un solo catalogo: forex, metalli, indici, materie prime, obbligazioni (OANDA o Swissquote/Dukascopy), crypto spot e perpetual (Binance), azioni ed ETF USA (Alpaca IEX), oltre ai mercati di contesto
- Nuova ricerca simboli: filtri per categoria con il conteggio, icone per ogni tipo di asset, preferiti ★, recenti, tastiera completa (Invio apre, Ctrl+Invio in watchlist, Maiusc+Invio in una nuova finestra, Tab cambia categoria)
- I simboli che richiedono OANDA o Alpaca restano visibili con l'indicazione del conto gratuito da collegare
- Ogni pannello si stacca in una finestra propria da spostare su un altro monitor: watchlist, DOM, time & sales, alert, trading, calendario, correlazioni, fonti dati (⧉ nell'intestazione), più journal, statistiche, opzioni, COT, derivati, liquidazioni e grafici
- Le finestre staccate restano collegate: seguono il simbolo del grafico attivo (o uno fisso), la watchlist e gli alert si aggiornano ovunque, il clic in una watchlist staccata apre il simbolo nella finestra principale
- Pulsante ⓘ su ogni indicatore (legenda, gestore indicatori, impostazioni): scheda con esempio dal vivo sul grafico, segnali evidenziati e numerati, elenco degli ultimi segnali e spiegazione tecnica (come funziona, come usarlo, limiti, parametri)

## 0.8.2
- Opzioni di nuovo disponibili: CBOE ha chiuso l'accesso automatico, ora le fonti sono Alpaca e OCC
- Alpaca (conto paper gratuito): catena GLD completa con IV, greche, volumi e open interest. Chiavi da incollare in Pannelli → Opzioni o nel pannello Fonti dati; restano solo sul PC
- OCC (senza conto): open interest ufficiale per strike e scadenza, usato come riserva; livelli GEX, call/put wall e max pain con la volatilità del GVZ
- Il pannello mostra sempre quale fonte sta usando e perché le altre non rispondono

## 0.8.1
- Mappa stimata delle liquidazioni molto più leggera: il grafico non rallenta più (disegno circa 20 volte più veloce)
- La mappa parte subito con almeno 5 giorni di storia: open interest e prezzi dei giorni precedenti vengono scaricati all'apertura
- Serie dei derivati (open interest, long/short, flusso taker) con almeno 5 giorni di storia anche nei pannelli
- Big trades rifatto: filtro per percentile, quantità o valore in dollari, massimo di bolle per candela, bolle centrate sulle candele, stile più pulito e tabella riassuntiva

## 0.8.0
- Pannelli dedicati con tabelle, grafici e schede: Opzioni, COT, Derivati, Liquidazioni (menu Pannelli, pulsante ▦ nella legenda, staccabili in una finestra separata)
- Opzioni: livelli chiave con distanza dal prezzo, catena completa per scadenza, esposizioni delta, gamma, vanna e charm per strike, flussi insoliti, scadenze e skew, storico locale dei livelli
- COT: tutte le categorie (managed money, produttori, swap dealer, altri, piccoli), indice COT, estremi con cosa ha fatto l'oro dopo, concentrazione e numero di trader
- Derivati: Binance e Bybit a confronto, basis, funding e prossimo pagamento, regime prezzo/open interest, long/short, flusso taker
- Liquidazioni: nel tempo, per prezzo, elenco completo e mappa stimata dei livelli sopra e sotto il prezzo
- Tabelle sul grafico per ogni indicatore (▤ nella legenda), in uno dei quattro angoli e in tre dimensioni
- Impostazioni degli indicatori a schede: parametri, stile di ogni linea (colore, spessore, tratto, tipo), tabella, visibilità per timeframe, preset predefiniti
- Indicatori di contesto e opzioni rifatti con più modalità: OI con lettura del regime, funding annualizzato e cumulato, COT per categoria, correlazioni multiple con beta, nuovo storico delle opzioni
- Fasce colorate sulle zone estreme di RSI, stocastico, MFI, CCI e simili

## 0.7.0
- Volatilità e opzioni sull'oro (pulsante 3D): catena completa delle opzioni GLD da CBOE, gratuita con 15 minuti di ritardo
- Superficie di volatilità implicita in 3D, gamma exposure 3D per strike e scadenza, profilo dei volumi 3D: si ruotano col mouse
- Smile, term structure, skew 25 delta, movimento atteso, max pain, put/call e GEX per strike con gamma zero, call wall e put wall
- Sul grafico: livelli delle opzioni in prezzi XAUUSD, bande del movimento atteso, GVZ con IV rank, volatilità implicita contro realizzata

## 0.6.1
- Tema Neutro: bianco e grigio solo per le candele del grafico; indicatori e interfaccia tornano a colori

## 0.6.0
- Nuovo tema Neutro predefinito con candele bianche (rialzo) e grigie (ribasso)
- Pannello Indicatori (Ctrl+I): interruttore per accendere e spegnere, ✕ per togliere, ricerca per aggiungere
- Rimossi di recente: si rimettono con un clic, con gli stessi parametri; dopo la rimozione basta cliccare l'avviso
- Nella legenda: clic sul nome per nascondere o mostrare, doppio clic per le impostazioni
- I temi Terminal e Graphite a colori restano disponibili dal pulsante del tema

## 0.5.0
- Contesto oro: calendario economico, correlazioni live con DXY, argento, cambi, S&P 500 e rendimenti USA
- Derivati dei perpetual: open interest, funding, long/short, COT CFTC e liquidazioni reali con mappa stimata
- Order flow: market profile TPO, profilo composito con HVN/LVN, ABS Zones su CVD 1m, imbalance impilate, muri del book
- Editor di indicatori in JavaScript e backtest rapido delle strategie, replay di mercato, statistiche di sessione
- Trading dal grafico sul conto demo OANDA con journal automatico, alert su indicatori e trendline
- Notifiche di Windows, icona nell'area di notifica, grafici staccati in finestre, template, export CSV

## 0.4.0
- Kairos si apre nella sua finestra, senza passare dal browser
- Screenshot salvati in Immagini\Kairos

## 0.3.0
- Launcher sul Desktop con aggiornamenti da GitHub
- Dati solo da fonti gratuite: OANDA, Swissquote, Dukascopy, Binance e Bybit
