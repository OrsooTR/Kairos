"""Modello comune di Kairos Futures: contratti, conti, ordini, posizioni, eseguiti.

Ogni connettore (Rithmic, Tradovate, ProjectX, IBKR, Sierra/DTC, simulatore) traduce il proprio protocollo
in questi oggetti, cosi' interfaccia, rischio e ordini sintetici funzionano allo stesso modo su tutti.
"""
from __future__ import annotations

import itertools
import re
import time
from dataclasses import asdict, dataclass, field

MONTHS = "FGHJKMNQUVXZ"
MONTH_NAME = {c: n for c, n in zip(MONTHS, ["gen", "feb", "mar", "apr", "mag", "giu", "lug", "ago", "set", "ott", "nov", "dic"])}

# radice -> (descrizione, exchange, tick, valore del tick in $, mesi quotati, cifre)
SPECS: dict[str, tuple[str, str, float, float, str, int]] = {
    "ES": ("E-mini S&P 500", "CME", 0.25, 12.5, "HMUZ", 2), "MES": ("Micro E-mini S&P 500", "CME", 0.25, 1.25, "HMUZ", 2),
    "NQ": ("E-mini Nasdaq-100", "CME", 0.25, 5.0, "HMUZ", 2), "MNQ": ("Micro E-mini Nasdaq-100", "CME", 0.25, 0.5, "HMUZ", 2),
    "YM": ("E-mini Dow", "CBOT", 1.0, 5.0, "HMUZ", 0), "MYM": ("Micro E-mini Dow", "CBOT", 1.0, 0.5, "HMUZ", 0),
    "RTY": ("E-mini Russell 2000", "CME", 0.1, 5.0, "HMUZ", 1), "M2K": ("Micro E-mini Russell 2000", "CME", 0.1, 0.5, "HMUZ", 1),
    "EMD": ("E-mini S&P MidCap 400", "CME", 0.1, 10.0, "HMUZ", 1), "NKD": ("Nikkei 225 (USD)", "CME", 5.0, 25.0, "HMUZ", 0),
    "CL": ("Petrolio WTI", "NYMEX", 0.01, 10.0, "FGHJKMNQUVXZ", 2), "MCL": ("Micro Petrolio WTI", "NYMEX", 0.01, 1.0, "FGHJKMNQUVXZ", 2),
    "QM": ("E-mini Petrolio WTI", "NYMEX", 0.025, 12.5, "FGHJKMNQUVXZ", 3), "NG": ("Gas naturale", "NYMEX", 0.001, 10.0, "FGHJKMNQUVXZ", 3),
    "MNG": ("Micro Gas naturale", "NYMEX", 0.001, 1.0, "FGHJKMNQUVXZ", 3), "RB": ("Benzina RBOB", "NYMEX", 0.0001, 4.2, "FGHJKMNQUVXZ", 4),
    "HO": ("Gasolio", "NYMEX", 0.0001, 4.2, "FGHJKMNQUVXZ", 4),
    "GC": ("Oro", "COMEX", 0.1, 10.0, "GJMQVZ", 1), "MGC": ("Micro Oro", "COMEX", 0.1, 1.0, "GJMQVZ", 1), "1OZ": ("Oro 1 oncia", "COMEX", 0.25, 0.25, "GJMQVZ", 2),
    "SI": ("Argento", "COMEX", 0.005, 25.0, "HKNUZ", 3), "SIL": ("Micro Argento", "COMEX", 0.005, 5.0, "HKNUZ", 3),
    "HG": ("Rame", "COMEX", 0.0005, 12.5, "HKNUZ", 4), "MHG": ("Micro Rame", "COMEX", 0.0005, 1.25, "HKNUZ", 4),
    "PL": ("Platino", "NYMEX", 0.1, 5.0, "FJNV", 1), "PA": ("Palladio", "NYMEX", 0.5, 50.0, "HMUZ", 1),
    "ZB": ("T-Bond 30 anni", "CBOT", 1 / 32, 31.25, "HMUZ", 5), "UB": ("Ultra T-Bond", "CBOT", 1 / 32, 31.25, "HMUZ", 5),
    "ZN": ("T-Note 10 anni", "CBOT", 1 / 64, 15.625, "HMUZ", 6), "TN": ("Ultra T-Note 10 anni", "CBOT", 1 / 64, 15.625, "HMUZ", 6),
    "ZF": ("T-Note 5 anni", "CBOT", 1 / 128, 7.8125, "HMUZ", 7), "ZT": ("T-Note 2 anni", "CBOT", 1 / 256, 7.8125, "HMUZ", 8),
    "6E": ("Euro FX", "CME", 0.00005, 6.25, "HMUZ", 5), "M6E": ("Micro Euro FX", "CME", 0.0001, 1.25, "HMUZ", 4),
    "6J": ("Yen giapponese", "CME", 0.0000005, 6.25, "HMUZ", 7), "6B": ("Sterlina", "CME", 0.0001, 6.25, "HMUZ", 4),
    "6A": ("Dollaro australiano", "CME", 0.00005, 5.0, "HMUZ", 5), "6C": ("Dollaro canadese", "CME", 0.00005, 5.0, "HMUZ", 5),
    "6S": ("Franco svizzero", "CME", 0.00005, 6.25, "HMUZ", 5), "6N": ("Dollaro neozelandese", "CME", 0.00005, 5.0, "HMUZ", 5),
    "6M": ("Peso messicano", "CME", 0.00001, 5.0, "HMUZ", 5), "DX": ("Dollar Index", "ICEUS", 0.005, 5.0, "HMUZ", 3),
    "BTC": ("Bitcoin", "CME", 5.0, 25.0, "FGHJKMNQUVXZ", 0), "MBT": ("Micro Bitcoin", "CME", 5.0, 0.5, "FGHJKMNQUVXZ", 0),
    "ETH": ("Ether", "CME", 0.25, 12.5, "FGHJKMNQUVXZ", 2), "MET": ("Micro Ether", "CME", 0.5, 0.05, "FGHJKMNQUVXZ", 2),
    "ZC": ("Mais", "CBOT", 0.25, 12.5, "HKNUZ", 2), "ZS": ("Soia", "CBOT", 0.25, 12.5, "FHKNQUX", 2), "ZW": ("Grano", "CBOT", 0.25, 12.5, "HKNUZ", 2),
    "ZL": ("Olio di soia", "CBOT", 0.01, 6.0, "FHKNQUVZ", 2), "ZM": ("Farina di soia", "CBOT", 0.1, 10.0, "FHKNQUVZ", 1),
    "LE": ("Bovini vivi", "CME", 0.025, 10.0, "GJMQVZ", 3), "HE": ("Suini magri", "CME", 0.025, 10.0, "GJKMNQVZ", 3),
    "VX": ("Futures VIX", "CFE", 0.05, 50.0, "FGHJKMNQUVXZ", 2), "FDAX": ("DAX", "EUREX", 1.0, 25.0, "HMUZ", 1), "FESX": ("Euro Stoxx 50", "EUREX", 1.0, 10.0, "HMUZ", 0),
}


