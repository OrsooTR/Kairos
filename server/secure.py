"""Cifratura delle credenziali salvate (password, API key dei feed e dei broker).

Su Windows usa DPAPI: il segreto si decifra solo con lo stesso utente Windows sullo stesso PC, quindi copiare
config.json su un altro computer non basta per leggerlo. Altrove (sviluppo) lo offusca soltanto.
"""
from __future__ import annotations

import base64
import json
import sys

PREFIX_DPAPI = "dpapi:"
PREFIX_B64 = "b64:"


def _dpapi(data: bytes, encrypt: bool) -> bytes:
    import ctypes
    from ctypes import wintypes

    class BLOB(ctypes.Structure):
        _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]

    buf = ctypes.create_string_buffer(data, len(data))
    inp = BLOB(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))
    out = BLOB()
    fn = ctypes.windll.crypt32.CryptProtectData if encrypt else ctypes.windll.crypt32.CryptUnprotectData
    ok = fn(ctypes.byref(inp), None, None, None, None, 0x1, ctypes.byref(out))   # CRYPTPROTECT_UI_FORBIDDEN
    if not ok:
        raise OSError("DPAPI non disponibile")
    try:
        return ctypes.string_at(out.pbData, out.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(out.pbData)


def seal(obj: dict) -> str:
    raw = json.dumps(obj).encode()
    if sys.platform == "win32":
        try:
            return PREFIX_DPAPI + base64.b64encode(_dpapi(raw, True)).decode()
        except Exception:
            pass
    return PREFIX_B64 + base64.b64encode(raw).decode()


def unseal(s: str) -> dict:
    if not s:
        return {}
    try:
        if s.startswith(PREFIX_DPAPI):
            return json.loads(_dpapi(base64.b64decode(s[len(PREFIX_DPAPI):]), False))
        if s.startswith(PREFIX_B64):
            return json.loads(base64.b64decode(s[len(PREFIX_B64):]))
    except Exception:
        return {}
    return {}
