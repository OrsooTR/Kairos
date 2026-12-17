"""Kairos: server locale. Avvio:  python -m server.main  [--demo] [--no-window] [--port 8765]"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import struct
import subprocess
import sys
import time
import webbrowser
import zlib
from contextlib import asynccontextmanager

import httpx
import numpy as np
from fastapi import Body, FastAPI, HTTPException, WebSocket
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, Response
from fastapi.staticfiles import StaticFiles

from .alerts import Alerts
from .bars import bars_from_records, merge_flow
from .config import DATA_DIR, ROOT, WEB_DIST, load_config, save_user_config

try:
    APP_VERSION = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
except OSError:
    APP_VERSION = "dev"
from .feeds.binance import BinanceFeed
from .feeds.bybit import BybitFeed
from .feeds.context import ContextFeed
from .feeds.demo import DemoFeed
from .feeds.oanda import OandaError
from .feeds.spot import SpotFeed
from .hub import Hub, dumps
from .insights import Insights
from .journal import Journal
from .options import Options, OptionsSourceError
from .catalog import Catalog
from .feeds.markets import MarketsFeed
from .feeds.crypto import BinancePerpAll, BinanceSpotAll
from .feeds.stocks import StocksFeed
from .trading import Trading
from .mapping import FlowMapper
from .heatmap import HeatmapService, Col
from .futures.base import OrderError
from .futures.feed import FuturesFeed
from .futures.manager import FuturesManager
from .store import TickStore, now_ms

FEEDS = {"spot": SpotFeed, "binance": BinanceFeed, "bybit": BybitFeed, "ctx": ContextFeed, "demo": DemoFeed,
         "mkt": MarketsFeed, "bspot": BinanceSpotAll, "bperp": BinancePerpAll, "us": StocksFeed}


class App:
    def __init__(self, cfg: dict, demo: bool):
        self.cfg = cfg
        self.store = TickStore(DATA_DIR, cfg.get("record_ticks", True))
        self.hub = Hub(self.store)
        self.feeds = {}
        for name, cls in FEEDS.items():
            fc = cfg["sources"].get(name, {})
            if name == "demo":
                if not (demo or fc.get("enabled")):
                    continue
            elif not fc.get("enabled", True):
                continue
            self.feeds[name] = cls(fc, self.hub, self.store)
        self.mapping = dict(cfg.get("flow_mapping", {}))
        if "demo" in self.feeds:
            self.mapping["demo:XAUUSD"] = ["demo:XAUUSDT"]
        self.mapper = FlowMapper(self.hub, self.mapping, {})
        if "ctx" in self.feeds:
            self.feeds["ctx"].spot = self.feeds.get("spot")
        if "mkt" in self.feeds:
            self.feeds["mkt"].spot = self.feeds.get("spot")
        if "us" in self.feeds:
            self.feeds["us"].root_cfg = cfg
        self.catalog = Catalog(self)
        self.alerts = Alerts(DATA_DIR / "alerts.json", self.hub, cfg.get("telegram", {}))
        self.insights = Insights(DATA_DIR, self.hub, {
            "binance_rest": cfg["sources"].get("binance", {}).get("rest", "https://fapi.binance.com"),
            "bybit_rest": cfg["sources"].get("bybit", {}).get("rest", "https://api.bybit.com"),
        })
        self.journal = Journal(DATA_DIR)
        self.trading = Trading(self, cfg.get("trading", {}))
        self.shutdown_hooks: list = []
        self.options = Options(self)
        self.heatmap = HeatmapService(DATA_DIR, cfg.get("heatmap", {}))
        # Kairos Futures: connessioni ai feed/broker futures, ordini e conto simulato
        fcfg = cfg.setdefault("futures", {})
        self.futures = FuturesManager(self, fcfg, lambda: save_user_config(["futures"], fcfg))
        self.feeds["fut"] = FuturesFeed(self.futures, self.hub, self.store)
        self.heatmap.fx_hook = self.futures.fx_hook
        self.heatmap.extra = self.hm_extra
        self.heatmap.fx_ready = lambda: bool(self.futures.connected())
        self.hub.status_providers.append(lambda: {"feeds": {n: f.status() for n, f in self.feeds.items()}})

    def hm_extra(self) -> list[str]:
        """Sorgenti della heatmap da registrare sempre: contratti futures della watchlist e dei grafici (con un feed
        collegato) e i simboli crypto con book seguiti nella modalita' mercati."""
        out: list[str] = []
        def load(name):
            try:
                return json.loads((DATA_DIR / name).read_text())
            except Exception:
                return {}
        if self.futures.connected():
            st = load("state_futures.json")
            keys = list(st.get("watch") or []) + [c.get("sym", "") for c in st.get("charts") or [] if isinstance(c, dict)]
            out += [f"fx:{k.split(':', 1)[1].upper()}" for k in keys if isinstance(k, str) and k.startswith("fut:")]
        st = load("state.json")
        for k in list(st.get("watch") or []) + [c.get("sym", "") for c in st.get("charts") or [] if isinstance(c, dict)]:
            if not isinstance(k, str) or ":" not in k:
                continue
            src, name = k.split(":", 1)
            name = name.upper()
            if src in ("bperp", "binance"):
                out.append(f"bf:{name}")
            elif src == "bspot":
                out.append(f"bs:{name}")
            elif src == "bybit":
                out.append(f"by:{name}")
        return out

    def symbols(self) -> list[dict]:
        out = []
        for f in self.feeds.values():
            out.extend(f.symbols())
        for s in out:
            self.mapper.ticks[s["key"]] = s.get("tick", 0.01)
            s["flow"] = self.mapping.get(s["key"], [])
            if s["flow"]:
                s["trades"] = True  # trade proiettati dal perpetual
                s["book_from"] = s["flow"][0]
        return out

    def split(self, key: str):
        if ":" not in key:
            raise HTTPException(400, "simbolo non valido")
        src, name = key.split(":", 1)
        feed = self.feeds.get(src)
        if feed is None:
            raise HTTPException(404, f"sorgente {src} non attiva")
        return feed, name

    async def bars(self, key: str, tf: int, limit: int, end: int | None) -> list[dict]:
        return (await self.bars_ex(key, tf, limit, end))[0]

    async def bars_ex(self, key: str, tf: int, limit: int, end: int | None) -> tuple[list[dict], bool]:
        """Barre + flag 'pending' (storico ancora in download)."""
        feed, name = self.split(key)
        bars = None
        err = None
        try:
            bars = await feed.bars(name, tf, limit, end)
        except Exception as exc:
            err = f"{type(exc).__name__}: {exc}"
        if not bars and tf < 60 and hasattr(feed, "trades"):
            # secondi: dai trade della sorgente (ultime 2 ore al massimo)
            t1 = end or now_ms()
            try:
                raw = await feed.trades(name, t1 - min(limit * tf, 7200) * 1000, t1)
            except Exception:
                raw = None
            if raw:
                from .store import REC
                arr = np.zeros(len(raw), dtype=REC)
                a = np.array(raw, dtype=float)
                arr["t"], arr["p"], arr["q"], arr["side"] = a[:, 0], a[:, 1], a[:, 2], a[:, 3]
                arr["bid"] = arr["ask"] = np.nan
                bars = bars_from_records(arr, tf, "trade")[-limit:]
        if not bars:
            # dall'archivio locale (registrazione live o download)
            t1 = end or now_ms()
            arr = await asyncio.get_running_loop().run_in_executor(None, self.store.read, key, t1 - limit * tf * 1000 * 3, t1)
            bars = bars_from_records(arr, tf)[-limit:]
        if not bars and err:
            raise HTTPException(502, err)
        # completa lo storico della sorgente con i tick registrati in locale dopo l'ultima barra
        if bars and not end:
            last_t = bars[-1]["t"]
            if now_ms() - last_t > 2 * tf * 1000:
                arr = await asyncio.get_running_loop().run_in_executor(None, self.store.read, key, last_t + tf * 1000, now_ms())
                extra = [b for b in bars_from_records(arr, tf) if b["t"] > last_t]
                bars = bars + extra
        if tf >= 60 and key in self.mapping:
            for src in self.mapping[key]:
                try:
                    sf, sn = self.split(src)
                    flow = await sf.bars(sn, tf, limit + 5, end)
                    if flow and any("bv" in b for b in flow):
                        merge_flow(bars, flow)
                        break
                except Exception:
                    continue
        pending = bool(getattr(feed, "is_pending", lambda _n: False)(name))
        return bars, pending

    async def ticks(self, key: str, t0: int, t1: int) -> dict:
        """Tick per le barre non temporali (tick, volume, range, renko, delta): i trade se lo strumento li ha,
        altrimenti i mid delle quotazioni registrate (volume = numero di tick). Colonne compatte."""
        t0 = max(t0, t1 - 24 * 3_600_000)
        tr = await self.trades(key, t0, t1, cap_h=24)
        if tr:
            return {"kind": "trades", "t": [x[0] for x in tr], "p": [x[1] for x in tr], "q": [x[2] for x in tr], "s": [x[3] for x in tr]}
        arr = await asyncio.get_running_loop().run_in_executor(None, self.store.read, key, t0, t1)
        mid = (arr["bid"] + arr["ask"]) / 2
        ok = ~np.isnan(mid)
        t, m = arr["t"][ok], mid[ok]
        if len(m):
            keep = np.ones(len(m), dtype=bool)
            keep[1:] = m[1:] != m[:-1]          # solo i cambi di prezzo
            t, m = t[keep], m[keep]
        return {"kind": "quotes", "t": t.astype(np.int64).tolist(), "p": m.tolist(), "q": [1.0] * len(m), "s": [0] * len(m)}

    async def trades(self, key: str, t0: int, t1: int, cap_h: int = 6) -> list[list]:
        t0 = max(t0, t1 - cap_h * 3_600_000)
        arr = await asyncio.get_running_loop().run_in_executor(None, self.store.read, key, t0, t1)
        tr = arr[~np.isnan(arr["p"])]
        stored = [[int(r["t"]), float(r["p"]), float(r["q"]), int(r["side"])] for r in tr]
        first = stored[0][0] if stored else t1
        if first - t0 < 60_000:
            return stored
        gap_end = first - 1
        extra: list[list] = []
        if key in self.mapping:
            extra = await self._mapped_history(key, t0, gap_end)
        else:
            feed, name = self.split(key)
            try:
                extra = await feed.trades(name, t0, gap_end) or []
            except Exception:
                extra = []
        return extra + stored

    async def _mapped_history(self, key: str, t0: int, t1: int) -> list[list]:
        """Trade storici del perpetual proiettati con la basis minuto per minuto."""
        target_bars = await self.bars(key, 60, int((t1 - t0) / 60000) + 3, t1 + 60000)
        tmap = {b["t"]: b["c"] for b in target_bars}
        for src in self.mapping[key]:
            try:
                sf, sn = self.split(src)
                raw = await sf.trades(sn, t0, t1)
                if not raw:
                    continue
                sbars = await sf.bars(sn, 60, int((t1 - t0) / 60000) + 3, t1 + 60000) or []
                smap = {b["t"]: b["c"] for b in sbars}
                basis = {m: tmap[m] - smap[m] for m in tmap if m in smap}
                if not basis:
                    continue
                keys = sorted(basis)
                out = []
                tick = self.mapper.ticks.get(key, 0.01) or 0.01
                j = 0
                for t, p, q, side in raw:
                    m = (t // 60000) * 60000
                    while j + 1 < len(keys) and keys[j + 1] <= m:
                        j += 1
                    b = basis.get(m, basis[keys[j]])
                    out.append([t, round(round((p + b) / tick) * tick, 6), q, side])
                return out
            except Exception:
                continue
        return []


def create_app(cfg: dict, demo: bool) -> FastAPI:
    core = App(cfg, demo)

    @asynccontextmanager
    async def lifespan(_app):
        tasks = [asyncio.create_task(core.hub.run()), asyncio.create_task(core.alerts.run()),
                 asyncio.create_task(core.insights.run()), asyncio.create_task(core.trading.run()),
                 asyncio.create_task(core.heatmap.run())]
        for f in core.feeds.values():
            tasks.append(asyncio.create_task(f.start()))
        yield
        for t in tasks:
            t.cancel()
        core.store.flush()

    app = FastAPI(title="Kairos", lifespan=lifespan)
    app.state.core = core
    core.hub.status_providers.append(lambda: {"version": APP_VERSION})

    @app.get("/api/catalog")
    async def catalog(q: str = "", cat: str = "", limit: int = 80):
        """Ricerca in tutti gli asset di tutte le fonti (forex, metalli, indici, materie prime, crypto, azioni, ETF...)."""
        return core.catalog.search(q, cat, max(1, min(limit, 300)))

    @app.get("/api/symbol")
    async def symbol_info(key: str):
        if key.startswith("fut:"):
            c = await core.futures.contract(key)
            if c is None:
                raise HTTPException(404, "contratto futures non disponibile: collega un feed")
            return c.info()
        info = core.catalog.info(key)
        if info is None:
            src = key.split(":", 1)[0]
            f = core.feeds.get(src)
            if f is not None and hasattr(f, "refresh_catalog"):
                try:
                    await f.refresh_catalog()
                except Exception:
                    pass
                info = core.catalog.info(key)
        if info is None:
            raise HTTPException(404, "simbolo non trovato")
        return info

    # watchlist predefinita: pochi simboli per categoria, solo quelli davvero disponibili con le fonti collegate
    WATCH_DEFAULT = [
        "ctx:DXY",
        "mkt:EURUSD", "mkt:GBPUSD", "mkt:USDJPY", "mkt:AUDUSD", "mkt:USDCHF",
        "binance:XAUUSDT", "mkt:XAGUSD", "mkt:WTICOUSD", "mkt:NATGASUSD", "mkt:XCUUSD",
        "mkt:SPX500USD", "mkt:NAS100USD",
        "bperp:BTCUSDT", "bperp:ETHUSDT", "bperp:SOLUSDT",
        "us:AAPL", "us:NVDA", "us:MSFT", "us:TSLA",
    ]

    @app.get("/api/watch/defaults")
    async def watch_defaults():
        mk = core.feeds.get("mkt")
        if mk is not None and hasattr(mk, "refresh_catalog"):
            try:
                await mk.refresh_catalog()
            except Exception:
                pass
        out = []
        for k in WATCH_DEFAULT:
            if k.startswith("us:"):
                us = core.feeds.get("us")
                if us is None or not us.keys()[0]:
                    continue
            if k.startswith("bperp:") and "bperp" not in core.feeds:
                continue
            if k.startswith(("bperp:", "us:")) or core.catalog.info(k) is not None:
                out.append(k)
        if "binance:XAUUSDT" not in out:
            # senza il feed Binance dell'oro: perpetual dal catalogo crypto, poi spot
            for alt in ("bperp:XAUUSDT", "bybit:XAUUSDT", "spot:XAUUSD", "mkt:XAUUSD"):
                if (alt.startswith("bperp:") and "bperp" in core.feeds) or core.catalog.info(alt) is not None:
                    out.insert(out.index("mkt:XAGUSD") if "mkt:XAGUSD" in out else len(out), alt)
                    break
        return {"watch": out}

    @app.get("/api/symbols")
    async def symbols():
        from .catalog import _fixed
        out = []
        for sym in core.symbols():
            f = _fixed(sym)
            out.append({**sym, "cat": sym.get("cat") or f["cat"], "icon": sym.get("icon") or f["icon"]})
        return out

    @app.get("/api/bars")
    async def bars(s: str, tf: int = 60, limit: int = 1500, end: int | None = None):
        limit = max(10, min(limit, 20000))
        if tf <= 0:
            tf = 60          # le barre non temporali si costruiscono nell'interfaccia dai tick (/api/ticks)
        data, pending = await core.bars_ex(s, tf, limit, end)
        return JSONResponse(content=json.loads(dumps({"s": s, "tf": tf, "bars": data, "pending": pending})))

    @app.get("/api/trades")
    async def trades(s: str, start: int, end: int):
        data = await core.trades(s, start, end)
        return JSONResponse(content=json.loads(dumps({"s": s, "trades": data})))

    @app.get("/api/ticks")
    async def ticks(s: str, start: int, end: int):
        data = await core.ticks(s, start, end)
        return JSONResponse(content=json.loads(dumps({"s": s, **data})))

    @app.get("/api/lang")
    async def get_lang():
        from .i18n import LANGS, current_lang, system_lang
        user = load_config()
        return {"lang": current_lang(user), "system": system_lang(), "chosen": user.get("lang") or "", "langs": LANGS}

    @app.post("/api/lang")
    async def set_lang(body: dict):
        from .i18n import LANGS
        v = str(body.get("lang") or "").lower()
        if v and v not in LANGS:
            raise HTTPException(400, "lingua non supportata")
        save_user_config(["lang"], v)       # vuoto = lingua di Windows
        return {"ok": True, "lang": v}

    @app.get("/api/status")
    async def status():
        st = json.loads(dumps(core.hub.status()))
        st["version"] = APP_VERSION
        return st

    def state_file(ns: str):
        # spazi separati: la modalita' futures ha la sua disposizione, watchlist e grafici
        ns = "".join(ch for ch in ns if ch.isalnum())[:20]
        return DATA_DIR / (f"state_{ns}.json" if ns else "state.json")

    @app.get("/api/state")
    async def get_state(ns: str = ""):
        path = state_file(ns)
        if path.exists():
            try:
                return json.loads(path.read_text(encoding="utf-8"))
            except ValueError:
                return {}
        return {}

    @app.post("/api/state")
    async def set_state(data: dict = Body(...), ns: str = ""):
        path = state_file(ns)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data), encoding="utf-8")
        os.replace(tmp, path)
        return {"ok": True}

    # ------------------------------------------------------------ Kairos Futures
    fm = core.futures

    def fut_err(exc: Exception):
        raise HTTPException(400, str(exc) or type(exc).__name__)

    @app.get("/api/futures/kinds")
    async def fut_kinds():
        return fm.kinds()

    @app.get("/api/futures/status")
    async def fut_status():
        return JSONResponse(content=json.loads(dumps({**fm.snapshot(), "saved": fm.saved()})))

    @app.post("/api/futures/connect")
    async def fut_connect(data: dict = Body(...)):
        try:
            st = await fm.add(data.get("kind", ""), dict(data.get("params") or {}), data.get("label", ""), bool(data.get("auto", True)))
        except OrderError as exc:
            fut_err(exc)
        return st

    @app.post("/api/futures/disconnect")
    async def fut_disconnect(data: dict = Body(...)):
        await fm.remove(data.get("id", ""))
        return {"ok": True}

    @app.post("/api/futures/reconnect")
    async def fut_reconnect(data: dict = Body(...)):
        try:
            return await fm.reconnect(data.get("id", ""))
        except OrderError as exc:
            fut_err(exc)

    @app.get("/api/futures/search")
    async def fut_search(q: str = ""):
        return await fm.search(q)

    @app.get("/api/futures/contract")
    async def fut_contract(key: str):
        c = await fm.contract(key if key.startswith("fut:") else f"fut:{key}")
        if c is None:
            raise HTTPException(404, "contratto non disponibile sulle connessioni attive")
        fm.watch(c.key)
        return c.info()

    @app.get("/api/futures/book")
    async def fut_book(key: str):
        fm.watch(key)
        b = fm.books.get(key) or {"b": {}, "a": {}, "t": 0}
        return {"key": key, "t": b["t"], "bids": sorted(b["b"].items(), key=lambda x: -x[0])[:60], "asks": sorted(b["a"].items())[:60]}

    @app.post("/api/futures/order")
    async def fut_order(data: dict = Body(...)):
        t0 = time.perf_counter()
        try:
            o = await fm.place(data)
        except OrderError as exc:
            fut_err(exc)
        return {**o.to(), "ms": round((time.perf_counter() - t0) * 1000, 2)}

    @app.post("/api/futures/cancel")
    async def fut_cancel(data: dict = Body(...)):
        try:
            await fm.cancel(data.get("id", ""))
        except OrderError as exc:
            fut_err(exc)
        return {"ok": True}

    @app.post("/api/futures/modify")
    async def fut_modify(data: dict = Body(...)):
        try:
            await fm.modify(data.get("id", ""), qty=int(data["qty"]) if data.get("qty") else None,
                            price=float(data["price"]) if data.get("price") is not None else None,
                            stop=float(data["stop"]) if data.get("stop") is not None else None)
        except OrderError as exc:
            fut_err(exc)
        return {"ok": True}

    @app.post("/api/futures/flatten")
    async def fut_flatten(data: dict = Body(...)):
        try:
            if data.get("all"):
                await fm.flatten_all()
            else:
                await fm.flatten(data.get("account", ""), data.get("key", ""))
        except OrderError as exc:
            fut_err(exc)
        return {"ok": True}

    @app.post("/api/futures/reverse")
    async def fut_reverse(data: dict = Body(...)):
        try:
            await fm.reverse(data.get("account", ""), data.get("key", ""))
        except OrderError as exc:
            fut_err(exc)
        return {"ok": True}

    @app.post("/api/futures/cancelall")
    async def fut_cancel_all(data: dict = Body(...)):
        n = await fm.cancel_all(data.get("account") or None, data.get("key") or None)
        return {"ok": True, "n": n}

    @app.post("/api/futures/atm")
    async def fut_atm(data: dict = Body(...)):
        tpl = data.get("atm")
        if not isinstance(tpl, list):
            raise HTTPException(400, "elenco ATM non valido")
        clean = []
        for t in tpl[:40]:
            try:
                clean.append({"name": str(t.get("name", "ATM"))[:40], "stop": float(t.get("stop") or 0),
                              "targets": [{"ticks": float(x.get("ticks") or 0), "pct": float(x.get("pct") or 0)} for x in (t.get("targets") or [])[:6]],
                              "be": {k: float(v) for k, v in (t.get("be") or {}).items() if k in ("trigger", "offset")},
                              "trail": {k: float(v) for k, v in (t.get("trail") or {}).items() if k in ("trigger", "distance", "step")}})
            except (TypeError, ValueError, AttributeError):
                raise HTTPException(400, "valori ATM non validi")
        fm.cfg["atm"] = clean
        fm.save_cfg()
        fm.dirty = True
        return {"ok": True, "atm": clean}

    @app.post("/api/futures/settings")
    async def fut_settings(data: dict = Body(...)):
        """Rischio e protezioni. 'allow_live' sblocca gli ordini sui conti reali/funded e va confermato dall'utente nell'interfaccia."""
        c = fm.cfg
        if "allow_live" in data:
            c["allow_live"] = bool(data["allow_live"])
            fm.note("Ordini sui conti reali " + ("ATTIVATI" if c["allow_live"] else "bloccati"), "warn" if c["allow_live"] else "ok")
        for k, lo, hi in (("max_qty", 1, 1000), ("daily_loss_limit", 0, 1e7), ("sim_balance", 1000, 1e8), ("sim_commission", 0, 100)):
            if k in data:
                try:
                    c[k] = max(lo, min(hi, float(data[k])))
                except (TypeError, ValueError):
                    raise HTTPException(400, f"valore non valido per {k}")
        if isinstance(data.get("account_kind"), dict):
            ak = c.setdefault("account_kind", {})
            for aid, kind in data["account_kind"].items():
                if kind in ("sim", "demo", "eval", "funded", "live"):
                    ak[aid] = kind
                    if aid in fm.accounts:
                        fm.accounts[aid].kind = kind
                elif kind in ("", None):
                    ak.pop(aid, None)
        if data.get("sim_reset"):
            fm.accounts.pop("sim:KAIROS-SIM", None)
            for k in [k for k in fm.positions if k[0] == "sim:KAIROS-SIM"]:
                fm.positions.pop(k)
            fm.ensure_sim()
        fm.save_cfg()
        fm.dirty = True
        return {"ok": True}

    @app.get("/api/alerts")
    async def alerts():
        return core.alerts.items

    @app.post("/api/alerts")
    async def add_alert(data: dict = Body(...)):
        return core.alerts.add(data)

    @app.patch("/api/alerts/{aid}")
    async def upd_alert(aid: str, data: dict = Body(...)):
        a = core.alerts.update(aid, data)
        if a is None:
            raise HTTPException(404)
        return a

    @app.delete("/api/alerts/{aid}")
    async def del_alert(aid: str):
        core.alerts.remove(aid)
        return {"ok": True}

    @app.post("/api/dukascopy")
    async def dukascopy(data: dict = Body(...)):
        """Scarica storico tick Dukascopy per gli ultimi N giorni (per backtest e timeframe in secondi)."""
        f = core.feeds.get("spot")
        if f is None:
            raise HTTPException(404, "feed spot disattivato")
        sym, days = data.get("sym", "XAUUSD"), int(data.get("days", 30))
        hours = f.duka.missing_hours(sym, max(1, min(days, 3650)))
        asyncio.create_task(f.duka.download(sym, hours))
        return {"ok": True, "hours": len(hours)}

    @app.post("/api/oanda")
    async def oanda_connect(data: dict = Body(...)):
        """Collega OANDA col token del conto (demo gratuito o reale) e lo salva in config.json."""
        f = core.feeds.get("spot")
        if f is None:
            raise HTTPException(404, "feed spot disattivato")
        token, env = (data.get("token") or "").strip(), data.get("env", "practice")
        if not token:
            raise HTTPException(400, "token mancante")
        try:
            acc = await f.set_oanda(token, env)
        except OandaError as exc:
            raise HTTPException(400, str(exc))
        except Exception as exc:
            raise HTTPException(502, f"OANDA non raggiungibile: {exc}")
        save_user_config(["sources", "spot", "oanda"], {"token": token, "env": env, "account_id": acc})
        return {"ok": True, "account": acc, "env": env}

    @app.delete("/api/oanda")
    async def oanda_disconnect():
        f = core.feeds.get("spot")
        if f:
            f.clear_oanda()
        save_user_config(["sources", "spot", "oanda"], {"token": "", "env": "practice", "account_id": ""})
        return {"ok": True}

    @app.get("/api/alpaca")
    async def alpaca_status():
        a = core.cfg.get("sources", {}).get("alpaca", {}) or {}
        return {"configured": bool(a.get("key") and a.get("secret")), "env": a.get("env", "paper"), "key_hint": (a.get("key") or "")[:4]}

    @app.post("/api/alpaca")
    async def alpaca_connect(data: dict = Body(...)):
        """Collega Alpaca (opzioni GLD gratuite) e salva le chiavi in config.json, solo su questo PC."""
        key, secret = (data.get("key") or "").strip(), (data.get("secret") or "").strip()
        if not key or not secret:
            raise HTTPException(400, "servono Key ID e Secret")
        try:
            env = await Options.alpaca_check(key, secret)
        except OptionsSourceError as exc:
            raise HTTPException(400, str(exc))
        except Exception as exc:
            raise HTTPException(502, f"Alpaca non raggiungibile: {type(exc).__name__}")
        val = {"key": key, "secret": secret, "env": env}
        save_user_config(["sources", "alpaca"], val)
        core.cfg.setdefault("sources", {})["alpaca"] = val
        core.options.cache.clear()
        if "us" in core.feeds:
            asyncio.create_task(core.feeds["us"].refresh_catalog(force=True))
        return {"ok": True, "env": env}

    @app.delete("/api/alpaca")
    async def alpaca_disconnect():
        val = {"key": "", "secret": "", "env": "paper"}
        save_user_config(["sources", "alpaca"], val)
        core.cfg.setdefault("sources", {})["alpaca"] = val
        core.options.cache.clear()
        return {"ok": True}

    # --------------------------------------------------------- contesto e dati extra
    @app.get("/api/calendar")
    async def calendar():
        return core.insights.calendar_list()

    @app.get("/api/cot")
    async def cot():
        return {"rows": core.insights.cot, "updated": core.insights.cot_updated}

    @app.get("/api/derivs")
    async def derivs(venue: str = "binance", sym: str = "XAUUSDT", period: str = "5m"):
        if venue not in ("binance", "bybit"):
            raise HTTPException(400, "venue non valida")
        return JSONResponse(content=json.loads(dumps(await core.insights.derivs(venue, sym, period))))

    @app.get("/api/derivs/tickers")
    async def derivs_tickers(sym: str = "XAUUSDT"):
        return JSONResponse(content=json.loads(dumps(await core.insights.tickers(sym))))

    @app.get("/api/liqsummary")
    async def liq_summary(hours: float = 24):
        hours = max(1, min(hours, 24 * 14))
        return await asyncio.get_running_loop().run_in_executor(None, core.insights.liq_summary, hours)

    @app.get("/api/liquidations")
    async def liquidations(s: str, start: int, end: int):
        rows = await asyncio.get_running_loop().run_in_executor(None, core.insights.liquidations, s, start, end)
        return {"s": s, "liq": rows}

    @app.get("/api/correlations")
    async def correlations(base: str = "spot:XAUUSD", tf: int = 300, n: int = 120):
        """Correlazione dei rendimenti di ogni mercato di contesto con l'oro, sulle ultime n barre."""
        n = max(20, min(n, 2000))
        ref = await core.bars(base, tf, n + 1, None)
        rmap = {b["t"]: b["c"] for b in ref}
        out = []
        ctx = core.feeds.get("ctx")
        if ctx is None:
            return {"rows": out}
        for s in ctx.symbols():
            if s.get("daily_only") and tf < 86400:
                tfx = 86400
            else:
                tfx = tf
            try:
                bars = await ctx.bars(s["name"], tfx, n + 1, None) or []
            except Exception:
                bars = []
            row = {"key": s["key"], "name": s["name"], "desc": s["desc"], "digits": s["digits"], "corr": None, "n": 0}
            if bars:
                last, first = bars[-1]["c"], bars[0]["c"]
                row["last"] = last
                row["chg"] = (last / first - 1) * 100 if first else None
            if tfx == tf and bars:
                common = sorted(t for t in (b["t"] for b in bars) if t in rmap)
                cmap = {b["t"]: b["c"] for b in bars}
                xs, ys = [], []
                for a, b in zip(common, common[1:]):
                    if rmap[a] and cmap[a]:
                        xs.append(np.log(rmap[b] / rmap[a]))
                        ys.append(np.log(cmap[b] / cmap[a]))
                if len(xs) >= 15:
                    xa, ya = np.array(xs), np.array(ys)
                    if xa.std() > 0 and ya.std() > 0:
                        row["corr"] = float(np.corrcoef(xa, ya)[0, 1])
                        row["n"] = len(xs)
            out.append(row)
        return {"rows": out, "tf": tf}

    @app.get("/api/options")
    async def options(sym: str = "GLD"):
        """Catena opzioni (CBOE, ritardo ~15 min) analizzata: superficie IV, skew, GEX, max pain, expected move."""
        data = await core.options.get(sym)  # gestisce da sola le fonti che non rispondono
        return JSONResponse(content=json.loads(dumps(data)))

    @app.get("/api/options/history")
    async def options_history(days: float = 30):
        """Storico locale dei livelli delle opzioni (salvato da Kairos a ogni aggiornamento)."""
        return {"rows": core.options.history(days)}

    # ------------------------------------------------------------- export
    @app.get("/api/export/ticks", response_class=PlainTextResponse)
    async def export_ticks(s: str, start: int, end: int):
        """Tick dell'archivio locale (registrati o Dukascopy) in CSV."""
        end = min(end, start + 7 * 86_400_000)
        feed, name = core.split(s)
        loop = asyncio.get_running_loop()
        if hasattr(feed, "_ticks"):
            arr = await loop.run_in_executor(None, feed._ticks, name, start, end)
        else:
            arr = await loop.run_in_executor(None, core.store.read, s, start, end)
        from datetime import datetime, timezone
        lines = ["time_utc,time_ms,bid,ask,price,qty,side"]
        f = lambda v: "" if v != v else f"{v:.6g}"  # noqa: E731  NaN -> vuoto
        for r in arr:
            t = int(r["t"])
            lines.append(f"{datetime.fromtimestamp(t / 1000, tz=timezone.utc).strftime('%Y-%m-%d %H:%M:%S.%f')[:-3]},{t},"
                         f"{f(float(r['bid']))},{f(float(r['ask']))},{f(float(r['p']))},{f(float(r['q']))},{int(r['side'])}")
        return "\n".join(lines) + "\n"

    # ------------------------------------------------------------- script utente
    scripts_path = DATA_DIR / "scripts.json"

    def _scripts() -> list:
        try:
            return json.loads(scripts_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return []

    @app.get("/api/scripts")
    async def scripts():
        return _scripts()

    @app.post("/api/scripts")
    async def save_script(data: dict = Body(...)):
        items = [x for x in _scripts() if x.get("id") != data.get("id")]
        items.append({k: data.get(k) for k in ("id", "name", "kind", "pane", "code", "updated")})
        scripts_path.write_text(json.dumps(items, indent=1), encoding="utf-8")
        return {"ok": True}

    @app.delete("/api/scripts/{sid}")
    async def del_script(sid: str):
        scripts_path.write_text(json.dumps([x for x in _scripts() if x.get("id") != sid], indent=1), encoding="utf-8")
        return {"ok": True}

    # ------------------------------------------------------------- trading OANDA
    @app.get("/api/trade/state")
    async def trade_state():
        if core.trading.broker == "oanda" and core.trading.client() is None:
            return {"connected": False, "broker": "oanda"}
        return await core.trading.refresh()

    # ------------------------------------------------------------- broker della modalita' mercati
    @app.get("/api/broker")
    async def broker_state():
        tr = core.trading
        cli = tr.client()
        ibp = dict(tr.cfg.get("ibkr") or {})
        return {"broker": tr.broker, "allow_live": bool(tr.cfg.get("allow_live")),
                "oanda": {"connected": cli is not None, "env": getattr(cli, "env", None), "account": getattr(cli, "account_id", None)},
                "ibkr": {"connected": tr.ib.connected(), "state": tr.ib.state, "message": tr.ib.message, "paper": tr.ib.paper(),
                         "accounts": tr.ib.ib.managedAccounts() if tr.ib.connected() else [], "account": tr.ib.account if tr.ib.connected() else "",
                         "host": ibp.get("host", "127.0.0.1"), "port": ibp.get("port", 7497), "client_id": ibp.get("client_id", 27), "auto": ibp.get("auto", True)}}

    @app.post("/api/broker/select")
    async def broker_select(data: dict = Body(...)):
        b = "ibkr" if data.get("broker") == "ibkr" else "oanda"
        core.trading.cfg["broker"] = b
        save_user_config(["trading", "broker"], b)
        core.trading.snapshot = await core.trading.refresh() if (b == "ibkr" or core.trading.client()) else {"connected": False, "broker": b}
        core.hub.broadcast(["x", core.trading.snapshot])
        return {"ok": True, "broker": b}

    @app.post("/api/broker/ibkr")
    async def broker_ibkr(data: dict = Body(...)):
        host = str(data.get("host") or "127.0.0.1")
        port, cid = int(data.get("port") or 7497), int(data.get("client_id") or 27)
        res = await core.trading.ib.connect(host, port, cid)
        val = {"host": host, "port": port, "client_id": cid, "auto": bool(data.get("auto", True)), "account": data.get("account", "")}
        core.trading.cfg["ibkr"] = val
        save_user_config(["trading", "ibkr"], val)
        return res

    @app.delete("/api/broker/ibkr")
    async def broker_ibkr_off():
        await core.trading.ib.close()
        val = {**(core.trading.cfg.get("ibkr") or {}), "auto": False}
        core.trading.cfg["ibkr"] = val
        save_user_config(["trading", "ibkr"], val)
        return {"ok": True}

    @app.post("/api/broker/live")
    async def broker_live(data: dict = Body(...)):
        """Interruttore dei conti reali per la modalita' mercati (OANDA live, IB live). Va confermato nell'interfaccia."""
        on = bool(data.get("allow_live"))
        core.trading.cfg["allow_live"] = on
        save_user_config(["trading", "allow_live"], on)
        return {"ok": True, "allow_live": on}

    @app.post("/api/trade/order")
    async def trade_order(data: dict = Body(...)):
        return await core.trading.order(data)

    @app.put("/api/trade/trades/{tid}")
    async def trade_modify(tid: str, data: dict = Body(...)):
        return await core.trading.modify_trade(tid, data)

    @app.post("/api/trade/trades/{tid}/close")
    async def trade_close(tid: str, data: dict = Body(default={})):
        return await core.trading.close_trade(tid, str(data.get("units", "ALL")))

    @app.put("/api/trade/orders/{oid}")
    async def order_replace(oid: str, data: dict = Body(...)):
        return await core.trading.replace_order(oid, data)

    @app.delete("/api/trade/orders/{oid}")
    async def order_cancel(oid: str):
        return await core.trading.cancel_order(oid)

    # ------------------------------------------------------------- journal
    @app.get("/api/journal")
    async def journal():
        return core.journal.items

    @app.post("/api/journal")
    async def journal_add(data: dict = Body(...)):
        return core.journal.add_manual(data)

    @app.patch("/api/journal/{eid}")
    async def journal_upd(eid: str, data: dict = Body(...)):
        e = core.journal.update(eid, data)
        if e is None:
            raise HTTPException(404)
        return e

    @app.delete("/api/journal/{eid}")
    async def journal_del(eid: str):
        core.journal.remove(eid)
        return {"ok": True}

    @app.post("/api/journal/{eid}/shot")
    async def journal_shot(eid: str, data: dict = Body(...)):
        if not core.journal.save_shot(eid, data.get("png", "")):
            raise HTTPException(400, "immagine non valida")
        return {"ok": True}

    @app.get("/api/journal/{eid}/shot.png")
    async def journal_shot_get(eid: str):
        p = core.journal.shot_path(eid)
        if p is None:
            raise HTTPException(404)
        return FileResponse(p, media_type="image/png")

    @app.post("/api/alerts/{aid}/fire")
    async def fire_alert(aid: str, data: dict = Body(default={})):
        a = core.alerts.fire_external(aid, data.get("price"), data.get("text", ""))
        if a is None:
            raise HTTPException(404)
        return a

    # ------------------------------------------------------------ heatmap della liquidita'
    def hm_sources_for(key: str) -> list[str]:
        """Sorgenti di book adatte al simbolo di un grafico (l'oro usa Binance e Bybit insieme)."""
        src, _, name = key.partition(":")
        name = name.upper()
        if src == "fut":
            return [f"fx:{name}"]
        if name.startswith("XAU") or src == "demo":
            return ["bf:XAUUSDT", "by:XAUUSDT"]
        if src in ("bperp", "binance"):
            return [f"bf:{name}"]
        if src == "bspot":
            return [f"bs:{name}"]
        if src == "bybit":
            return [f"by:{name}"]
        return ["bf:XAUUSDT", "by:XAUUSDT"]

    @app.get("/api/heatmap/sources")
    async def hm_sources(q: str = "", sym: str = ""):
        out = {"active": core.heatmap.status(), "default": hm_sources_for(sym) if sym else ["bf:XAUUSDT", "by:XAUUSDT"], "list": []}
        res = core.catalog.search(q, "", 40) if q else core.catalog.search("", "perp", 30)
        seen = set()
        for it in res.get("items", []):
            src, _, name = it["key"].partition(":")
            keys = {"bperp": [f"bf:{name}", f"by:{name}"], "binance": [f"bf:{name}"], "bybit": [f"by:{name}"], "bspot": [f"bs:{name}"]}.get(src, [])
            for k in keys:
                if k in seen:
                    continue
                seen.add(k)
                out["list"].append({"src": k, "sym": name, "name": it.get("name", name), "icon": it.get("icon")})
        return out

    @app.get("/api/heatmap/meta")
    async def hm_meta(src: str):
        try:
            return [core.heatmap.get(s).meta() for s in src.split(",") if s]
        except ValueError as exc:
            raise HTTPException(400, str(exc))

    @app.get("/api/heatmap/history")
    async def hm_history(src: str, start: float, end: float, res: float = 500, lo: float = 0, hi: float = 0):
        """Colonne registrate nell'intervallo (binario compresso): intestazione JSON + colonne."""
        try:
            e = core.heatmap.get(src)
        except ValueError as exc:
            raise HTTPException(400, str(exc))
        res = max(500.0, min(res, 3600_000.0))
        end = min(end, time.time() * 1000 + 1000)
        if end - start > 8 * 86400_000:
            start = end - 8 * 86400_000
        ilo = ihi = None
        if lo > 0 and hi > lo and e.bucket:
            ilo, ihi = int(lo / e.bucket), int(hi / e.bucket) + 1
        cols = await asyncio.to_thread(e.history, start, end, res, ilo, ihi)
        head = json.dumps({**e.meta(), "res": res, "n": len(cols)}).encode()
        body = struct.pack("<I", len(head)) + head + b"".join(c.encode() for c in cols)
        return Response(zlib.compress(body, 3), media_type="application/octet-stream")

    @app.websocket("/ws/heatmap")
    async def ws_heatmap(socket: WebSocket):
        """Colonne in tempo reale (un byte con l'indice della sorgente + colonna) e stato delle sorgenti ogni 2 s."""
        await socket.accept()
        srcs = [s for s in socket.query_params.get("src", "").split(",") if s][:6]
        try:
            engines = [core.heatmap.get(s) for s in srcs]
            for s in srcs:
                core.heatmap.remember(s)
        except ValueError:
            await socket.close()
            return
        q: asyncio.Queue = asyncio.Queue(maxsize=600)
        queues = []
        for i, e in enumerate(engines):
            qi: asyncio.Queue = asyncio.Queue(maxsize=600)
            e.subs.add(qi)
            queues.append(qi)

        async def pump(i, qi):
            while True:
                raw = await qi.get()
                await q.put(bytes([i]) + raw)

        pumps = [asyncio.create_task(pump(i, qi)) for i, qi in enumerate(queues)]
        try:
            await socket.send_text(json.dumps({"t": "meta", "src": [e.meta() for e in engines]}))
            last_meta = time.time()
            while True:
                try:
                    raw = await asyncio.wait_for(q.get(), timeout=2)
                    await socket.send_bytes(raw)
                except asyncio.TimeoutError:
                    pass
                if time.time() - last_meta > 2:
                    last_meta = time.time()
                    for e in engines:
                        e.used = time.time()
                    await socket.send_text(json.dumps({"t": "meta", "src": [e.meta() for e in engines]}))
        except Exception:
            pass
        finally:
            for p_ in pumps:
                p_.cancel()
            for e, qi in zip(engines, queues):
                e.subs.discard(qi)

    @app.websocket("/ws")
    async def ws(socket: WebSocket):
        await core.hub.serve(socket)

    @app.post("/api/shutdown")
    async def shutdown():
        """Spegne Kairos (server e feed). Chiamato dal pulsante di spegnimento dell'app."""
        core.store.flush()
        for fn in core.shutdown_hooks:
            try:
                fn()
            except Exception:
                pass
        asyncio.get_running_loop().call_later(0.4, os._exit, 0)
        return {"ok": True}

    @app.middleware("http")
    async def no_stale_ui(request, call_next):
        """La finestra di Kairos ha una cache propria: senza questi header teneva la pagina della versione precedente
        anche dopo un aggiornamento. La pagina e i file senza hash si ricontrollano sempre; quelli con l'hash nel nome
        (assets/) non cambiano mai e restano in cache."""
        resp = await call_next(request)
        path = request.url.path
        if not path.startswith("/api/") and not path.startswith("/ws/"):
            resp.headers["Cache-Control"] = "public, max-age=31536000, immutable" if path.startswith("/assets/") else "no-cache, must-revalidate"
        return resp

    if WEB_DIST.exists():
        app.mount("/", StaticFiles(directory=WEB_DIST, html=True), name="web")

    return app


def open_window(url: str) -> None:
    if sys.platform == "win32":
        for exe in ("msedge", "chrome"):
            try:
                subprocess.Popen(["cmd", "/c", "start", "", exe, f"--app={url}", "--start-maximized"], shell=False)
                return
            except Exception:
                continue
    webbrowser.open(url)


def _log_to_file_if_windowless() -> None:
    """Avviato da Kairos.exe (pythonw) non c'e' console: i messaggi vanno in data/kairos.log."""
    if sys.stdout is None or sys.stderr is None:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        log = open(DATA_DIR / "kairos.log", "a", encoding="utf-8", buffering=1)
        sys.stdout = sys.stderr = log


def main() -> None:
    _log_to_file_if_windowless()
    ap = argparse.ArgumentParser()
    ap.add_argument("--demo", action="store_true", help="aggiunge il feed simulato")
    ap.add_argument("--no-window", action="store_true")
    ap.add_argument("--port", type=int)
    args = ap.parse_args()
    cfg = load_config()
    port = args.port or cfg.get("port", 8765)
    app = create_app(cfg, args.demo or os.environ.get("KAIROS_DEMO") == "1")
    import uvicorn

    url = f"http://{cfg.get('host', '127.0.0.1')}:{port}"
    print(f"Kairos in esecuzione su {url}")
    if cfg.get("open_window", True) and not args.no_window:
        asyncio.get_event_loop_policy()
        import threading

        threading.Timer(1.2, open_window, args=(url,)).start()
    uvicorn.run(app, host=cfg.get("host", "127.0.0.1"), port=port, log_level="warning")


if __name__ == "__main__":
    main()
