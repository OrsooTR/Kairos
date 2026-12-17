"""Alert calcolati sul server (prezzo e linee disegnate) e alert sugli indicatori calcolati dall'app.

Tipi:
  price  il prezzo attraversa / supera / scende sotto un livello
  line   il prezzo attraversa una trendline (p1,t1 -> p2,t2), anche estesa nel futuro
  ind    un indicatore attraversa il prezzo o un valore: lo valuta l'app e lo notifica qui
Ogni alert scattato va a: finestra di Kairos, notifica di Windows, Telegram (se configurato).
"""
from __future__ import annotations

import asyncio
import json
import math
import time
import uuid
from pathlib import Path

import httpx
from .i18n import tr


class Alerts:
    def __init__(self, path: Path, hub, telegram: dict):
        self.path = path
        self.hub = hub
        self.telegram = telegram or {}
        self.items: list[dict] = []
        self.prev: dict[str, float] = {}
        self._pending: list[dict] = []
        self.notifiers: list = []  # funzioni (titolo, testo) per le notifiche di sistema
        if path.exists():
            try:
                self.items = json.loads(path.read_text(encoding="utf-8"))
            except ValueError:
                self.items = []
        hub.listeners.append(self.on_event)

    def save(self) -> None:
        self.path.write_text(json.dumps(self.items, indent=1), encoding="utf-8")

    def add(self, data: dict) -> dict:
        kind = data.get("type", "price")
        a = {
            "id": uuid.uuid4().hex[:10],
            "type": kind,
            "s": data["s"],
            "price": float(data.get("price") or 0),
            "cond": data.get("cond", "cross"),  # cross | above | below
            "msg": data.get("msg", ""),
            "repeat": bool(data.get("repeat", False)),
            "active": True,
            "created": int(time.time() * 1000),
            "fired": None,
        }
        if kind == "line":
            for k in ("t1", "p1", "t2", "p2"):
                a[k] = float(data[k])
            a["extend"] = data.get("extend", "right")  # none | right | both
            a["drawing"] = data.get("drawing")
            a["price"] = self.line_price(a, time.time() * 1000) or a["p2"]
        elif kind == "ind":
            a["tf"] = int(data.get("tf", 300))
            a["ind"] = data.get("ind", {})        # {id, inputs}
            a["plot"] = data.get("plot", "")
            a["target"] = data.get("target", "price")  # price | value
            a["value"] = float(data.get("value") or 0)
            a["label"] = data.get("label", "")
        self.items.append(a)
        self.save()
        return a

    def update(self, aid: str, data: dict) -> dict | None:
        for a in self.items:
            if a["id"] == aid:
                for k in ("price", "cond", "msg", "repeat", "active", "t1", "p1", "t2", "p2", "value"):
                    if k in data:
                        a[k] = data[k]
                self.save()
                return a
        return None

    def remove(self, aid: str) -> None:
        self.items = [a for a in self.items if a["id"] != aid]
        self.save()

    @staticmethod
    def line_price(a: dict, t: float) -> float | None:
        t1, t2 = a["t1"], a["t2"]
        if t2 == t1:
            return a["p1"]
        if a.get("extend", "right") == "none" and not (min(t1, t2) <= t <= max(t1, t2)):
            return None
        if a.get("extend") == "right" and t < min(t1, t2):
            return None
        return a["p1"] + (a["p2"] - a["p1"]) * (t - t1) / (t2 - t1)

    def fire(self, a: dict, price: float | None, text: str = "") -> None:
        a["fired"] = int(time.time() * 1000)
        a["last_price"] = price
        if text:
            a["last_text"] = text
        if not a["repeat"]:
            a["active"] = False
        self.hub.broadcast(["a", dict(a)])
        self._pending.append(dict(a))
        self.save()

    def fire_external(self, aid: str, price: float | None, text: str) -> dict | None:
        for a in self.items:
            if a["id"] == aid and a["active"]:
                last = a.get("fired") or 0
                if a["repeat"] and time.time() * 1000 - last < 60_000:
                    return a  # al massimo una notifica al minuto per gli alert ripetuti
                self.fire(a, price, text)
                return a
        return None

    def describe(self, a: dict) -> str:
        if a.get("type") == "line":
            return f"{a['s']}: il prezzo {a.get('last_price')} ha attraversato la trendline"
        if a.get("type") == "ind":
            return f"{a['s']}: {a.get('last_text') or a.get('label') or 'condizione indicatore'}"
        return f"{a['s']}: prezzo {a.get('last_price')} ha toccato {a['price']}"

    def on_event(self, kind: str, key: str, payload) -> None:
        if kind == "q":
            price = payload[1]
        elif kind == "t":
            if payload[4]:  # trade proiettato da un'altra venue: non usarlo per gli alert
                return
            price = payload[1]
        else:
            return
        if price is None or math.isnan(price):
            return
        prev = self.prev.get(key)
        self.prev[key] = price
        if prev is None:
            return
        now = time.time() * 1000
        for a in self.items:
            if not a["active"] or a["s"] != key or a.get("type") == "ind":
                continue
            if a.get("type") == "line":
                lvl = self.line_price(a, now)
                if lvl is None:
                    continue
                a["price"] = round(lvl, 6)
            else:
                lvl = a["price"]
            if a.get("repeat") and a.get("fired") and now - a["fired"] < 30_000:
                continue
            hit = (
                (a["cond"] in ("cross", "above") and prev < lvl <= price)
                or (a["cond"] in ("cross", "below") and prev > lvl >= price)
            )
            if hit:
                self.fire(a, price)

    async def run(self) -> None:
        """Invia le notifiche Telegram fuori dal percorso dei tick."""
        async with httpx.AsyncClient(timeout=10) as http:
            while True:
                await asyncio.sleep(0.5)
                while self._pending:
                    a = self._pending.pop(0)
                    body = tr(self.describe(a)) + (f" · {a['msg']}" if a.get("msg") else "")
                    for fn in self.notifiers:
                        try:
                            fn("Kairos alert", body)
                        except Exception as exc:
                            print(f"[alerts] notifica di sistema non riuscita: {exc}")
                    tok, chat = self.telegram.get("bot_token"), self.telegram.get("chat_id")
                    if not tok or not chat:
                        continue
                    text = "Kairos alert " + tr(self.describe(a))
                    if a.get("msg"):
                        text += f"\n{a['msg']}"
                    try:
                        await http.post(f"https://api.telegram.org/bot{tok}/sendMessage", json={"chat_id": chat, "text": text})
                    except Exception as exc:
                        print(f"[alerts] Telegram non raggiungibile: {exc}")