def split_symbol(sym: str) -> tuple[str, str, int] | None:
    """'NQZ6' -> ('NQ', 'Z', 2026); 'MNQH27' -> ('MNQ', 'H', 2027)."""
    m = re.match(r"^([A-Z0-9]{1,4}?)([FGHJKMNQUVXZ])(\d{1,2})$", sym.upper())
    if not m:
        return None
    root, mon, yy = m.group(1), m.group(2), int(m.group(3))
    year = 2020 + yy if yy < 10 else 2000 + yy
    now_y = time.gmtime().tm_year
    while year < now_y - 1:
        year += 10
    return root, mon, year


def front_months(root: str, n: int = 3) -> list[str]:
    """Prossime scadenze quotate di una radice, formato NQZ6."""
    spec = SPECS.get(root)
    months = spec[4] if spec else "HMUZ"
    g = time.gmtime()
    out = []
    y, m = g.tm_year, g.tm_mon
    for k in range(0, 30):
        mm = (m - 1 + k) % 12 + 1
        yy = y + (m - 1 + k) // 12
        code = MONTHS[mm - 1]
        if code not in months:
            continue
        # il mese corrente vale solo nella prima meta' (scadenze trimestrali verso il terzo venerdi')
        if k == 0 and g.tm_mday > 14:
            continue
        out.append(f"{root}{code}{yy % 10}")
        if len(out) >= n:
            break
    return out


