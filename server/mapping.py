"""Proiezione del flusso ordini dei perpetual (Binance, Bybit) sul grafico spot.

Per ogni coppia (spot, perpetual) si stima la basis = mid spot - mid perpetual con una media
esponenziale. Ogni trade del perpetual viene ripubblicato sul simbolo spot al prezzo
p + basis, con lo stesso lato aggressore e la stessa quantita.
"""
from __future__ import annotations

import math
import time


class FlowMapper:
    def __init__(self, hub, mapping: dict[str, list[str]], ticks: dict[str, float]):
        self.hub = hub
        self.mapping = mapping
        self.ticks = ticks
        self.sources: dict[str, list[str]] = {}
        for target, srcs in mapping.items():
            for s in srcs:
                self.sources.setdefault(s, []).append(target)
        self.mid: dict[str, tuple[float, float]] = {}  # key -> (mid, wallclock)
        self.basis: dict[tuple[str, str], float] = {}
        hub.listeners.append(self.on_event)
        hub.status_providers.append(self.status)

    def _upd_basis(self, target: str, source: str) -> None:
        a, b = self.mid.get(target), self.mid.get(source)
        if not a or not b:
            return
        now = time.time()
        if now - a[1] > 5 or now - b[1] > 5:
            return
        raw = a[0] - b[0]
        k = (target, source)
        prev = self.basis.get(k)
        self.basis[k] = raw if prev is None else prev + 0.02 * (raw - prev)

    def on_event(self, kind: str, key: str, payload) -> None:
        if kind == "q":
            _, bid, ask = payload
            if bid is None or ask is None or math.isnan(bid) or math.isnan(ask):
                return
            self.mid[key] = ((bid + ask) / 2, time.time())
            if key in self.mapping:
                for s in self.mapping[key]:
                    self._upd_basis(key, s)
            for t in self.sources.get(key, []):
                self._upd_basis(t, key)
        elif kind == "l":
            t, p, q, side, mapped = payload
            if not mapped and key in self.sources:
                for target, mp in self._map(key, p):
                    self.hub.liq(target, t, mp, q, side, mapped=True)
        elif kind == "t":
            t, p, q, side, mapped = payload
            if mapped:
                return
            if key in self.sources:
                # i perpetual senza bookTicker usano l'ultimo prezzo come mid
                if key not in self.mid or time.time() - self.mid[key][1] > 2:
                    self.mid[key] = (p, time.time())
                for target in self.sources[key]:
                    b = self.basis.get((target, key))
                    tm = self.mid.get(target)
                    if b is None or tm is None or time.time() - tm[1] > 120:
                        continue
                    tick = self.ticks.get(target, 0.01) or 0.01
                    mp = round(round((p + b) / tick) * tick, 6)
                    self.hub.trade(target, t, mp, q, side, mapped=True)

    def _map(self, key: str, p: float):
        for target in self.sources.get(key, []):
            b = self.basis.get((target, key))
            tm = self.mid.get(target)
            if b is None or tm is None or time.time() - tm[1] > 120:
                continue
            tick = self.ticks.get(target, 0.01) or 0.01
            yield target, round(round((p + b) / tick) * tick, 6)

    def status(self) -> dict:
        return {"basis": {f"{t}|{s}": round(v, 4) for (t, s), v in self.basis.items()}}
