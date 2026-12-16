"""Kairos Futures: connessioni ai feed e ai broker, contratti, book, ordini, posizioni, rischio.

Il gestore e' l'unica fonte di verita' per l'interfaccia: i connettori traducono i rispettivi protocolli e
chiamano i metodi md_*, order_update, fill, position, account; il gestore tiene book locali, posizioni e P&L,
gestisce gli ordini che il broker non offre (MIT, LIT, trailing locale, iceberg, bracket con piu' target,
break-even e trailing dello stop) e spinge lo stato all'interfaccia.
"""
from __future__ import annotations

import asyncio
import math
import time
from collections import deque
from dataclasses import dataclass, field

from ..secure import seal, unseal
from .base import Connector, OrderError
from .model import LIVE_KINDS, ORDER_TYPES, Account, Contract, Fill, Order, Position, make_contract, new_id

SIM_ACC = "sim:KAIROS-SIM"


@dataclass
class Bracket:
    entry: str                       # id ordine d'ingresso
    account: str
    key: str
    side: int
    tpl: dict                        # template ATM
    filled: int = 0
    avg: float = 0.0
    sl: str | None = None
    tps: list = field(default_factory=list)   # [(order_id, qty, ticks)]
    be_done: bool = False
    trail_on: bool = False
    last_mod: float = 0.0
    done: bool = False
    skip: int = 0                    # contratti dell'ingresso che chiudono una posizione opposta: niente stop/target per loro
    seen: int = 0                    # quantita' d'ingresso gia' considerata


def _round(p: float | None, tick: float) -> float | None:
    if p is None or not tick:
        return p
    return round(round(p / tick) * tick, 10)


