"""Configurazione di Kairos: legge config.json accanto alla cartella del progetto."""
from __future__ import annotations

import copy
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
CONFIG_PATH = ROOT / "config.json"
WEB_DIST = ROOT / "web" / "dist"

DEFAULTS: dict = {
    "host": "127.0.0.1",
    "port": 8765,
    "open_window": True,
    # Heatmap della liquidita': sorgenti registrate sempre (anche a pannello chiuso) e giorni di storia su disco
    "heatmap": {"record": ["bf:XAUUSDT", "by:XAUUSDT"], "keep_days": 3, "bybit_depth": 200},
    "sources": {
        # Oro spot (e cambi) con fonti gratuite. Senza token OANDA: quotazioni Swissquote + storico Dukascopy.
        "spot": {
            "enabled": True,
            "symbols": ["XAUUSD"],
            "oanda": {"token": "", "env": "practice", "account_id": ""},
            "swissquote_poll_ms": 1000,
            "dukascopy_days": 10,
        },
        # Opzioni GLD: chiavi di un conto paper Alpaca (gratuito, solo email). Restano solo su questo PC.
        "alpaca": {"key": "", "secret": "", "env": "paper"},
        # Perpetual XAUUSDT di Binance: trade con lato aggressore e book, gratis.
        "binance": {
            "enabled": True,
            "symbols": ["XAUUSDT"],
            "rest": "https://fapi.binance.com",
            "ws_market": "wss://fstream.binance.com/market/stream",
            "ws_public": "wss://fstream.binance.com/public/stream",
        },
        # Perpetual XAUUSDT di Bybit: seconda venue per il flusso ordini.
        "bybit": {
            "enabled": True,
            "symbols": ["XAUUSDT"],
            "rest": "https://api.bybit.com",
            "ws": "wss://stream.bybit.com/v5/public/linear",
        },
        # Mercati di contesto: cambi, argento, DXY sintetico, S&P 500 (con OANDA), rendimenti USA (FRED).
        "ctx": {"enabled": True, "history_days": 4, "poll_s": 4},
        # Feed simulato per provare l'app a mercati chiusi o senza connessione.
        "demo": {"enabled": False},
    },
    # Il flusso ordini dei perpetual viene proiettato sul grafico spot con la basis aggiornata.
    "flow_mapping": {"spot:XAUUSD": ["binance:XAUUSDT", "bybit:XAUUSDT"]},
    "record_ticks": True,
    "telegram": {"bot_token": "", "chat_id": ""},
    # Trading dal grafico: solo conto demo OANDA, a meno di attivare esplicitamente il conto reale.
    "trading": {"allow_live": False},
    # Kairos Futures: ordini sui conti reali/funded bloccati finche' non li sblocchi nelle impostazioni; limiti di rischio
    "futures": {"allow_live": False, "max_qty": 20, "daily_loss_limit": 0, "sim_balance": 50000, "sim_commission": 0.62, "connections": []},
    # Chiudendo la finestra Kairos resta nell'area di notifica (alert e registrazione continuano).
    "app": {"close_to_tray": True},
}


def _merge(base: dict, over: dict) -> dict:
    out = copy.deepcopy(base)
    for k, v in (over or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _merge(out[k], v)
        else:
            out[k] = v
    return out


def load_config() -> dict:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    user: dict = {}
    if CONFIG_PATH.exists():
        try:
            user = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        except Exception as exc:  # config rotta: si riparte dai default senza perderla
            print(f"[config] config.json non valido ({exc}), uso i default")
    else:
        CONFIG_PATH.write_text(json.dumps(DEFAULTS, indent=2, ensure_ascii=False), encoding="utf-8")
    return _merge(DEFAULTS, user)


def save_user_config(path_keys: list[str], value) -> None:
    """Scrive un singolo valore in config.json mantenendo il resto del file com'e'."""
    user: dict = {}
    if CONFIG_PATH.exists():
        try:
            user = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        except ValueError:
            user = {}
    node = user
    for k in path_keys[:-1]:
        node = node.setdefault(k, {})
    node[path_keys[-1]] = value
    CONFIG_PATH.write_text(json.dumps(user, indent=2, ensure_ascii=False), encoding="utf-8")
