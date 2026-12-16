"""Tipi di connessione disponibili e prop firm note (con la piattaforma dati/ordini che usano).
Le prop cambiano spesso fornitore: l'elenco indica la scelta abituale, ma vale cio' che c'e' scritto nella dashboard del tuo conto."""
from __future__ import annotations

from .demo import Demo
from .dtc import DTC
from .ibkr import IBKR
from .projectx import ProjectX
from .rithmic import Rithmic
from .tradovate import Tradovate

CONNECTORS = {
    "rithmic": Rithmic,
    "tradovate": Tradovate,
    "projectx": ProjectX,
    "ibkr": IBKR,
    "dtc": DTC,
    "demo": Demo,
}

# CQG: l'API WebSocket richiede un accordo di accesso con CQG per ogni applicazione. Compare nell'interfaccia come "in arrivo".
PENDING = [{"kind": "cqg", "label": "CQG", "desc": "Richiede l'autorizzazione di CQG all'applicazione: in arrivo. Intanto si usa tramite Sierra Chart (DTC).",
            "via": "dtc"}]

# kind = connettore; preset = valori iniziali dei campi; note = cosa chiedere alla prop
PROPS = [
    {"name": "Topstep", "kind": "projectx", "preset": {"api_url": "https://api.topstepx.com/api", "rtc_url": "https://rtc.topstepx.com/hubs"},
     "note": "TopstepX: API key da Impostazioni → API (abbonamento API di ProjectX)."},
    {"name": "Alpha Futures", "kind": "projectx", "note": "Piattaforma ProjectX della prop: copia gli indirizzi API dalla pagina API del tuo conto."},
    {"name": "Lucid Trading", "kind": "projectx", "note": "Se il conto e' su ProjectX inserisci gli indirizzi API della prop; se e' su Rithmic usa Rithmic."},
    {"name": "Blue Guardian Futures", "kind": "projectx", "note": "Indirizzi API nella sezione API della piattaforma della prop."},
    {"name": "Apex Trader Funding", "kind": "rithmic", "preset": {"system": "Apex"}, "note": "Conti Rithmic: utente e password dall'email di Apex. Conti Tradovate: usa Tradovate."},
    {"name": "MyFundedFutures", "kind": "rithmic", "preset": {"system": "Rithmic Paper Trading"}, "note": "Valuta su Rithmic o Tradovate in base al piano scelto."},
    {"name": "Bulenox", "kind": "rithmic", "preset": {"system": "Rithmic Paper Trading"}},
    {"name": "TradeDay", "kind": "rithmic", "note": "Conti anche su Tradovate: scegli in base alla piattaforma indicata da TradeDay."},
    {"name": "Take Profit Trader", "kind": "rithmic", "preset": {"system": "Rithmic Paper Trading"}, "note": "Conti PRO+ live: sistema indicato nell'email della prop."},
    {"name": "Earn2Trade", "kind": "rithmic", "preset": {"system": "Rithmic Paper Trading"}, "note": "Conti anche su Tradovate o CQG (tramite Sierra/DTC)."},
    {"name": "Elite Trader Funding", "kind": "rithmic", "preset": {"system": "Rithmic Paper Trading"}},
    {"name": "Phidias", "kind": "rithmic", "preset": {"system": "Rithmic Paper Trading"}},
    {"name": "The Trading Pit", "kind": "rithmic", "preset": {"system": "Rithmic Paper Trading"}},
    {"name": "FundedNext Futures", "kind": "rithmic", "preset": {"system": "Rithmic Paper Trading"}, "note": "Alcuni piani usano Tradovate o ProjectX."},
    {"name": "Leeloo Trading", "kind": "rithmic", "preset": {"system": "Rithmic Paper Trading"}},
    {"name": "OneUp Trader", "kind": "rithmic", "preset": {"system": "Rithmic Paper Trading"}},
    {"name": "Uprofit", "kind": "tradovate", "preset": {"env": "demo"}},
    {"name": "NinjaTrader / Tradovate (conto personale)", "kind": "tradovate", "preset": {"env": "live"}},
    {"name": "AMP Futures", "kind": "rithmic", "preset": {"system": "Rithmic 01"}, "note": "Anche CQG tramite Sierra Chart (DTC)."},
    {"name": "EdgeClear / Optimus / Discount Trading", "kind": "rithmic", "preset": {"system": "Rithmic 01"}},
    {"name": "Interactive Brokers (conto personale)", "kind": "ibkr"},
    {"name": "Sierra Chart (Denali / Teton / CQG)", "kind": "dtc"},
]
