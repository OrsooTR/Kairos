# What's new in Kairos

The full history is in Italian in [CHANGELOG.md](CHANGELOG.md); this file covers the latest releases.

## 0.14.0
- **Kairos in English**: the app, the launcher and the website are available in English and Italian. By default they follow the Windows language (Italian on Italian Windows, English everywhere else); change it from the launcher's ••• menu, under Language, or in Settings → Appearance → Language. An open Kairos window switches to the new language when you return to it
- Translated every interface text, server and futures connection messages, the guides of all 69 indicators, the text drawn on charts (dates included), Windows alert notifications, the menu of the icon next to the clock and Telegram messages. Numbers and dates follow the format of the chosen language
- English website at /en/, with an IT / EN switch at the top right: on the first visit it follows the browser's language, then it remembers your choice. English app screenshots and translated legal notes (if they differ, the Italian version prevails)
- Launcher 1.4.0: Language menu, texts in English and Italian, release notes in the chosen language
- The daily option in the timeframe pickers (intermarket, heatmap, statistics) is now called 1D, as in the top bar

## 0.13.4
- Dollar Index: if Dukascopy's hourly history doesn't arrive, the 30 days of 1-minute data are used (before only 5 days were left, and the 1h intermarket analysis found few bars)
- Intermarket analysis: chart lines bridge the hours when a market is closed (forex weekends) instead of breaking; "in line" only for divergences below 0.25σ, consistent with the signal arrow
- Website: new Intermarket screenshot, updated Markets screenshot, new features listed

## 0.13.3
- Commodities: gold in the watchlist is Binance XAUUSDT (real book, trades with the aggressor side) instead of spot. In existing lists spot is replaced in the same position and any duplicate disappears
- Metal perpetuals (Binance and Bybit XAUUSDT, XAGUSDT) are grouped under Commodities, not Crypto
- Intermarket analysis: for gold it uses Binance XAUUSDT first
- Fixed: the default watchlist is no longer offered again after it has been created

## 0.13.2
- Fixed: after an update the Kairos window could keep showing the previous version's interface from its cache. The page is now always revalidated, the window opens with a different address for each version and reloads itself if the page doesn't match the server's version
- If at startup it finds a Kairos of another version still running (e.g. in the notification area), it shuts it down and restarts with the updated one

## 0.13.1
- The Intermarket button in the top bar is always visible, with its label; below 1650 pixels wide Options, Panels and Trading become icon-only to make room

## 0.13.0
- **Intermarket analysis** (Intermarket button at the top, Ctrl+Shift+I): the base asset compared with the markets that make sense for it, chosen automatically, plus any market added by hand. Models computed on 15m, 1h, 4h or 1D and 250–1000 bars: Pearson and Spearman correlation, recent and rolling correlation, beta and R², lead/lag, Granger causality, Engle-Granger cointegration with half-life, spread z-score and recent divergence. The result is a sentiment score from −100 to +100 with the strength of the evidence and an explanation of each signal
- **Continuous Dollar Index with no gaps**, rebuilt with the ICE formula from the six currency pairs every minute
- **Watchlist by category**: Forex, Commodities, Indices and macro, Crypto, Stocks and ETFs (in Kairos Futures: indices, metals, energy, rates, currencies, agricultural, crypto), collapsible groups with counts
- Lean default watchlist with the main forex pairs, commodities, indices, crypto and, with Alpaca connected, a few large US stocks
- Fixed range volume profile: much denser rows, neutral gray colors, POC, VAH and VAL with prices