class FuturesManager:
    def __init__(self, core, cfg: dict, save_cfg):
        self.core = core
        self.hub = core.hub
        self.cfg = cfg                    # sezione "futures" della configurazione (modificata e salvata qui)
        self.save_cfg = save_cfg
        self.conns: dict[str, Connector] = {}
        self.contracts: dict[str, Contract] = {}
        self.accounts: dict[str, Account] = {}
        self.orders: dict[str, Order] = {}
        self.by_native: dict[tuple[str, str], str] = {}
        self.positions: dict[tuple[str, str], Position] = {}
        self.fills: deque[Fill] = deque(maxlen=500)
        self.fill_ids: set = set()
        self.books: dict[str, dict] = {}
        self.last: dict[str, dict] = {}
        self.brackets: dict[str, Bracket] = {}
        self.subscribed: set[str] = set()
        self.extra_watch: dict[str, float] = {}     # contratti seguiti dal server (DOM, heatmap, posizioni)
        self.dirty = True
        self.events: deque = deque(maxlen=200)        # messaggi per l'interfaccia (rifiuti, riconnessioni...)
        self.hm_engines: dict[str, object] = {}
        self.sim_queue: dict[str, float] = {}         # posizione in coda stimata degli ordini limite simulati
        self._mod_t: dict[str, float] = {}
        self._loop_started = False

    # ================================================================ configurazione e connessioni
    @property
    def allow_live(self) -> bool:
        return bool(self.cfg.get("allow_live", False))

    def kinds(self) -> dict:
        from .registry import CONNECTORS, PENDING, PROPS
        return {"kinds": [{"kind": k, **v.info()} for k, v in CONNECTORS.items() if k != "demo" or self.core_demo()],
                "props": PROPS, "pending": PENDING}

    def core_demo(self) -> bool:
        return "demo" in self.core.feeds

    def saved(self) -> list[dict]:
        out = []
        for c in self.cfg.get("connections", []):
            p = unseal(c.get("secret", ""))
            pub = {k: v for k, v in p.items() if k not in ("password", "api_key", "secret", "sec")}
            out.append({"id": c["id"], "kind": c["kind"], "label": c.get("label", ""), "auto": c.get("auto", True), "params": pub,
                        "state": self.conns[c["id"]].state if c["id"] in self.conns else "off"})
        return out

    async def add(self, kind: str, params: dict, label: str = "", auto: bool = True) -> dict:
        from .registry import CONNECTORS
        if kind not in CONNECTORS or (kind == "demo" and not self.core_demo()):
            raise OrderError(f"tipo di connessione sconosciuto: {kind}")
        cid = f"{kind}{len(self.cfg.get('connections', [])) + 1}"
        while any(c["id"] == cid for c in self.cfg.get("connections", [])):
            cid += "x"
        conn = CONNECTORS[kind](self, cid, {**params, "label": label})
        self.conns[cid] = conn          # registrata subito: conti e ordini arrivano gia' durante l'accesso
        try:
            await asyncio.wait_for(conn.connect(), timeout=float(params.get("timeout", 25)))
        except BaseException as exc:
            await self._drop(cid)
            if isinstance(exc, asyncio.TimeoutError):
                raise OrderError("il server non ha risposto entro il tempo limite: controlla indirizzo, rete e credenziali")
            if isinstance(exc, OrderError):
                raise
            if isinstance(exc, asyncio.CancelledError):
                raise
            raise OrderError(f"{type(exc).__name__}: {exc}")
        self.cfg.setdefault("connections", []).append({"id": cid, "kind": kind, "label": label or conn.label, "auto": auto, "secret": seal(params)})
        self.save_cfg()
        self.note(f"{conn.label}: collegato", "ok")
        self.dirty = True
        return conn.status()

    async def _drop(self, cid: str) -> None:
        c = self.conns.pop(cid, None)
        if c:
            try:
                await c.close()
            except Exception:
                pass
        for k in [k for k, a in self.accounts.items() if a.conn == cid]:
            self.accounts.pop(k, None)
        for k in [k for k, ct in self.contracts.items() if ct.conn == cid]:
            self.contracts.pop(k, None)
            self.subscribed.discard(k)
        for k in [k for k, o in self.orders.items() if o.account.split(":", 1)[0] == cid and not o.live]:
            self.orders.pop(k, None)
        self.dirty = True

    async def remove(self, cid: str) -> None:
        await self._drop(cid)
        self.cfg["connections"] = [x for x in self.cfg.get("connections", []) if x["id"] != cid]
        self.save_cfg()

    async def reconnect(self, cid: str) -> dict:
        entry = next((c for c in self.cfg.get("connections", []) if c["id"] == cid), None)
        if not entry:
            raise OrderError("connessione non trovata")
        from .registry import CONNECTORS
        old = self.conns.pop(cid, None)
        if old:
            await old.close()
        conn = CONNECTORS[entry["kind"]](self, cid, {**unseal(entry.get("secret", "")), "label": entry.get("label", "")})
        self.conns[cid] = conn
        try:
            await asyncio.wait_for(conn.connect(), timeout=30)
        except Exception as exc:
            conn.state, conn.message = "error", str(exc) or type(exc).__name__
        # i contratti seguiti vanno risottoscritti sulla nuova sessione
        for key in list(self.subscribed):
            ct = self.contracts.get(key)
            if ct and ct.conn == cid:
                self.subscribed.discard(key)
        self.dirty = True
        return conn.status()

    async def start(self) -> None:
        """Avvio di Kairos: ricollega le connessioni salvate con 'auto'."""
        for entry in list(self.cfg.get("connections", [])):
            if not entry.get("auto", True):
                continue
            try:
                await self.reconnect(entry["id"])
            except Exception as exc:
                self.note(f"{entry.get('label') or entry['kind']}: {exc}", "err")
        if not self._loop_started:
            self._loop_started = True
            asyncio.create_task(self.run())

    def note(self, text: str, level: str = "") -> None:
        self.events.append({"t": time.time() * 1000, "text": text, "level": level})
        self.dirty = True

    def connected(self) -> list[Connector]:
        return [c for c in self.conns.values() if c.state == "live"]

    # ================================================================ contratti
    def add_contract(self, c: Contract) -> Contract:
        old = self.contracts.get(c.key)
        # a parita' di simbolo preferisco la connessione con il book
        if old and old.conn != c.conn and old.depth and not c.depth:
            return old
        self.contracts[c.key] = c
        if c.conn in self.conns:
            self.conns[c.conn].contracts[c.sym] = c
        return c

    async def search(self, q: str) -> list[dict]:
        out: dict[str, dict] = {}
        q = q.strip()
        for conn in self.connected():
            try:
                res = await asyncio.wait_for(conn.search(q), timeout=8)
            except Exception as exc:
                self.note(f"{conn.label}: ricerca non riuscita ({exc})", "err")
                continue
            for c in res:
                self.add_contract(c)
                if c.key not in out:
                    d = c.info()
                    d["src"] = conn.cfg.get("label") or conn.label
                    out[c.key] = d
        return list(out.values())[:80]

    async def contract(self, key: str) -> Contract | None:
        c = self.contracts.get(key)
        if c:
            return c
        sym = key.split(":", 1)[1] if ":" in key else key
        for conn in self.connected():
            try:
                c = await asyncio.wait_for(conn.resolve(sym), timeout=8)
            except Exception:
                c = None
            if c:
                return self.add_contract(c)
        return None

    def watch(self, key: str) -> None:
        self.extra_watch[key] = time.time()

    async def sync_subs(self) -> None:
        want = {f"fut:{s}" for s in self.hub.wanted("fut")}
        now = time.time()
        want |= {k for k, t in self.extra_watch.items() if now - t < 120}
        want |= {k for k, e in self.hm_engines.items() if e.subs or e.always or now - e.used < 120}
        want |= {p.key for p in self.positions.values() if p.qty}
        want |= {o.key for o in self.orders.values() if o.live}
        for key in want - self.subscribed:
            c = await self.contract(key)
            conn = self.conns.get(c.conn) if c else None
            if not c or not conn or conn.state != "live":
                continue
            try:
                await conn.subscribe(c)
                self.subscribed.add(key)
            except Exception as exc:
                self.note(f"{c.sym}: sottoscrizione non riuscita ({exc})", "err")
        for key in self.subscribed - want:
            c = self.contracts.get(key)
            conn = self.conns.get(c.conn) if c else None
            if conn:
                try:
                    await conn.unsubscribe(c)
                except Exception:
                    pass
            self.subscribed.discard(key)

    # ================================================================ dati di mercato (chiamati dai connettori)
    def md_quote(self, key: str, t: float, bid: float | None, ask: float | None, bsz: float | None = None, asz: float | None = None) -> None:
        L = self.last.setdefault(key, {"bid": math.nan, "ask": math.nan, "last": math.nan, "t": 0, "bsz": 0, "asz": 0, "vol": 0.0})
        if bid is not None and bid > 0:
            L["bid"] = bid
        if ask is not None and ask > 0:
            L["ask"] = ask
        if bsz is not None:
            L["bsz"] = bsz
        if asz is not None:
            L["asz"] = asz
        L["t"] = t
        if not math.isnan(L["bid"]) and not math.isnan(L["ask"]):
            self.hub.quote(key, int(t), L["bid"], L["ask"])
        self._on_price(key)

    def md_trade(self, key: str, t: float, p: float, q: float, side: int) -> None:
        """side +1 acquisto aggressivo (al prezzo ask), -1 vendita (al bid), 0 sconosciuto."""
        L = self.last.setdefault(key, {"bid": math.nan, "ask": math.nan, "last": math.nan, "t": 0, "bsz": 0, "asz": 0, "vol": 0.0})
        if not side:
            side = 1 if not math.isnan(L["ask"]) and p >= L["ask"] else -1 if not math.isnan(L["bid"]) and p <= L["bid"] else (1 if p >= L["last"] else -1)
        L["last"], L["t"] = p, t
        L["vol"] += q
        self.hub.trade(key, int(t), p, q, side)
        eng = self.hm_engines.get(key)
        if eng is not None:
            eng._trade(t, p, q, side)
        self._sim_trade(key, p, q)
        self._on_price(key)

    def md_book(self, key: str, side: int, levels: list, replace: bool = False) -> None:
        """Livelli del book: side 1 bid, -1 ask; replace = il lato completo (snapshot) invece di aggiornamenti."""
        b = self.books.setdefault(key, {"b": {}, "a": {}, "t": 0, "dirty": False})
        book = b["b"] if side > 0 else b["a"]
        eng = self.hm_engines.get(key)
        if replace:
            new = {float(p): float(q) for p, q in levels if q and q > 0}
            if eng is not None:
                for p in set(book) - set(new):
                    eng._upd(side, p, 0.0)
                for p, q in new.items():
                    if book.get(p) != q:
                        eng._upd(side, p, q)
            book.clear()
            book.update(new)
        else:
            for p, q in levels:
                p = float(p)
                if q and q > 0:
                    book[p] = float(q)
                else:
                    book.pop(p, None)
                if eng is not None:
                    eng._upd(side, p, float(q or 0))
        b["t"] = time.time() * 1000
        b["dirty"] = True
        if eng is not None and not eng.synced and b["b"] and b["a"]:
            eng._snapshot(list(b["b"].items()), list(b["a"].items()))

    def md_book_clear(self, key: str) -> None:
        b = self.books.get(key)
        if b:
            b["b"].clear(); b["a"].clear(); b["dirty"] = True

    def _push_books(self) -> None:
        for key, b in self.books.items():
            if not b["dirty"]:
                continue
            b["dirty"] = False
            bids = sorted(b["b"].items(), key=lambda x: -x[0])[:40]
            asks = sorted(b["a"].items(), key=lambda x: x[0])[:40]
            self.hub.book(key, int(b["t"]), [[p, q] for p, q in bids], [[p, q] for p, q in asks])
            L = self.last.get(key)
            if bids and asks and L is not None and (math.isnan(L["bid"]) or math.isnan(L["ask"])):
                self.md_quote(key, b["t"], bids[0][0], asks[0][0], bids[0][1], asks[0][1])

    def fx_hook(self, sym: str) -> None:
        """La heatmap ha chiesto la sorgente fx:SIMBOLO: seguo il contratto e collego il suo book al motore."""
        key = f"fut:{sym}"
        self.watch(key)
        if key in self.contracts:
            self.heat_engine(key)
        else:
            async def later():
                if await self.contract(key):
                    self.heat_engine(key)
            asyncio.create_task(later())

    def heat_engine(self, key: str):
        """Motore heatmap alimentato dal book di livello 2 del feed futures (fx:SIMBOLO)."""
        eng = self.hm_engines.get(key)
        if eng is not None:
            return eng
        c = self.contracts.get(key)
        hm = getattr(self.core, "heatmap", None)
        if hm is None or c is None:
            return None
        eng = hm.external(c.sym, c.tick)
        self.hm_engines[key] = eng
        b = self.books.get(key)
        if b and b["b"] and b["a"]:
            eng._snapshot(list(b["b"].items()), list(b["a"].items()))
        return eng

    # ================================================================ conti, ordini, posizioni (dai connettori)
    def account(self, a: Account) -> None:
        over = self.cfg.get("account_kind", {}).get(a.id)
        if over:
            a.kind = over
        self.accounts[a.id] = a
        self.dirty = True

    def order_update(self, conn: str, native, status: str | None = None, filled: int | None = None, avg: float | None = None, reason: str = "",
                     price: float | None = None, stop: float | None = None, qty: int | None = None, account: str | None = None,
                     key: str | None = None, side: int | None = None, otype: str | None = None) -> Order | None:
        oid = self.by_native.get((conn, str(native)))
        o = self.orders.get(oid) if oid else None
        if o is None:
            # ordine nato fuori da Kairos (altra piattaforma o telefono): lo mostro comunque
            if account is None or key is None or side is None:
                return None
            o = Order(id=new_id(), account=account, key=key, side=side, qty=qty or 0, type=otype or "limit", price=price, stop=stop,
                      native=native, status=status or "working", tag="esterno")
            self.orders[o.id] = o
            self.by_native[(conn, str(native))] = o.id
        prev_filled = o.filled
        if status:
            o.status = status
            if status in ("working", "partial") and o.t_ack is None:
                o.t_ack = time.time() * 1000
        if filled is not None:
            o.filled = int(filled)
        if avg:
            o.avg = float(avg)
        if price is not None:
            o.price = price
        if stop is not None:
            o.stop = stop
        if qty:
            o.qty = int(qty)
        if reason:
            o.reason = reason
        if o.status == "filled" and o.t_fill is None:
            o.t_fill = time.time() * 1000
        if o.status == "rejected":
            self.note(f"Ordine rifiutato: {reason or 'motivo non indicato'}", "err")
        self.dirty = True
        if o.filled > prev_filled:
            self._after_fill(o, o.filled - prev_filled, o.avg)
        if o.status in ("cancelled", "rejected") and o.parent:
            self._child_gone(o)
        return o

    def bind_native(self, conn: str, native, oid: str) -> None:
        """Collega l'id del broker all'ordine di Kairos. Se gli eventi del broker sono arrivati prima della risposta
        all'invio (succede con gli stream veloci), l'ordine 'esterno' creato nel frattempo viene fuso in quello vero."""
        if native is None:
            return
        k = (conn, str(native))
        prev = self.by_native.get(k)
        self.by_native[k] = oid
        o = self.orders.get(oid)
        if o is None:
            return
        o.native = native
        if prev and prev != oid:
            ext = self.orders.get(prev)
            if ext is not None and ext.tag == "esterno":
                self.orders.pop(prev, None)
                for f in self.fills:
                    if f.order == prev:
                        f.order = oid
                if ext.status:
                    o.status = ext.status
                o.reason = ext.reason or o.reason
                if ext.t_ack and not o.t_ack:
                    o.t_ack = ext.t_ack
                if ext.filled > o.filled:
                    dq = ext.filled - o.filled
                    o.filled, o.avg = ext.filled, ext.avg
                    if o.status == "filled" and o.t_fill is None:
                        o.t_fill = time.time() * 1000
                    self._after_fill(o, dq, o.avg)
                self.dirty = True

    def fill(self, conn: str, native_order, qty: int, price: float, t: float | None = None, fill_id: str | None = None,
             commission: float = 0.0) -> None:
        fid = f"{conn}:{fill_id}" if fill_id else None
        if fid and fid in self.fill_ids:
            return
        if fid:
            self.fill_ids.add(fid)
        oid = self.by_native.get((conn, str(native_order)))
        o = self.orders.get(oid) if oid else None
        if o is None:
            return
        f = Fill(id=fid or new_id(), account=o.account, key=o.key, order=o.id, side=o.side, qty=int(qty), price=float(price), t=t or time.time() * 1000,
                 commission=commission)
        self.fills.append(f)
        conn_obj = self.conns.get(conn)
        if not getattr(conn_obj, "pushes_positions", False):
            self._apply_fill_to_position(f)
        self.dirty = True

    def _apply_fill_to_position(self, f: Fill) -> None:
        pos = self.positions.setdefault((f.account, f.key), Position(account=f.account, key=f.key))
        c = self.contracts.get(f.key)
        pv = c.point_value if c else 1.0
        q = f.qty * f.side
        if pos.qty == 0 or (pos.qty > 0) == (q > 0):
            tot = pos.qty + q
            pos.avg = (pos.avg * abs(pos.qty) + f.price * abs(q)) / abs(tot) if tot else 0.0
            pos.qty = tot
        else:
            closing = min(abs(q), abs(pos.qty))
            pnl = (f.price - pos.avg) * closing * (1 if pos.qty > 0 else -1) * pv
            pos.rpl += pnl
            f.pnl = pnl
            acc = self.accounts.get(f.account)
            if acc and acc.conn == "sim":
                acc.rpl += pnl
                acc.balance += pnl - f.commission
            rest = abs(q) - closing
            pos.qty += int(math.copysign(closing, q))
            if rest:
                pos.qty = int(math.copysign(rest, q))
                pos.avg = f.price
            elif pos.qty == 0:
                pos.avg = 0.0
        pos.t = f.t

    def position(self, conn: str, account: str, key: str, qty: int, avg: float, rpl: float | None = None) -> None:
        """Posizione autorevole inviata dal broker."""
        pos = self.positions.setdefault((account, key), Position(account=account, key=key))
        pos.qty, pos.avg = int(qty), float(avg or 0)
        if rpl is not None:
            pos.rpl = rpl
        pos.t = time.time() * 1000
        self.dirty = True
        # bracket aperti su una posizione chiusa altrove: si chiudono
        if pos.qty == 0:
            for br in self.brackets.values():
                if not br.done and br.account == account and br.key == key and br.filled:
                    asyncio.create_task(self._close_bracket(br, "posizione chiusa"))

    # ================================================================ invio ordini
    def _check_account(self, acc: Account | None) -> Account:
        if acc is None:
            raise OrderError("conto non trovato")
        if not acc.can_trade:
            raise OrderError(f"il conto {acc.name} non e' abilitato a operare")
        if acc.kind in LIVE_KINDS and not self.allow_live:
            raise OrderError(f"{acc.name} e' un conto reale/funded: gli ordini sono bloccati finche' non accendi 'Ordini sui conti reali' nelle impostazioni di Kairos Futures")
        lim = float(self.cfg.get("daily_loss_limit", 0) or 0)
        if lim > 0:
            day_pl = sum(f.pnl or 0 for f in self.fills if f.account == acc.id and f.t > _day_start())
            if day_pl <= -lim:
                raise OrderError(f"limite di perdita giornaliera raggiunto ({day_pl:.0f} $ su {lim:.0f} $): nuovi ingressi bloccati")
        return acc

    async def place(self, req: dict, internal: bool = False) -> Order:
        acc = self.accounts.get(req.get("account", ""))
        key = req.get("key", "")
        c = await self.contract(key)
        if c is None:
            raise OrderError(f"contratto {key} non disponibile sulle connessioni attive")
        if not internal:
            self._check_account(acc)
        elif acc is None:
            raise OrderError("conto non trovato")
        side = int(req.get("side", 0))
        if side not in (1, -1):
            raise OrderError("lato non valido")
        qty = int(req.get("qty", 0))
        if qty < 1:
            raise OrderError("quantita' non valida")
        mx = int(self.cfg.get("max_qty", 50) or 50)
        if not internal and qty > mx:
            raise OrderError(f"quantita' {qty} oltre il massimo per ordine ({mx}); cambialo nelle impostazioni se serve")
        otype = req.get("type", "market")
        if otype not in ORDER_TYPES:
            raise OrderError(f"tipo d'ordine non valido: {otype}")
        for fld in ("price", "stop", "trail"):
            v = req.get(fld)
            if v is not None:
                try:
                    v = float(v)
                except (TypeError, ValueError):
                    raise OrderError(f"valore non valido per {fld}")
                if not math.isfinite(v) or (fld == "trail" and v <= 0):
                    raise OrderError(f"valore non valido per {fld}")
                req = {**req, fld: v}
        price = _round(req.get("price"), c.tick)
        stop = _round(req.get("stop"), c.tick)
        L = self.last.get(c.key, {})
        if otype in ("limit", "stoplimit", "lit") and not price:
            raise OrderError("serve il prezzo limite")
        if otype in ("stop", "stoplimit", "mit", "lit") and not stop:
            raise OrderError("serve il prezzo di attivazione")
        trail = req.get("trail")
        if otype == "trail":
            if not trail and stop and not math.isnan(L.get("last", math.nan)):
                trail = abs(L["last"] - stop)
            if not trail:
                raise OrderError("serve la distanza del trailing")
            trail = max(c.tick, _round(float(trail), c.tick))
            ref = L.get("last", math.nan)
            if math.isnan(ref):
                raise OrderError("prezzo non ancora disponibile per il trailing")
            stop = _round(ref + side * trail, c.tick)      # vendita: stop sotto il prezzo; acquisto: sopra
        # stop dalla parte sbagliata del mercato: verrebbe eseguito subito o rifiutato
        last = L.get("last", math.nan)
        if not internal and otype in ("stop", "stoplimit") and not math.isnan(last):
            if (side > 0 and stop <= last) or (side < 0 and stop >= last):
                raise OrderError(f"stop {'buy' if side > 0 else 'sell'} a {stop} e' gia' {'sotto' if side > 0 else 'sopra'} il prezzo ({last}): usa un limite")
        o = Order(id=new_id(), account=acc.id, key=c.key, side=side, qty=qty, type=otype, price=price, stop=stop, tif=req.get("tif", "day"),
                  trail=trail, show=int(req["show"]) if req.get("show") else None, parent=req.get("parent"), tag=req.get("tag", ""), oco=req.get("oco"))
        conn = self.conns.get(acc.conn) if acc.conn != "sim" else None
        native_types = conn.native_types if conn else {"market", "limit", "stop", "stoplimit"}
        o.synthetic = otype not in native_types or bool(o.show and o.show < qty)
        self.orders[o.id] = o
        if req.get("atm") and not internal:
            pos = self.positions.get((acc.id, c.key))
            opp = abs(pos.qty) if pos and pos.qty and (pos.qty > 0) != (side > 0) else 0
            if opp >= qty:
                self.note("ATM non applicato: l'ordine chiude (o riduce) la posizione aperta", "warn")
            else:
                self.brackets[o.id] = Bracket(entry=o.id, account=acc.id, key=c.key, side=side, tpl=req["atm"], skip=opp)
        self.dirty = True
        if o.synthetic:
            o.status = "working"
            o.t_ack = time.time() * 1000
            if o.show and o.type == "limit":
                await self._iceberg_next(o)
            else:
                self._on_price(c.key)   # MIT/LIT gia' toccato
            return o
        await self._send(o, c, acc)
        return o

    async def _send(self, o: Order, c: Contract, acc: Account) -> None:
        if acc.conn == "sim":
            self._sim_place(o)
            return
        conn = self.conns.get(acc.conn)
        if conn is None or conn.state != "live":
            o.status, o.reason = "rejected", "connessione del conto non attiva"
            self.note(f"{acc.name}: connessione non attiva, ordine non inviato", "err")
            raise OrderError(o.reason)
        try:
            await conn.place(o, c, acc)
        except OrderError as exc:
            o.status, o.reason = "rejected", str(exc)
            self.dirty = True
            raise
        except Exception as exc:
            # trasporto interrotto: l'ordine potrebbe essere arrivato. Lo segno e lascio decidere al broker.
            o.status, o.reason = "pending", f"conferma non ricevuta ({type(exc).__name__}): verifica sul conto"
            self.note(f"{c.sym}: conferma dell'ordine non ricevuta, controllo lo stato sul broker", "err")
            self.dirty = True
            raise OrderError(o.reason)
        if o.native is not None:
            self.bind_native(acc.conn, o.native, o.id)
        if o.status == "pending":
            o.status = "working"
        if o.t_ack is None:
            o.t_ack = time.time() * 1000
        self.dirty = True

    async def cancel(self, oid: str) -> None:
        o = self.orders.get(oid)
        if o is None or not o.live:
            return
        # figli di un ordine sintetico
        for ch in [x for x in self.orders.values() if x.parent == o.id and x.live and x.tag == "child"]:
            await self.cancel(ch.id)
        if o.synthetic:
            o.status = "cancelled"
            self.dirty = True
            return
        acc = self.accounts.get(o.account)
        c = self.contracts.get(o.key)
        if acc is None or c is None:
            o.status = "cancelled"
            return
        if acc.conn == "sim":
            o.status = "cancelled"
            self.dirty = True
            return
        conn = self.conns.get(acc.conn)
        if conn is None:
            raise OrderError("connessione non attiva")
        await conn.cancel(o, c, acc)
        self.dirty = True

    async def modify(self, oid: str, qty: int | None = None, price: float | None = None, stop: float | None = None) -> None:
        o = self.orders.get(oid)
        if o is None or not o.live:
            raise OrderError("ordine non piu' attivo")
        c = self.contracts.get(o.key)
        price, stop = _round(price, c.tick) if c else price, _round(stop, c.tick) if c else stop
        if o.synthetic:
            if qty:
                o.qty = qty
            if price is not None:
                o.price = price
            if stop is not None:
                o.stop = stop
                if o.type == "trail":
                    L = self.last.get(o.key, {})
                    if not math.isnan(L.get("last", math.nan)):
                        o.trail = abs(L["last"] - stop)
            self.dirty = True
            self._on_price(o.key)
            return
        acc = self.accounts.get(o.account)
        if acc and acc.conn == "sim":
            if qty:
                o.qty = qty
            if price is not None:
                o.price = price
            if stop is not None:
                o.stop = stop
            self.sim_queue.pop(o.id, None)
            self._sim_place(o, check_only=True)
            self.dirty = True
            return
        conn = self.conns.get(acc.conn) if acc else None
        if conn is None:
            raise OrderError("connessione non attiva")
        await conn.modify(o, c, acc, qty or o.qty, price if price is not None else o.price, stop if stop is not None else o.stop)
        if qty:
            o.qty = qty
        if price is not None:
            o.price = price
        if stop is not None:
            o.stop = stop
        self.dirty = True

    async def cancel_all(self, account: str | None = None, key: str | None = None) -> int:
        n = 0
        for o in list(self.orders.values()):
            if o.live and (account is None or o.account == account) and (key is None or o.key == key):
                try:
                    await self.cancel(o.id)
                    n += 1
                except Exception as exc:
                    self.note(f"annullamento {o.id}: {exc}", "err")
        for br in self.brackets.values():
            if (account is None or br.account == account) and (key is None or br.key == key) and not br.filled:
                br.done = True
        return n

    async def flatten(self, account: str, key: str) -> None:
        """Annulla gli ordini del contratto e chiude la posizione a mercato."""
        acc = self.accounts.get(account)
        c = await self.contract(key)
        if acc is None or c is None:
            raise OrderError("conto o contratto non trovato")
        await self.cancel_all(account, key)
        for br in self.brackets.values():
            if br.account == account and br.key == key:
                br.done = True
        pos = self.positions.get((account, key))
        if not pos or not pos.qty:
            return
        conn = self.conns.get(acc.conn)
        if conn is not None and acc.conn != "sim":
            try:
                if await conn.flatten(acc, c):
                    return
            except Exception as exc:
                self.note(f"chiusura nativa non riuscita ({exc}), chiudo a mercato", "err")
        await self.place({"account": account, "key": key, "side": -1 if pos.qty > 0 else 1, "qty": abs(pos.qty), "type": "market", "tag": "flatten"}, internal=True)

    async def reverse(self, account: str, key: str) -> None:
        pos = self.positions.get((account, key))
        if not pos or not pos.qty:
            raise OrderError("nessuna posizione da invertire")
        q = abs(pos.qty)
        await self.cancel_all(account, key)
        await self.place({"account": account, "key": key, "side": -1 if pos.qty > 0 else 1, "qty": 2 * q, "type": "market", "tag": "reverse"}, internal=True)

    async def flatten_all(self) -> None:
        for (acc, key), p in list(self.positions.items()):
            if p.qty:
                try:
                    await self.flatten(acc, key)
                except Exception as exc:
                    self.note(f"{key}: {exc}", "err")
        await self.cancel_all()

    # ================================================================ ordini gestiti da Kairos
    def _on_price(self, key: str) -> None:
        L = self.last.get(key)
        if not L:
            return
        last = L["last"] if not math.isnan(L["last"]) else (L["bid"] + L["ask"]) / 2 if not math.isnan(L["bid"]) and not math.isnan(L["ask"]) else math.nan
        if math.isnan(last):
            return
        for o in list(self.orders.values()):
            if o.key != key or not o.live:
                continue
            if o.synthetic and o.type in ("mit", "lit", "trail") and o.reason != "attivato":
                self._synthetic_check(o, last)
        for br in list(self.brackets.values()):
            if br.key == key and br.filled and not br.done:
                self._bracket_manage(br, last)
        # P&L aperto
        c = self.contracts.get(key)
        if c:
            for (acc, k), p in self.positions.items():
                if k == key:
                    p.upl = (last - p.avg) * p.qty * c.point_value if p.qty else 0.0
        self.dirty = True

    def _synthetic_check(self, o: Order, last: float) -> None:
        c = self.contracts.get(o.key)
        tick = c.tick if c else 0.01
        if o.type == "trail":
            # lo stop segue il prezzo a distanza fissa e non torna mai indietro
            new = _round(last + o.side * o.trail, tick)
            if o.side < 0 and new > (o.stop or -math.inf) or o.side > 0 and new < (o.stop or math.inf):
                o.stop = new
            hit = (o.side < 0 and last <= o.stop) or (o.side > 0 and last >= o.stop)
            if hit:
                self._fire_child(o, "market", None)
            return
        # MIT: acquisto sotto il mercato / vendita sopra, al tocco diventa mercato (LIT diventa limite)
        hit = (o.side > 0 and last <= o.stop) or (o.side < 0 and last >= o.stop)
        if hit:
            self._fire_child(o, "market" if o.type == "mit" else "limit", o.price)

    def _fire_child(self, o: Order, otype: str, price: float | None) -> None:
        o.reason = "attivato"
        asyncio.create_task(self._child(o, otype, price, o.qty - o.filled))

    async def _child(self, o: Order, otype: str, price: float | None, qty: int) -> None:
        try:
            await self.place({"account": o.account, "key": o.key, "side": o.side, "qty": qty, "type": otype, "price": price, "parent": o.id, "tag": "child"},
                             internal=True)
        except OrderError as exc:
            o.status, o.reason = "rejected", str(exc)
            self.note(f"ordine attivato ma rifiutato: {exc}", "err")
        self.dirty = True

    async def _iceberg_next(self, o: Order) -> None:
        rest = o.qty - o.filled
        if rest <= 0 or not o.live:
            return
        await self._child(o, "limit", o.price, min(o.show or rest, rest))

    def _after_fill(self, o: Order, dq: int, avg: float) -> None:
        # figlio di un ordine sintetico: aggiorna il padre
        if o.parent and o.tag == "child":
            p = self.orders.get(o.parent)
            if p:
                tot = p.filled + dq
                p.avg = (p.avg * p.filled + avg * dq) / tot if tot else 0.0
                p.filled = tot
                p.status = "filled" if p.filled >= p.qty else "partial"
                if p.status == "filled" and p.t_fill is None:
                    p.t_fill = time.time() * 1000
                if p.show and p.status == "partial" and o.status == "filled":
                    asyncio.create_task(self._iceberg_next(p))
                self._after_fill(p, dq, avg)
            return
        br = self.brackets.get(o.id)
        if br and not br.done:
            asyncio.create_task(self._bracket_entry_fill(br, o, dq, avg))
            return
        # stop o target di un bracket
        for b in self.brackets.values():
            if b.done:
                continue
            if o.id == b.sl:
                asyncio.create_task(self._close_bracket(b, "stop eseguito", keep=None))
            elif any(t[0] == o.id for t in b.tps):
                asyncio.create_task(self._target_filled(b, o, dq))
        # OCO semplice
        if o.oco:
            for x in list(self.orders.values()):
                if x.oco == o.oco and x.id != o.id and x.live:
                    asyncio.create_task(self._safe_cancel(x.id))

    async def _safe_cancel(self, oid: str) -> None:
        try:
            await self.cancel(oid)
        except Exception as exc:
            self.note(f"annullamento {oid}: {exc}", "err")

    def _child_gone(self, o: Order) -> None:
        p = self.orders.get(o.parent) if o.parent else None
        if p and p.live and o.tag == "child" and o.status == "rejected":
            p.status, p.reason = "rejected", o.reason

    # ---------------------------------------------------------------- bracket ATM
    async def _bracket_entry_fill(self, br: Bracket, o: Order, dq: int, avg: float) -> None:
        c = self.contracts.get(br.key)
        if c is None:
            return
        # solo la parte che apre la nuova posizione riceve stop e target
        before, br.seen = br.seen, br.seen + dq
        dq = max(0, br.seen - br.skip) - max(0, before - br.skip)
        if dq <= 0:
            return
        br.avg = (br.avg * br.filled + avg * dq) / (br.filled + dq)
        br.filled += dq
        tpl = br.tpl
        stop_ticks = float(tpl.get("stop", 0) or 0)
        targets = [t for t in tpl.get("targets", []) if t.get("ticks")]
        try:
            if stop_ticks:
                sl_px = _round(br.avg - br.side * stop_ticks * c.tick, c.tick)
                if br.sl and self.orders.get(br.sl) and self.orders[br.sl].live:
                    await self.modify(br.sl, qty=br.filled, stop=sl_px)
                else:
                    sl = await self.place({"account": br.account, "key": br.key, "side": -br.side, "qty": br.filled, "type": "stop", "stop": sl_px,
                                           "tag": "SL", "parent": br.entry}, internal=True)
                    br.sl = sl.id
            # target: quote sul totale eseguito, l'ultimo prende il resto
            if targets:
                for oid, _, _ in br.tps:
                    if self.orders.get(oid) and self.orders[oid].live:
                        await self._safe_cancel(oid)
                br.tps = []
                left = br.filled
                for k, t in enumerate(targets):
                    q = left if k == len(targets) - 1 else max(1, min(left, int(round(br.filled * float(t.get("pct", 100 / len(targets))) / 100))))
                    if q <= 0:
                        break
                    left -= q
                    px = _round(br.avg + br.side * float(t["ticks"]) * c.tick, c.tick)
                    tp = await self.place({"account": br.account, "key": br.key, "side": -br.side, "qty": q, "type": "limit", "price": px,
                                           "tag": f"TP{k + 1}", "parent": br.entry}, internal=True)
                    br.tps.append((tp.id, q, t["ticks"]))
        except OrderError as exc:
            self.note(f"bracket non completo: {exc}. La posizione resta aperta, controlla stop e target.", "err")
        self.dirty = True

    async def _target_filled(self, br: Bracket, o: Order, dq: int) -> None:
        # lo stop si riduce della quantita' chiusa dal target
        sl = self.orders.get(br.sl) if br.sl else None
        open_q = sum(self.orders[t[0]].qty - self.orders[t[0]].filled for t in br.tps if self.orders.get(t[0]) and self.orders[t[0]].live)
        if sl and sl.live:
            if open_q <= 0:
                await self._safe_cancel(sl.id)
                br.done = True
            else:
                try:
                    await self.modify(sl.id, qty=open_q)
                except OrderError as exc:
                    self.note(f"stop non ridotto: {exc}", "err")
        elif open_q <= 0:
            br.done = True

    async def _close_bracket(self, br: Bracket, why: str, keep=None) -> None:
        br.done = True
        for oid in [br.sl] + [t[0] for t in br.tps]:
            if oid and oid != keep and self.orders.get(oid) and self.orders[oid].live:
                await self._safe_cancel(oid)
        self.dirty = True

    def _bracket_manage(self, br: Bracket, last: float) -> None:
        c = self.contracts.get(br.key)
        sl = self.orders.get(br.sl) if br.sl else None
        if c is None or sl is None or not sl.live or sl.synthetic:
            return
        now = time.time()
        if now - br.last_mod < 0.3:
            return
        tpl = br.tpl
        move = (last - br.avg) * br.side / c.tick           # tick a favore
        want = None
        be = tpl.get("be") or {}
        if be.get("trigger") and not br.be_done and move >= float(be["trigger"]):
            want = _round(br.avg + br.side * float(be.get("offset", 0)) * c.tick, c.tick)
            br.be_done = True
        tr = tpl.get("trail") or {}
        if tr.get("distance") and move >= float(tr.get("trigger", 0)):
            cand = _round(last - br.side * float(tr["distance"]) * c.tick, c.tick)
            step = float(tr.get("step", 1)) * c.tick
            base = want if want is not None else sl.stop
            if base is None or (cand - base) * br.side >= step - 1e-9:
                want = cand
        if want is not None and sl.stop is not None and (want - sl.stop) * br.side > 1e-9:
            br.last_mod = now
            asyncio.create_task(self._move_stop(sl.id, want))

    async def _move_stop(self, oid: str, px: float) -> None:
        try:
            await self.modify(oid, stop=px)
        except OrderError as exc:
            self.note(f"stop non spostato: {exc}", "err")

    # ================================================================ conto simulato Kairos (paper trading sui dati veri)
    def ensure_sim(self) -> None:
        if SIM_ACC not in self.accounts:
            bal = float(self.cfg.get("sim_balance", 50000))
            self.accounts[SIM_ACC] = Account(id=SIM_ACC, conn="sim", native="KAIROS-SIM", name="Kairos Sim", kind="sim", balance=bal,
                                             info="Conto simulato di Kairos sui dati reali del feed")

    def _sim_place(self, o: Order, check_only: bool = False) -> None:
        L = self.last.get(o.key, {})
        if not check_only:
            o.native = f"S{o.id}"
            o.status = "working"
            o.t_ack = time.time() * 1000
            self.by_native[("sim", o.native)] = o.id
        bid, ask = L.get("bid", math.nan), L.get("ask", math.nan)
        if o.type == "market":
            px = ask if o.side > 0 else bid
            if math.isnan(px):
                px = L.get("last", math.nan)
            if math.isnan(px):
                o.status, o.reason = "rejected", "nessun prezzo disponibile"
                return
            self._sim_fill(o, o.qty - o.filled, px)
            return
        # limite marketable: eseguito subito al prezzo migliore
        if o.type == "limit":
            if o.side > 0 and not math.isnan(ask) and o.price >= ask:
                self._sim_fill(o, o.qty - o.filled, ask)
            elif o.side < 0 and not math.isnan(bid) and o.price <= bid:
                self._sim_fill(o, o.qty - o.filled, bid)
            else:
                # coda stimata: quantita' gia' presente al livello
                b = self.books.get(o.key, {})
                lvl = (b.get("b", {}) if o.side > 0 else b.get("a", {})).get(o.price, 0)
                self.sim_queue[o.id] = float(lvl)

    def _sim_trade(self, key: str, p: float, q: float) -> None:
        for o in list(self.orders.values()):
            if o.key != key or not o.live or self.accounts.get(o.account, None) is None or self.accounts[o.account].conn != "sim" or o.synthetic:
                continue
            if o.type == "limit":
                through = (o.side > 0 and p < o.price) or (o.side < 0 and p > o.price)
                at = p == o.price
                if through:
                    self._sim_fill(o, o.qty - o.filled, o.price)
                elif at:
                    qd = self.sim_queue.get(o.id, 0.0) - q
                    self.sim_queue[o.id] = qd
                    if qd < 0:
                        self._sim_fill(o, min(o.qty - o.filled, max(1, int(-qd))), o.price)
            elif o.type in ("stop", "stoplimit"):
                hit = (o.side > 0 and p >= o.stop) or (o.side < 0 and p <= o.stop)
                if hit:
                    if o.type == "stop":
                        self._sim_fill(o, o.qty - o.filled, p)
                    else:
                        o.type = "limit"
                        self._sim_place(o, check_only=True)

    def _sim_fill(self, o: Order, qty: int, px: float) -> None:
        if qty <= 0:
            return
        tot = o.filled + qty
        o.avg = (o.avg * o.filled + px * qty) / tot
        prev = o.filled
        o.filled = tot
        o.status = "filled" if tot >= o.qty else "partial"
        if o.status == "filled":
            o.t_fill = time.time() * 1000
        c = self.contracts.get(o.key)
        comm = float(self.cfg.get("sim_commission", 0.62)) * qty if c else 0.0
        f = Fill(id=new_id(), account=o.account, key=o.key, order=o.id, side=o.side, qty=qty, price=px, t=time.time() * 1000, commission=comm)
        self.fills.append(f)
        self._apply_fill_to_position(f)
        self.dirty = True
        self._after_fill(o, o.filled - prev, px)

    # ================================================================ storico barre (per i grafici)
    async def bars(self, sym: str, tf: int, limit: int, end: int | None) -> list[dict] | None:
        c = await self.contract(f"fut:{sym}")
        if c is None:
            return None
        conn = self.conns.get(c.conn)
        if conn is None or conn.state != "live":
            return None
        return await conn.bars(c, tf, limit, end)

    # ================================================================ stato per l'interfaccia
    def snapshot(self) -> dict:
        self.ensure_sim() if self.connected() else None
        orders = sorted(self.orders.values(), key=lambda o: -o.t)
        live = [o.to() for o in orders if o.live]
        done = [o.to() for o in orders if not o.live][:150]
        return {
            "conns": [c.status() for c in self.conns.values()],
            "accounts": [a.to() for a in self.accounts.values()],
            "orders": live + done,
            "positions": [p.to() for p in self.positions.values() if p.qty or p.rpl],
            "fills": [f.to() for f in list(self.fills)[-200:]],
            "brackets": [{"entry": b.entry, "sl": b.sl, "tps": [t[0] for t in b.tps], "done": b.done, "be": b.be_done} for b in self.brackets.values() if not b.done],
            "allow_live": self.allow_live,
            "atm": self.cfg.get("atm", DEFAULT_ATM),
            "events": list(self.events)[-30:],
            "risk": {"max_qty": int(self.cfg.get("max_qty", 50) or 50), "daily_loss_limit": float(self.cfg.get("daily_loss_limit", 0) or 0)},
            "last": {k: [None if math.isnan(v[f]) else v[f] for f in ("bid", "ask", "last")] for k, v in self.last.items() if k in self.subscribed},
        }

    async def run(self) -> None:
        tick = 0
        while True:
            await asyncio.sleep(0.1)
            tick += 1
            try:
                self._push_books()
                if self.dirty and tick % 2 == 0:
                    self.dirty = False
                    self.hub.broadcast(["f", self.snapshot()])
                if tick % 10 == 0:
                    await self.sync_subs()
                if tick % 50 == 0:
                    # connessioni cadute: riprova (i connettori hanno anche la loro riconnessione)
                    now = time.time()
                    for entry in self.cfg.get("connections", []):
                        cn = self.conns.get(entry["id"])
                        if cn is None:
                            continue
                        if cn.state != "error":
                            cn._err_t = 0
                            continue
                        cn._err_t = getattr(cn, "_err_t", 0) or now
                        # i connettori si riconnettono da soli: ricreo la sessione solo se resta in errore a lungo
                        if entry.get("auto", True) and now - cn._err_t > 20 and now - getattr(cn, "_retry_t", 0) > 30:
                            cn._retry_t = now
                            asyncio.create_task(self.reconnect(entry["id"]))
            except Exception as exc:
                self.note(f"errore interno: {type(exc).__name__}: {exc}", "err")


DEFAULT_ATM = [
    {"name": "Scalp 1:2", "stop": 12, "targets": [{"ticks": 24, "pct": 100}], "be": {"trigger": 12, "offset": 1}, "trail": {}},
    {"name": "2 target + BE", "stop": 16, "targets": [{"ticks": 16, "pct": 50}, {"ticks": 40, "pct": 50}], "be": {"trigger": 16, "offset": 2}, "trail": {}},
    {"name": "Trailing", "stop": 20, "targets": [], "be": {"trigger": 20, "offset": 2}, "trail": {"trigger": 30, "distance": 20, "step": 4}},
]


def _day_start() -> float:
    g = time.gmtime()
    return (time.time() - (g.tm_hour * 3600 + g.tm_min * 60 + g.tm_sec)) * 1000
