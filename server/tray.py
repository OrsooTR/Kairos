"""Icona di Kairos nell'area di notifica di Windows, con menu e notifiche di sistema.

Scritta con ctypes sulle API Win32 (Shell_NotifyIconW): nessuna dipendenza in piu'.
Le notifiche (balloon) su Windows 10 e 11 compaiono come notifiche di sistema con l'icona di Kairos.
"""
from __future__ import annotations

import sys
import threading

from .i18n import tr

if sys.platform == "win32":
    import ctypes
    from ctypes import wintypes as W

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    shell32 = ctypes.WinDLL("shell32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    LRESULT = ctypes.c_ssize_t
    WNDPROC = ctypes.WINFUNCTYPE(LRESULT, W.HWND, W.UINT, W.WPARAM, W.LPARAM)

    class WNDCLASSW(ctypes.Structure):
        _fields_ = [("style", W.UINT), ("lpfnWndProc", WNDPROC), ("cbClsExtra", ctypes.c_int), ("cbWndExtra", ctypes.c_int),
                    ("hInstance", W.HINSTANCE), ("hIcon", W.HICON), ("hCursor", W.HANDLE), ("hbrBackground", W.HBRUSH),
                    ("lpszMenuName", W.LPCWSTR), ("lpszClassName", W.LPCWSTR)]

    class GUID(ctypes.Structure):
        _fields_ = [("Data1", ctypes.c_ulong), ("Data2", ctypes.c_ushort), ("Data3", ctypes.c_ushort), ("Data4", ctypes.c_ubyte * 8)]

    class NOTIFYICONDATAW(ctypes.Structure):
        _fields_ = [("cbSize", W.DWORD), ("hWnd", W.HWND), ("uID", W.UINT), ("uFlags", W.UINT), ("uCallbackMessage", W.UINT),
                    ("hIcon", W.HICON), ("szTip", W.WCHAR * 128), ("dwState", W.DWORD), ("dwStateMask", W.DWORD),
                    ("szInfo", W.WCHAR * 256), ("uVersion", W.UINT), ("szInfoTitle", W.WCHAR * 64), ("dwInfoFlags", W.DWORD),
                    ("guidItem", GUID), ("hBalloonIcon", W.HICON)]

    user32.DefWindowProcW.restype = LRESULT
    user32.DefWindowProcW.argtypes = [W.HWND, W.UINT, W.WPARAM, W.LPARAM]
    user32.CreateWindowExW.restype = W.HWND
    user32.CreateWindowExW.argtypes = [W.DWORD, W.LPCWSTR, W.LPCWSTR, W.DWORD, ctypes.c_int, ctypes.c_int, ctypes.c_int,
                                       ctypes.c_int, W.HWND, W.HMENU, W.HINSTANCE, W.LPVOID]
    user32.LoadImageW.restype = W.HANDLE
    user32.LoadImageW.argtypes = [W.HINSTANCE, W.LPCWSTR, W.UINT, ctypes.c_int, ctypes.c_int, W.UINT]
    user32.CreatePopupMenu.restype = W.HMENU
    user32.AppendMenuW.argtypes = [W.HMENU, W.UINT, ctypes.c_size_t, W.LPCWSTR]
    user32.TrackPopupMenu.argtypes = [W.HMENU, W.UINT, ctypes.c_int, ctypes.c_int, ctypes.c_int, W.HWND, W.LPVOID]
    user32.PostMessageW.argtypes = [W.HWND, W.UINT, W.WPARAM, W.LPARAM]
    user32.GetForegroundWindow.restype = W.HWND
    shell32.Shell_NotifyIconW.argtypes = [W.DWORD, ctypes.POINTER(NOTIFYICONDATAW)]
    kernel32.GetModuleHandleW.restype = W.HMODULE

    WM_APP = 0x8000
    WM_TRAY = WM_APP + 1
    WM_NOTIFY_REQ = WM_APP + 2
    WM_QUIT_REQ = WM_APP + 3
    WM_COMMAND, WM_DESTROY, WM_LBUTTONUP, WM_LBUTTONDBLCLK, WM_RBUTTONUP = 0x0111, 0x0002, 0x0202, 0x0203, 0x0205
    NIM_ADD, NIM_MODIFY, NIM_DELETE = 0, 1, 2
    NIF_MESSAGE, NIF_ICON, NIF_TIP, NIF_INFO = 1, 2, 4, 16
    NIIF_USER, NIIF_LARGE_ICON = 4, 0x20
    IMAGE_ICON, LR_LOADFROMFILE, LR_DEFAULTSIZE = 1, 0x10, 0x40
    TPM_RIGHTBUTTON, TPM_BOTTOMALIGN = 0x2, 0x20
    MF_STRING, MF_SEPARATOR = 0, 0x800
    ID_OPEN, ID_QUIT = 1001, 1002


class Tray:
    """Avvia un thread con una finestra nascosta che riceve gli eventi dell'icona."""

    def __init__(self, icon_path: str, tooltip: str, on_open, on_quit):
        self.icon_path, self.tooltip, self.on_open, self.on_quit = icon_path, tooltip, on_open, on_quit
        self.hwnd = None
        self.ok = False
        self._queue: list[tuple[str, str]] = []
        self._ready = threading.Event()
        if sys.platform != "win32":
            return
        threading.Thread(target=self._loop, name="kairos-tray", daemon=True).start()
        self._ready.wait(5)

    def _nid(self) -> "NOTIFYICONDATAW":
        nid = NOTIFYICONDATAW()
        nid.cbSize = ctypes.sizeof(NOTIFYICONDATAW)
        nid.hWnd = self.hwnd
        nid.uID = 1
        return nid

    def _loop(self) -> None:
        try:
            hinst = kernel32.GetModuleHandleW(None)

            def proc(hwnd, msg, wp, lp):
                if msg == WM_TRAY:
                    if lp in (WM_LBUTTONUP, WM_LBUTTONDBLCLK):
                        self._safe(self.on_open)
                    elif lp == WM_RBUTTONUP:
                        self._menu()
                    return 0
                if msg == WM_COMMAND:
                    if (wp & 0xFFFF) == ID_OPEN:
                        self._safe(self.on_open)
                    elif (wp & 0xFFFF) == ID_QUIT:
                        self._safe(self.on_quit)
                    return 0
                if msg == WM_NOTIFY_REQ:
                    while self._queue:
                        self._show(*self._queue.pop(0))
                    return 0
                if msg == WM_QUIT_REQ:
                    shell32.Shell_NotifyIconW(NIM_DELETE, ctypes.byref(self._nid()))
                    user32.DestroyWindow(hwnd)
                    return 0
                if msg == WM_DESTROY:
                    user32.PostQuitMessage(0)
                    return 0
                return user32.DefWindowProcW(hwnd, msg, wp, lp)

            self._proc = WNDPROC(proc)  # riferimento tenuto vivo
            wc = WNDCLASSW()
            wc.lpfnWndProc = self._proc
            wc.hInstance = hinst
            wc.lpszClassName = "KairosTray"
            user32.RegisterClassW(ctypes.byref(wc))
            self.hwnd = user32.CreateWindowExW(0, "KairosTray", "Kairos tray", 0, 0, 0, 0, 0, None, None, hinst, None)
            self.hicon = user32.LoadImageW(None, self.icon_path, IMAGE_ICON, 0, 0, LR_LOADFROMFILE | LR_DEFAULTSIZE)
            nid = self._nid()
            nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP
            nid.uCallbackMessage = WM_TRAY
            nid.hIcon = self.hicon
            nid.szTip = self.tooltip[:127]
            self.ok = bool(shell32.Shell_NotifyIconW(NIM_ADD, ctypes.byref(nid)))
        except Exception as exc:
            print(f"[tray] non disponibile: {exc}")
            self.ok = False
        finally:
            self._ready.set()
        if not self.ok:
            return
        msg = W.MSG()
        while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
            user32.TranslateMessage(ctypes.byref(msg))
            user32.DispatchMessageW(ctypes.byref(msg))

    @staticmethod
    def _safe(fn) -> None:
        try:
            fn()
        except Exception as exc:
            print(f"[tray] {exc}")

    def _menu(self) -> None:
        m = user32.CreatePopupMenu()
        user32.AppendMenuW(m, MF_STRING, ID_OPEN, tr("Apri la finestra di Kairos"))
        user32.AppendMenuW(m, MF_SEPARATOR, 0, None)
        user32.AppendMenuW(m, MF_STRING, ID_QUIT, tr("Spegni Kairos"))
        pt = W.POINT()
        user32.GetCursorPos(ctypes.byref(pt))
        user32.SetForegroundWindow(self.hwnd)
        user32.TrackPopupMenu(m, TPM_RIGHTBUTTON | TPM_BOTTOMALIGN, pt.x, pt.y, 0, self.hwnd, None)
        user32.PostMessageW(self.hwnd, 0, 0, 0)
        user32.DestroyMenu(m)

    def _show(self, title: str, text: str) -> None:
        nid = self._nid()
        nid.uFlags = NIF_INFO
        nid.szInfoTitle = title[:63]
        nid.szInfo = text[:255]
        nid.dwInfoFlags = NIIF_USER | NIIF_LARGE_ICON
        nid.hBalloonIcon = self.hicon
        shell32.Shell_NotifyIconW(NIM_MODIFY, ctypes.byref(nid))

    def notify(self, title: str, text: str) -> None:
        if not self.ok:
            return
        self._queue.append((title, text))
        user32.PostMessageW(self.hwnd, WM_NOTIFY_REQ, 0, 0)

    def close(self) -> None:
        if self.ok:
            user32.PostMessageW(self.hwnd, WM_QUIT_REQ, 0, 0)
            self.ok = False