@dataclass
class Contract:
    key: str                 # fut:NQZ6
    sym: str                 # NQZ6
    root: str
    name: str
    exchange: str
    tick: float
    tick_value: float
    digits: int
    conn: str                # id della connessione che lo fornisce
    native: object = None    # id del contratto nel protocollo della connessione
    depth: bool = True       # la connessione fornisce il book (livello 2)
    expiry: str = ""

    @property
    def point_value(self) -> float:
        return self.tick_value / self.tick if self.tick else 0.0

    def info(self) -> dict:
        exp = split_symbol(self.sym)
        desc = f"{self.name}" + (f" · {MONTH_NAME.get(exp[1], exp[1])} {exp[2]}" if exp else "")
        return {"key": self.key, "name": self.sym, "venue": self.exchange, "desc": desc, "tick": self.tick, "digits": self.digits,
                "trades": True, "book": self.depth, "live": True, "flow": [], "cat": "future",
                "icon": {"t": "tick", "a": self.root}, "tick_value": self.tick_value, "point_value": self.point_value,
                "root": self.root, "conn": self.conn}


def make_contract(sym: str, conn: str, native=None, name: str = "", exchange: str = "", tick: float = 0.0, tick_value: float = 0.0,
                  digits: int | None = None, depth: bool = True) -> Contract:
    sp = split_symbol(sym)
    root = sp[0] if sp else re.sub(r"[^A-Z0-9]", "", sym.upper())[:3]
    spec = SPECS.get(root)
    if spec:
        name = name or spec[0]
        exchange = exchange or spec[1]
        tick = tick or spec[2]
        tick_value = tick_value or spec[3]
        digits = spec[5] if digits is None else digits
    tick = tick or 0.01
    if digits is None:
        s = f"{tick:.10f}".rstrip("0")
        digits = len(s.split(".")[1]) if "." in s else 0
    return Contract(key=f"fut:{sym.upper()}", sym=sym.upper(), root=root, name=name or sym, exchange=exchange or "", tick=tick,
                    tick_value=tick_value or tick, digits=min(digits, 8), conn=conn, native=native, depth=depth)


ORDER_TYPES = ("market", "limit", "stop", "stoplimit", "mit", "lit", "trail")
LIVE_KINDS = ("live", "funded")


@dataclass
class Account:
    id: str                  # conn:numero
    conn: str
    native: object
    name: str
    kind: str = "live"       # sim | demo | eval | funded | live
    balance: float = 0.0
    upl: float = 0.0
    rpl: float = 0.0
    currency: str = "USD"
    can_trade: bool = True
    info: str = ""

    def to(self) -> dict:
        d = asdict(self)
        d.pop("native", None)
        return d


_ids = itertools.count(1)


def new_id() -> str:
    return f"K{int(time.time() * 1000) % 100000000:08d}{next(_ids) % 1000:03d}"


@dataclass
class Order:
    id: str
    account: str
    key: str                 # fut:NQZ6
    side: int                # 1 acquisto, -1 vendita
    qty: int
    type: str                # market limit stop stoplimit mit lit trail
    price: float | None = None     # limite
    stop: float | None = None      # attivazione (stop, MIT, trailing)
    tif: str = "day"               # day gtc ioc fok
    status: str = "pending"        # pending working partial filled cancelled rejected
    filled: int = 0
    avg: float = 0.0
    native: object = None
    synthetic: bool = False        # gestito da Kairos (MIT, iceberg, trailing locale, target multipli)
    trail: float | None = None     # distanza del trailing in prezzo
    show: int | None = None        # iceberg: quantita' visibile
    oco: str | None = None         # gruppo OCO
    parent: str | None = None      # ordine d'ingresso di un bracket
    tag: str = ""                  # "SL", "TP1"...
    reason: str = ""
    t: float = field(default_factory=lambda: time.time() * 1000)
    t_ack: float | None = None
    t_fill: float | None = None

    @property
    def live(self) -> bool:
        return self.status in ("pending", "working", "partial")

    def to(self) -> dict:
        d = asdict(self)
        d["native"] = str(self.native) if self.native is not None else None
        return d


@dataclass
class Position:
    account: str
    key: str
    qty: int = 0
    avg: float = 0.0
    rpl: float = 0.0
    upl: float = 0.0
    t: float = 0.0

    def to(self) -> dict:
        return asdict(self)


@dataclass
class Fill:
    id: str
    account: str
    key: str
    order: str
    side: int
    qty: int
    price: float
    t: float
    commission: float = 0.0
    pnl: float | None = None

    def to(self) -> dict:
        return asdict(self)
