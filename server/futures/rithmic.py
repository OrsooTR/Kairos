"""Rithmic (R|Protocol API su WebSocket, tramite la libreria async_rithmic): la connessione della maggior parte delle
prop (Apex, MyFundedFutures, Bulenox, TradeDay e altre) e di molti broker. Dati con book completo e ordini.

Rithmic accetta solo applicazioni con un nome registrato: se l'accesso viene rifiutato per il nome dell'app,
serve il nome assegnato da Rithmic dopo il loro test di conformita' (campo "Nome app")."""
from __future__ import annotations

import asyncio
import time
from datetime import datetime, timedelta, timezone

from .base import Connector, OrderError
from .model import Account, Contract, front_months, make_contract, split_symbol

GATEWAYS = [["rprotocol.rithmic.com:443", "Rithmic 01 (produzione, prop e broker)"], ["rituz00100.rithmic.com:443", "Rithmic Test"]]
PROP_SYSTEMS = ("APEX", "TOPSTEP", "BULENOX", "TRADEDAY", "MYFUNDED", "MFF", "EARN2TRADE", "TAKEPROFIT", "LUCID", "ELITE", "FUNDED", "PROP", "TPT")


class Rithmic(Connector):
    kind = "rithmic"
    label = "Rithmic"
    native_types = {"market", "limit", "stop", "stoplimit", "mit", "lit"}
    pushes_positions = False

    @staticmethod
    def info() -> dict:
        return {"label": "Rithmic", "desc": "Apex, MyFundedFutures, Bulenox, TradeDay e le altre prop e broker su Rithmic. Book completo e ordini.",
                "fields": [{"k": "user", "l": "Utente Rithmic"}, {"k": "password", "l": "Password", "secret": True},
                           {"k": "system", "l": "Sistema Rithmic", "def": "Rithmic Paper Trading"},
                           {"k": "gateway", "l": "Gateway", "opts": GATEWAYS, "def": GATEWAYS[0][0]},
                           {"k": "app_name", "l": "Nome app registrato su Rithmic", "def": "Kairos", "adv": True},
                           {"k": "app_version", "l": "Versione app", "def": "1.0", "adv": True}],
                "note": "Usa le credenziali Rithmic che ti ha dato la prop o il broker (le stesse di R|Trader). Il nome del sistema lo trovi in R|Trader Pro; se sbagli, Kairos ti elenca quelli disponibili."}

    def __init__(self, mgr, cid, cfg):
        super().__init__(mgr, cid, cfg)
        self.label = cfg.get("label") or f"Rithmic · {cfg.get('system', '')}"
        self.client = None
        self.subs: set[str] = set()
        self.book_tmp: dict[str, dict] = {}
        self.by_sym: dict[str, str] = {}
        self.acc_native: dict[str, str] = {}

    async def connect(self) -> None:
        try:
            from async_rithmic import RithmicClient
            from async_rithmic.enums import OrderPlacement
        except ImportError:
            raise OrderError("manca il pacchetto async_rithmic: aggiorna Kairos dal launcher")
        self.state = "connecting"
        self.client = RithmicClient(user=self.cfg.get("user", ""), password=self.cfg.get("password", ""), system_name=self.cfg.get("system", ""),
                                    app_name=self.cfg.get("app_name") or "Kairos", app_version=self.cfg.get("app_version") or "1.0",
                                    url=self.cfg.get("gateway") or GATEWAYS[0][0], manual_or_auto=OrderPlacement.MANUAL)
        cl = self.client
        cl.on_tick += self._on_tick
        cl.on_order_book += self._on_book
        cl.on_exchange_order_notification += self._on_exch
        cl.on_rithmic_order_notification += self._on_rith
        cl.on_account_pnl_update += self._on_acc_pnl
        cl.on_instrument_pnl_update += self._on_inst_pnl
        cl.on_unexpected_disconnected += self._on_lost
        cl.on_connected += self._on_connected
        try:
            await cl.connect()
        except Exception as exc:
            msg = str(exc)
            if "SYSTEM_NAME" in msg or "system" in msg.lower():
                raise OrderError(f"nome del sistema non valido. Sistemi disponibili su questo gateway: {msg.split(':', 1)[-1].strip()}")
            if "permission" in msg.lower() or "app" in msg.lower():
                raise OrderError(f"Rithmic ha rifiutato l'accesso ({msg}). Se il problema e' il nome dell'app serve quello registrato su Rithmic.")
            raise OrderError(f"accesso Rithmic non riuscito: {msg}")
        accs = await cl.list_accounts()
        sysname = (self.cfg.get("system") or "").upper()
        for a in accs:
            aid = getattr(a, "account_id", "")
            name = getattr(a, "account_name", "") or aid
            up = (aid + " " + name).upper()
            if any(s in sysname for s in ("PAPER", "TEST", "DEMO", "SIM")):
                kind = "sim"
            elif up.startswith("PA") or "FUNDED" in up or "PA-" in up:
                kind = "funded"
            elif any(s in sysname for s in PROP_SYSTEMS):
                kind = "eval"
            else:
                kind = "live"
            self.acc_native[f"{self.id}:{aid}"] = aid
            self.mgr.account(Account(id=f"{self.id}:{aid}", conn=self.id, native=aid, name=name, kind=kind, currency=getattr(a, "account_currency", "USD") or "USD"))
        try:
            await cl.subscribe_to_pnl_updates()
        except Exception:
            pass
        self.state = "live"

    async def close(self) -> None:
        if self.client:
            try:
                await self.client.disconnect()
            except Exception:
                pass
        await super().close()

    async def _on_lost(self, *a):
        self.state, self.message = "error", "connessione Rithmic persa: riconnessione automatica in corso"

    async def _on_connected(self, plant):
        if plant == "ticker":
            self.state, self.message = "live", ""
            for key in list(self.subs):
                c = self.mgr.contracts.get(key)
                if c:
                    await self._sub(c)

    # ---------------------------------------------------------- contratti e dati
    def _make(self, sym: str, exch: str, name: str = "") -> Contract:
        c = make_contract(sym, self.id, native=(sym, exch), name=name, exchange=exch)
        self.by_sym[sym] = c.key
        return c

    async def search(self, q: str) -> list[Contract]:
        q = (q or "NQ").upper().strip()
        out = []
        sp = split_symbol(q)
        if sp:
            from .model import SPECS
            out.append(self._make(q, SPECS.get(sp[0], ("", "CME"))[1]))
            return out
        try:
            res = await self.client.search_symbols(q)
            for r in res[:40]:
                if getattr(r, "instrument_type", "") and "Future" not in str(r.instrument_type) and "future" not in str(r.instrument_type).lower():
                    continue
                if split_symbol(r.symbol):
                    out.append(self._make(r.symbol, r.exchange, getattr(r, "symbol_name", "")))
        except Exception:
            pass
        if not out:
            from .model import SPECS
            for s in front_months(q, 3):
                out.append(self._make(s, SPECS.get(q, ("", "CME"))[1]))
        return out

    async def _sub(self, c: Contract) -> None:
        from async_rithmic.enums import DataType
        sym, ex = c.native
        await self.client.subscribe_to_market_data(sym, ex, DataType.LAST_TRADE | DataType.BBO | DataType.ORDER_BOOK)

    async def subscribe(self, c: Contract) -> None:
        self.subs.add(c.key)
        self.by_sym[c.native[0]] = c.key
        await self._sub(c)

    async def unsubscribe(self, c: Contract) -> None:
        from async_rithmic.enums import DataType
        self.subs.discard(c.key)
        try:
            await self.client.unsubscribe_from_market_data(c.native[0], c.native[1], DataType.LAST_TRADE | DataType.BBO | DataType.ORDER_BOOK)
        except Exception:
            pass

    async def _on_tick(self, d: dict) -> None:
        key = self.by_sym.get(d.get("symbol", ""))
        if not key:
            return
        dt = d.get("datetime")
        t = dt.timestamp() * 1000 if dt else time.time() * 1000
        self.mark(t)
        from async_rithmic.enums import DataType
        if d.get("data_type") == DataType.LAST_TRADE:
            if d.get("is_snapshot") or not d.get("trade_size"):
                return
            agg = d.get("aggressor")
            self.mgr.md_trade(key, t, float(d["trade_price"]), float(d["trade_size"]), 1 if agg == 1 else -1 if agg == 2 else 0)
        else:
            self.mgr.md_quote(key, t, d.get("bid_price"), d.get("ask_price"), d.get("bid_size"), d.get("ask_size"))

    async def _on_book(self, r) -> None:
        key = self.by_sym.get(getattr(r, "symbol", ""))
        if not key:
            return
        ut = getattr(r, "update_type", 0)
        bids = list(zip(r.bid_price, r.bid_size)) if hasattr(r, "bid_price") else []
        asks = list(zip(r.ask_price, r.ask_size)) if hasattr(r, "ask_price") else []
        if ut == 1:                                      # CLEAR_ORDER_BOOK
            self.mgr.md_book_clear(key)
        elif ut in (3, 4, 5, 6):                         # immagine completa in uno o piu' messaggi
            tmp = self.book_tmp.setdefault(key, {"b": [], "a": []})
            if ut in (3, 4):
                tmp["b"], tmp["a"] = [], []
            tmp["b"] += bids
            tmp["a"] += asks
            if ut in (3, 6):
                self.mgr.md_book(key, 1, tmp["b"], replace=True)
                self.mgr.md_book(key, -1, tmp["a"], replace=True)
                self.book_tmp.pop(key, None)
        else:                                            # SOLO: livelli cambiati (quantita' 0 = livello tolto)
            if bids:
                self.mgr.md_book(key, 1, bids)
            if asks:
                self.mgr.md_book(key, -1, asks)

    async def bars(self, c: Contract, tf: int, limit: int, end: int | None) -> list[dict] | None:
        from async_rithmic.enums import TimeBarType
        if tf >= 86400:
            bt, per = TimeBarType.DAILY_BAR, max(1, tf // 86400)
        elif tf >= 60:
            bt, per = TimeBarType.MINUTE_BAR, tf // 60
        else:
            bt, per = TimeBarType.SECOND_BAR, tf
        t1 = datetime.fromtimestamp((end or time.time() * 1000) / 1000, timezone.utc)
        t0 = t1 - timedelta(seconds=tf * limit * (2.5 if tf < 86400 else 1.6))
        rows = await self.client.get_historical_time_bars(c.native[0], c.native[1], t0, t1, bt, per)
        out = []
        for r in rows or []:
            dtv = r.get("bar_end_datetime") or r.get("datetime")
            if not dtv:
                continue
            t = int(dtv.timestamp() * 1000) - tf * 1000 if r.get("bar_end_datetime") else int(dtv.timestamp() * 1000)
            out.append({"t": t, "o": r["open_price"], "h": r["high_price"], "l": r["low_price"], "c": r["close_price"], "v": float(r.get("volume") or 0),
                        "d": float(r.get("ask_volume") or 0) - float(r.get("bid_volume") or 0)})
        return sorted(out, key=lambda x: x["t"])[-limit:]

    # ---------------------------------------------------------- ordini
    async def place(self, o, c, acc) -> None:
        from async_rithmic.enums import OrderDuration, OrderType, TransactionType
        ot = {"market": OrderType.MARKET, "limit": OrderType.LIMIT, "stop": OrderType.STOP_MARKET, "stoplimit": OrderType.STOP_LIMIT,
              "mit": OrderType.MARKET_IF_TOUCHED, "lit": OrderType.LIMIT_IF_TOUCHED}[o.type]
        kw = {"account_id": acc.native, "duration": OrderDuration.GTC if o.tif == "gtc" else OrderDuration.DAY}
        if o.type in ("limit", "stoplimit", "lit"):
            kw["price"] = o.price
        if o.type in ("stop", "stoplimit", "mit", "lit"):
            kw["trigger_price"] = o.stop
        try:
            await self.client.submit_order(o.id, c.native[0], c.native[1], o.qty, TransactionType.BUY if o.side > 0 else TransactionType.SELL, ot, **kw)
        except Exception as exc:
            raise OrderError(str(exc))
        # il basket_id arriva con le notifiche: fino ad allora vale il tag di Kairos
        self.mgr.by_native.setdefault((self.id, o.id), o.id)
        if o.native is None:          # l'id del broker puo' essere gia' arrivato con le notifiche
            o.native = o.id

    async def cancel(self, o, c, acc) -> None:
        kw = {"account_id": acc.native}
        if o.native and o.native != o.id:
            kw["basket_id"] = o.native
        else:
            kw["order_id"] = o.id
        try:
            await self.client.cancel_order(**kw)
        except Exception as exc:
            raise OrderError(str(exc))

    async def modify(self, o, c, acc, qty, price, stop) -> None:
        kw = {"account_id": acc.native, "qty": qty}
        if o.native and o.native != o.id:
            kw["basket_id"] = o.native
        else:
            kw["order_id"] = o.id
        if o.type in ("limit", "stoplimit", "lit") and price is not None:
            kw["price"] = price
        if o.type in ("stop", "stoplimit", "mit", "lit") and stop is not None:
            kw["trigger_price"] = stop
        try:
            await self.client.modify_order(**kw)
        except Exception as exc:
            raise OrderError(str(exc))

    async def flatten(self, acc, c) -> bool:
        await self.client.exit_position(account_id=acc.native, symbol=c.native[0], exchange=c.native[1])
        return True

    async def _on_rith(self, r) -> None:
        d = r if isinstance(r, dict) else {f: getattr(r, f, None) for f in ("user_tag", "basket_id", "status", "completion_reason", "text", "total_fill_size", "avg_fill_price", "quantity")}
        tag, bid = d.get("user_tag"), d.get("basket_id")
        if tag in self.mgr.orders and bid and self.mgr.orders[tag].native != bid:
            self.mgr.bind_native(self.id, bid, tag)
        status = (d.get("status") or "").lower()
        reason = (d.get("completion_reason") or "").lower()
        st = None
        if status == "open":
            st = "working"
        elif status == "complete":
            st = "filled" if "fill" in reason else "rejected" if "reject" in reason else "cancelled"
        elif "reject" in status:
            st = "rejected"
        native = bid or tag
        if native:
            self.mgr.order_update(self.id, native, status=st, filled=d.get("total_fill_size"), avg=d.get("avg_fill_price"),
                                  reason=d.get("text") or "" if st == "rejected" else "")

    async def _on_exch(self, r) -> None:
        d = r if isinstance(r, dict) else {f: getattr(r, f, None) for f in ("user_tag", "basket_id", "notify_type", "fill_price", "fill_size", "fill_id", "text",
                                                                           "total_fill_size", "avg_fill_price", "account_id", "symbol", "transaction_type")}
        tag, bid = d.get("user_tag"), d.get("basket_id")
        if tag in self.mgr.orders and bid and self.mgr.orders[tag].native != bid:
            self.mgr.bind_native(self.id, bid, tag)
        nt = d.get("notify_type")
        native = bid or tag
        if nt == 5 and d.get("fill_size"):     # FILL
            self.mgr.fill(self.id, native, int(d["fill_size"]), float(d.get("fill_price") or 0), time.time() * 1000, d.get("fill_id"))
            self.mgr.order_update(self.id, native, status="filled" if not d.get("total_unfilled_size") else "partial", filled=d.get("total_fill_size"),
                                  avg=d.get("avg_fill_price"))
        elif nt == 6:
            self.mgr.order_update(self.id, native, status="rejected", reason=d.get("text") or "rifiutato dall'exchange")
        elif nt == 3:
            self.mgr.order_update(self.id, native, status="cancelled")

    async def _on_acc_pnl(self, d) -> None:
        aid = d.get("account_id") if isinstance(d, dict) else getattr(d, "account_id", None)
        acc = self.mgr.accounts.get(f"{self.id}:{aid}")
        if acc is None:
            return
        g = (lambda k: d.get(k)) if isinstance(d, dict) else (lambda k: getattr(d, k, None))
        try:
            acc.balance = float(g("account_balance") or acc.balance)
            acc.upl = float(g("open_position_pnl") or 0)
            acc.rpl = float(g("closed_position_pnl") or acc.rpl)
        except (TypeError, ValueError):
            pass
        self.mgr.dirty = True

    async def _on_inst_pnl(self, d) -> None:
        g = (lambda k: d.get(k)) if isinstance(d, dict) else (lambda k: getattr(d, k, None))
        key = self.by_sym.get(g("symbol") or "")
        aid = g("account_id")
        if not key or not aid:
            return
        try:
            qty = int(float(g("net_quantity") or 0))
            avg = float(g("avg_open_fill_price") or 0)
        except (TypeError, ValueError):
            return
        self.mgr.position(self.id, f"{self.id}:{aid}", key, qty, avg)
