"""Kairos come applicazione desktop.

Server e finestra nativa vivono nello stesso processo: la finestra e' una WebView2
(il motore di rendering di Windows) dentro una finestra di Kairos, con icona e voce
propria nella barra delle applicazioni. Chiudendo la finestra Kairos resta nell'area
di notifica (alert e registrazione dei tick continuano); "Spegni Kairos" lo chiude davvero.

Avvio:  pythonw -m server.app [--demo] [--port N] [--debug]
Se la finestra nativa non si puo' creare (runtime WebView2 o pythonnet mancanti),
Kairos ripiega sulla finestra app di Edge e resta in esecuzione finche' non lo spegni.
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import re
import socket
import subprocess
import sys
import threading
import time
import traceback
import webbrowser
from pathlib import Path

from .config import DATA_DIR, ROOT, load_config
from .i18n import tr
from .main import APP_VERSION, _log_to_file_if_windowless, create_app, open_window

ICON = ROOT / "launcher" / "kairos.ico"
WINDOW_STATE = DATA_DIR / "window.json"
APP_ID = "Kairos.Charting"


def _port_open(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.3):
            return True
    except OSError:
        return False


def _load_window_state() -> dict:
    st = {"width": 1600, "height": 940, "x": None, "y": None, "maximized": True}
    try:
        saved = json.loads(WINDOW_STATE.read_text(encoding="utf-8"))
        for k in st:
            if k in saved:
                st[k] = saved[k]
    except (OSError, ValueError):
        pass
    # finestra fuori dallo schermo (monitor scollegato): lascia decidere a Windows
    if st["x"] is not None and (st["x"] < -10000 or st["x"] > 20000 or st["y"] < -10000 or st["y"] > 20000):
        st["x"] = st["y"] = None
    st["width"] = max(960, int(st["width"] or 1600))
    st["height"] = max(600, int(st["height"] or 940))
    return st


def _save_window_state(st: dict) -> None:
    try:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        WINDOW_STATE.write_text(json.dumps(st), encoding="utf-8")
    except OSError:
        pass


class Api:
    """Funzioni native richiamabili dalla pagina con window.pywebview.api.*"""

    def __init__(self, url: str = ""):
        self.url = url

    def open_window(self, query: str, title: str = "Kairos", x=None, y=None) -> bool:
        """Finestra aggiuntiva (es. un grafico staccato da spostare su un altro monitor)."""
        import webview

        q = re.sub(r"[^\w=&:.%\-]", "", query or "")
        # dimensioni iniziali per tipo: pannelli laterali stretti, finestre di analisi larghe, grafici medi
        if q.startswith("panel=side:heatmap"):
            w, h, mn = 1500, 900, (640, 420)
        elif q.startswith("panel=side:"):
            w, h, mn = 420, 820, (300, 300)
        elif q.startswith("panel="):
            w, h, mn = 1320, 860, (640, 420)
        else:
            w, h, mn = 1100, 720, (480, 320)
        pos = {}
        try:
            if x is not None and y is not None:
                pos = {"x": int(float(x)) - 40, "y": int(float(y)) - 16}
        except (TypeError, ValueError):
            pos = {}
        win = webview.create_window(title[:80] or "Kairos", f"{self.url}/?{q}&v={APP_VERSION}", js_api=self, width=w, height=h,
                                    min_size=mn, background_color="#000000", **pos)

        def shown():
            _dark_titlebar(win)
            _window_icon(win)
        win.events.shown += shown
        return True

    def close_window(self, query: str) -> bool:
        """Chiude la finestra separata con questo indirizzo (pannello riagganciato alla finestra principale)."""
        import webview

        q = re.sub(r"[^\w=&:.%\-]", "", query or "")
        if not q:
            return False
        for w in list(webview.windows):
            try:
                url = w.get_current_url() or ""
            except Exception:
                url = getattr(w, "real_url", "") or ""
            if url.endswith("?" + q) or ("?" + q) in url:
                w.destroy()
                return True
        return False

    def save_text(self, name: str, content: str) -> str | None:
        """Salva un file di testo (CSV) chiedendo dove, con la finestra di salvataggio di Windows."""
        import webview

        safe = re.sub(r"[^\w.\- ]+", "_", name or "kairos.csv")[:120]
        win = webview.windows[0] if webview.windows else None
        path = None
        if win is not None:
            res = win.create_file_dialog(webview.FileDialog.SAVE, directory=str(Path.home() / "Documents"), save_filename=safe)
            path = res[0] if isinstance(res, (list, tuple)) and res else res
        if not path:
            return None
        Path(path).write_text(content, encoding="utf-8")
        return str(path)

    def open_external(self, url: str) -> bool:
        if isinstance(url, str) and re.match(r"^https?://", url):
            webbrowser.open(url)
            return True
        return False

    def save_screenshot(self, data_url: str, name: str) -> str:
        m = re.match(r"^data:image/png;base64,(.+)$", data_url or "", re.S)
        if not m:
            raise ValueError("immagine non valida")
        safe = re.sub(r"[^\w.\- ]+", "_", name or "kairos.png")[:120]
        if not safe.lower().endswith(".png"):
            safe += ".png"
        folder = Path.home() / "Pictures" / "Kairos"
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / safe
        path.write_bytes(base64.b64decode(m.group(1)))
        return str(path)

    def show_in_folder(self, path: str) -> None:
        p = Path(path)
        if sys.platform == "win32" and p.exists():
            subprocess.Popen(["explorer", "/select,", str(p)])

    def version(self) -> str:
        return APP_VERSION


def _windows_identity() -> None:
    """Voce propria nella barra delle applicazioni, separata da Python."""
    if sys.platform != "win32":
        return
    try:
        import ctypes

        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(APP_ID)
    except Exception:
        pass


def _window_icon(window) -> None:
    """Logo di Kairos sulla finestra e nella barra delle applicazioni (WinForms userebbe quello di Python)."""
    if sys.platform != "win32" or not ICON.exists():
        return
    try:
        import ctypes

        u = ctypes.windll.user32
        u.LoadImageW.restype = ctypes.c_void_p
        u.LoadImageW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_uint, ctypes.c_int, ctypes.c_int, ctypes.c_uint]
        u.SendMessageW.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_void_p, ctypes.c_void_p]
        hwnd = ctypes.c_void_p(int(window.native.Handle.ToInt64()))
        big = u.LoadImageW(None, str(ICON), 1, u.GetSystemMetrics(11), u.GetSystemMetrics(12), 0x10)
        small = u.LoadImageW(None, str(ICON), 1, u.GetSystemMetrics(49), u.GetSystemMetrics(50), 0x10)
        if big:
            u.SendMessageW(hwnd, 0x80, ctypes.c_void_p(1), ctypes.c_void_p(big))      # WM_SETICON, ICON_BIG
        if small:
            u.SendMessageW(hwnd, 0x80, ctypes.c_void_p(0), ctypes.c_void_p(small))    # ICON_SMALL
        try:
            setcl = u.SetClassLongPtrW
            setcl.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p]
            if big:
                setcl(hwnd, -14, ctypes.c_void_p(big))      # GCLP_HICON
            if small:
                setcl(hwnd, -34, ctypes.c_void_p(small))    # GCLP_HICONSM
        except Exception:
            pass
    except Exception:
        pass


def _dark_titlebar(window) -> None:
    if sys.platform != "win32":
        return
    try:
        import ctypes

        hwnd = int(window.native.Handle.ToInt64())
        on = ctypes.c_int(1)
        for attr in (20, 19):  # DWMWA_USE_IMMERSIVE_DARK_MODE (nuovo, vecchio)
            if ctypes.windll.dwmapi.DwmSetWindowAttribute(hwnd, attr, ctypes.byref(on), ctypes.sizeof(on)) == 0:
                break
        # caption nera su Windows 11
        black = ctypes.c_int(0x00000000)
        ctypes.windll.dwmapi.DwmSetWindowAttribute(hwnd, 35, ctypes.byref(black), ctypes.sizeof(black))
    except Exception:
        pass


def _start_server(cfg: dict, port: int, demo: bool):
    import uvicorn

    app = create_app(cfg, demo)
    config = uvicorn.Config(app, host=cfg.get("host", "127.0.0.1"), port=port, log_level="warning")
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, name="kairos-server", daemon=True)
    thread.start()
    return server, thread, app.state.core


def main() -> None:
    _log_to_file_if_windowless()
    ap = argparse.ArgumentParser(description="Kairos")
    ap.add_argument("--demo", action="store_true", help="aggiunge il feed simulato")
    ap.add_argument("--port", type=int)
    ap.add_argument("--debug", action="store_true", help="abilita gli strumenti di sviluppo (F12)")
    args = ap.parse_args()

    cfg = load_config()
    port = args.port or cfg.get("port", 8765)
    url = f"http://127.0.0.1:{port}"
    _windows_identity()

    server = thread = core = None
    if _port_open(port):
        # un Kairos rimasto acceso (es. nell'area di notifica) con una versione diversa: lo spengo e riparto aggiornato
        try:
            import urllib.request
            with urllib.request.urlopen(f"{url}/api/status", timeout=3) as r:
                running = json.loads(r.read().decode("utf-8")).get("version")
            if running and running != APP_VERSION:
                print(f"Kairos {running} ancora acceso: lo riavvio con la {APP_VERSION}", flush=True)
                urllib.request.urlopen(urllib.request.Request(f"{url}/api/shutdown", data=b"", method="POST"), timeout=3).read()
                t0 = time.time()
                while _port_open(port) and time.time() - t0 < 15:
                    time.sleep(0.2)
        except Exception:
            pass
    if not _port_open(port):
        server, thread, core = _start_server(cfg, port, args.demo or os.environ.get("KAIROS_DEMO") == "1")
        t0 = time.time()
        while not _port_open(port):
            if not thread.is_alive() or time.time() - t0 > 40:
                print("Il server di Kairos non e' partito.", flush=True)
                sys.exit(1)
            time.sleep(0.1)
    print(f"Kairos {APP_VERSION} su {url}", flush=True)

    try:
        import webview
    except Exception:
        traceback.print_exc()
        print("Finestra nativa non disponibile: apro Kairos nella finestra app di Edge.", flush=True)
        open_window(url)
        if thread:
            thread.join()
        return

    st = _load_window_state()
    webview.settings["ALLOW_DOWNLOADS"] = True
    webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = True

    window = webview.create_window(
        "Kairos",
        f"{url}/?v={APP_VERSION}",   # indirizzo diverso a ogni versione: la cache della finestra non puo' servire la pagina vecchia
        js_api=Api(url),
        width=st["width"],
        height=st["height"],
        x=st["x"],
        y=st["y"],
        min_size=(960, 600),
        maximized=bool(st["maximized"]),
        background_color="#000000",
    )

    def on_shown():
        _dark_titlebar(window)
        _window_icon(window)

    def on_maximized():
        st["maximized"] = True

    def on_restored():
        st["maximized"] = False

    def on_resized(width, height):
        if not st["maximized"] and width > 400 and height > 300:
            st["width"], st["height"] = width, height

    def on_moved(x, y):
        if not st["maximized"] and x > -10000 and y > -10000:
            st["x"], st["y"] = x, y

    state = {"quitting": False, "hinted": False}
    tray = None

    def quit_app():
        state["quitting"] = True
        _save_window_state(st)
        if tray:
            tray.close()
        for w in list(webview.windows):
            try:
                w.destroy()
            except Exception:
                pass

    def show_app():
        try:
            window.show()
            window.restore()
        except Exception:
            pass

    if core is not None and sys.platform == "win32" and cfg.get("app", {}).get("close_to_tray", True):
        try:
            from .tray import Tray

            tray = Tray(str(ICON), "Kairos", on_open=show_app, on_quit=quit_app)
            if tray.ok:
                def desktop_notify(title, body):
                    # notifica di sistema solo se Kairos non e' gia' in primo piano
                    try:
                        import ctypes

                        fg = ctypes.windll.user32.GetForegroundWindow()
                        if fg and int(window.native.Handle.ToInt64()) == fg:
                            return
                    except Exception:
                        pass
                    tray.notify(title, body)

                core.alerts.notifiers.append(desktop_notify)
                core.shutdown_hooks.append(tray.close)
            else:
                tray = None
        except Exception:
            traceback.print_exc()
            tray = None

    def on_closing():
        _save_window_state(st)
        if tray and not state["quitting"]:
            window.hide()
            if not state["hinted"]:
                state["hinted"] = True
                tray.notify(tr("Kairos è ancora attivo"), tr("Alert e registrazione continuano. Riaprilo dall'icona vicino all'orologio, oppure spegnilo dal suo menu."))
            return False
        return True

    window.events.shown += on_shown
    window.events.maximized += on_maximized
    window.events.restored += on_restored
    window.events.resized += on_resized
    window.events.moved += on_moved
    window.events.closing += on_closing

    try:
        webview.start(
            gui="edgechromium",
            private_mode=False,
            storage_path=str(DATA_DIR / "webview"),
            icon=str(ICON) if ICON.exists() else None,
            debug=args.debug,
        )
    except Exception:
        traceback.print_exc()
        print("Finestra nativa non riuscita: apro Kairos nella finestra app di Edge.", flush=True)
        open_window(url)
        if thread:
            thread.join()
        return

    # finestra chiusa: chiudo il server in modo pulito (salva i tick) e poi esco
    if tray:
        tray.close()
    if server is not None:
        server.should_exit = True
        thread.join(timeout=6)
    os._exit(0)


if __name__ == "__main__":
    main()
