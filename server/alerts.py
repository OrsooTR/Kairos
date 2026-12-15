"""Alert di prezzo calcolati sul server: scattano anche con la finestra chiusa."""
from __future__ import annotations

import asyncio
import json
import math
import time
import uuid
from pathlib import Path

import httpx


class Alerts:
    def __init__(self, path: Path, hub, telegram: dict):
        self.path = path
        self.hub = hub
        self.telegram = telegram or {}
        self.items: list[dict] = []
        self.prev: dict[str, float] = {}
        self._pending: list[dict] = []
        if path.exists():
            try:
                self.items = json.loads(path.read_text(encoding="utf-8"))
            except ValueError:
                self.items = []
        hub.listeners.append(self.on_event)

    def save(self) -> None:
        self.path.write_text(json.dumps(self.items, indent=1), encoding="utf-8")

    def add(self, data: dict) -> dict:
        a = {
            "id": uuid.uuid4().hex[:10],
            "s": data["s"],
            "price": float(data["price"]),
            "cond": data.get("cond", "cross"),  # cross | above | below
            "msg": data.get("msg", ""),
            "repeat": bool(data.get("repeat", False)),
            "active": True,
            "created": int(time.time() * 1000),
            "fired": None,
        }
        self.items.append(a)
        self.save()
        return a

    def update(self, aid: str, data: dict) -> dict | None:
        for a in self.items:
            if a["id"] == aid:
                for k in ("price", "cond", "msg", "repeat", "active"):
                    if k in data:
                        a[k] = data[k]
                self.save()
                return a
        return None

    def remove(self, aid: str) -> None:
        self.items = [a for a in self.items if a["id"] != aid]
        self.save()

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
        changed = False
        for a in self.items:
            if not a["active"] or a["s"] != key:
                continue
            lvl = a["price"]
            hit = (
                (a["cond"] in ("cross", "above") and prev < lvl <= price)
                or (a["cond"] in ("cross", "below") and prev > lvl >= price)
            )
            if hit:
                a["fired"] = int(time.time() * 1000)
                a["last_price"] = price
                if not a["repeat"]:
                    a["active"] = False
                changed = True
                self.hub.broadcast(["a", dict(a)])
                self._pending.append(dict(a))
        if changed:
            self.save()

    async def run(self) -> None:
        """Invia le notifiche Telegram fuori dal percorso dei tick."""
        async with httpx.AsyncClient(timeout=10) as http:
            while True:
                await asyncio.sleep(0.5)
                while self._pending:
                    a = self._pending.pop(0)
                    tok, chat = self.telegram.get("bot_token"), self.telegram.get("chat_id")
                    if not tok or not chat:
                        continue
                    text = f"Kairos alert {a['s']}: prezzo {a.get('last_price')} ha toccato {a['price']}"
                    if a.get("msg"):
                        text += f"\n{a['msg']}"
                    try:
                        await http.post(f"https://api.telegram.org/bot{tok}/sendMessage", json={"chat_id": chat, "text": text})
                    except Exception as exc:
                        print(f"[alerts] Telegram non raggiungibile: {exc}")
