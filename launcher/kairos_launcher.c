/* Kairos Launcher: installa, aggiorna e avvia Kairos.
 *
 * L'app vive in %LOCALAPPDATA%\Kairos. Gli aggiornamenti arrivano dal repo GitHub
 * (file VERSION sul branch main + archivio zip del branch). A ogni aggiornamento
 * restano intatti data\, config.json e l'ambiente Python .venv.
 * Se nel repo c'e' una versione nuova del launcher, il launcher sostituisce se stesso.
 */
#define WIN32_LEAN_AND_MEAN
#define UNICODE
#define _UNICODE
#define COBJMACROS
#include <winsock2.h>
#include <windows.h>
#include <shellapi.h>
#include <urlmon.h>
#include <wininet.h>
#include <dwmapi.h>
#include <stdarg.h>
#include <stdio.h>
#include <wchar.h>

#define REPO L"OrsooTR/Kairos"
#define BRANCH L"main"
#define VERSION_URL L"https://raw.githubusercontent.com/" REPO L"/" BRANCH L"/VERSION"
#define NOTES_URL L"https://raw.githubusercontent.com/" REPO L"/" BRANCH L"/CHANGELOG.md"
#define NOTES_URL_EN L"https://raw.githubusercontent.com/" REPO L"/" BRANCH L"/CHANGELOG.en.md"
#define ZIP_URL L"https://github.com/" REPO L"/archive/refs/heads/" BRANCH L".zip"
#define REPO_URL L"https://github.com/" REPO
#define LAUNCHER_VERSION L"1.4.0"
#define NEW_LAUNCHER L"launcher\\KairosLauncher.exe"

#define WM_APP_REDRAW (WM_APP + 1)
#define WM_APP_CLOSE (WM_APP + 2)
#define WM_APP_RELAUNCH (WM_APP + 3)

enum { OP_CHECK, OP_INSTALL, OP_UPDATE, OP_REINSTALL, OP_LAUNCH, OP_SHUTDOWN };
enum { M_FOLDER = 100, M_LOG, M_SHUTDOWN, M_REINSTALL, M_GITHUB, M_CHECK, M_NOTES, M_LANG_AUTO, M_LANG_IT, M_LANG_EN };

static wchar_t appdir[MAX_PATH], selfpath[MAX_PATH], tmpdir[MAX_PATH];
static int port = 8765;

static CRITICAL_SECTION cs;
static wchar_t status_text[512];
static int status_kind;          /* 0 normale, 1 ok, 2 errore */
static double progress = -1;     /* -1 nascosta, -2 indeterminata, 0..1 */
static wchar_t local_ver[32], remote_ver[32];
static int remote_state;         /* 0 controllo, 1 ok, 2 non raggiungibile */
static volatile LONG busy, checking;
static int running, installed;
static HWND hwnd;
static HANDLE mutex;
static int hover = -1, pressed = -1;
static double sc = 1.0;
static HICON big_icon;
static wchar_t notes[8][200];
static wchar_t notes_ver[32];
static int notes_n;
static int lang_en;              /* 1 = launcher in inglese */
static char lang_pref[8];        /* "" = lingua di Windows, "it", "en" */
#define TR(it, en) (lang_en ? (en) : (it))

/* ---------- utilita' ---------- */

static int file_exists(const wchar_t *p) { DWORD a = GetFileAttributesW(p); return a != INVALID_FILE_ATTRIBUTES && !(a & FILE_ATTRIBUTE_DIRECTORY); }
static int dir_exists(const wchar_t *p) { DWORD a = GetFileAttributesW(p); return a != INVALID_FILE_ATTRIBUTES && (a & FILE_ATTRIBUTE_DIRECTORY); }

static void path_join(wchar_t *out, const wchar_t *a, const wchar_t *b) { _snwprintf(out, MAX_PATH, L"%ls\\%ls", a, b); out[MAX_PATH - 1] = 0; }

static void redraw(void) { if (hwnd) PostMessageW(hwnd, WM_APP_REDRAW, 0, 0); }

static void set_status(int kind, const wchar_t *fmt, ...) {
    va_list ap; va_start(ap, fmt);
    EnterCriticalSection(&cs);
    _vsnwprintf(status_text, 511, fmt, ap); status_text[511] = 0; status_kind = kind;
    LeaveCriticalSection(&cs);
    va_end(ap);
    redraw();
}

static void set_progress(double p) { progress = p; redraw(); }

static int read_small(const wchar_t *path, char *buf, size_t cap) {
    FILE *f = _wfopen(path, L"rb"); if (!f) return 0;
    size_t n = fread(buf, 1, cap - 1, f); fclose(f); buf[n] = 0; return 1;
}

/* Lingua: quella scelta in config.json ("lang"), altrimenti quella di Windows (italiano o inglese). */
static void detect_lang(void) {
    char buf[16384]; wchar_t c[MAX_PATH]; path_join(c, appdir, L"config.json");
    lang_pref[0] = 0;
    if (read_small(c, buf, sizeof buf)) {
        char *q = strstr(buf, "\"lang\"");
        if (q && (q = strchr(q + 6, ':'))) {
            q++; while (*q == ' ' || *q == '\t' || *q == '\r' || *q == '\n') q++;
            if (*q == '"') { q++; int i = 0; while (*q && *q != '"' && i < 7) lang_pref[i++] = *q++; lang_pref[i] = 0; }
        }
    }
    if (!strcmp(lang_pref, "it")) lang_en = 0;
    else if (!strcmp(lang_pref, "en")) lang_en = 1;
    else { lang_pref[0] = 0; lang_en = PRIMARYLANGID(GetUserDefaultUILanguage()) != LANG_ITALIAN; }
}

/* Scrive "lang" in config.json lasciando intatto il resto (chiavi, credenziali cifrate...). */
static int write_lang_file(const char *v) {
    static char buf[262144], out[262144 + 64];
    wchar_t c[MAX_PATH], t[MAX_PATH]; path_join(c, appdir, L"config.json"); path_join(t, appdir, L"config.json.tmp");
    CreateDirectoryW(appdir, NULL);
    size_t n = 0; FILE *f = _wfopen(c, L"rb");
    if (f) { n = fread(buf, 1, sizeof buf - 1, f); fclose(f); }
    if (n >= sizeof buf - 1) return 0;
    buf[n] = 0;
    char val[16]; snprintf(val, sizeof val, "\"%s\"", v);
    char *q = strstr(buf, "\"lang\"");
    if (q) {
        char *s = strchr(q + 6, ':'); if (!s) return 0;
        s++; while (*s == ' ' || *s == '\t' || *s == '\r' || *s == '\n') s++;
        char *e;
        if (*s == '"') { e = strchr(s + 1, '"'); if (!e) return 0; e++; }
        else if (!strncmp(s, "null", 4)) e = s + 4;
        else return 0;
        snprintf(out, sizeof out, "%.*s%s%s", (int)(s - buf), buf, val, e);
    } else {
        char *b = strchr(buf, '{');
        if (!b) snprintf(out, sizeof out, "{\n  \"lang\": %s\n}\n", val);
        else {
            char *s = b + 1; while (*s == ' ' || *s == '\t' || *s == '\r' || *s == '\n') s++;
            snprintf(out, sizeof out, "%.*s\n  \"lang\": %s%s%s", (int)(b + 1 - buf), buf, val, *s == '}' ? "\n" : ",", b + 1);
        }
    }
    f = _wfopen(t, L"wb"); if (!f) return 0;
    size_t L = strlen(out); int ok = fwrite(out, 1, L, f) == L; fclose(f);
    if (!ok || !MoveFileExW(t, c, MOVEFILE_REPLACE_EXISTING)) { DeleteFileW(t); return 0; }
    return 1;
}

static void read_version(const wchar_t *path, wchar_t *out) {
    char b[64]; out[0] = 0;
    if (!read_small(path, b, sizeof b)) return;
    int j = 0;
    for (int i = 0; b[i] && j < 31; i++) if ((b[i] >= '0' && b[i] <= '9') || b[i] == '.') out[j++] = (wchar_t)b[i]; else if (j) break;
    out[j] = 0;
}

static int vercmp(const wchar_t *a, const wchar_t *b) {
    int x[3] = {0}, y[3] = {0};
    swscanf(a, L"%d.%d.%d", &x[0], &x[1], &x[2]); swscanf(b, L"%d.%d.%d", &y[0], &y[1], &y[2]);
    for (int i = 0; i < 3; i++) if (x[i] != y[i]) return x[i] < y[i] ? -1 : 1;
    return 0;
}

/* Legge dal CHANGELOG le voci della versione richiesta (righe "- ..." sotto "## versione"). */
static void load_notes(const wchar_t *path, const wchar_t *ver) {
    char buf[32768];
    if (!ver[0] || !read_small(path, buf, sizeof buf)) return;
    char want[40]; int k = 0;
    for (const wchar_t *v = ver; *v && k < 38; v++) want[k++] = (char)*v;
    want[k] = 0;
    int on = 0, n = 0;
    for (char *line = strtok(buf, "\n"); line; line = strtok(NULL, "\n")) {
        size_t L = strlen(line); if (L && line[L - 1] == '\r') line[L - 1] = 0;
        if (line[0] == '#' && line[1] == '#') { if (on) break; on = strstr(line, want) != NULL; continue; }
        if (on && line[0] == '-' && n < 8) {
            const char *t = line + 1; while (*t == ' ') t++;
            MultiByteToWideChar(CP_UTF8, 0, t, -1, notes[n], 199); notes[n][199] = 0; n++;
        }
    }
    if (n) { EnterCriticalSection(&cs); notes_n = n; wcsncpy(notes_ver, ver, 31); LeaveCriticalSection(&cs); }
}

static void refresh_local(void) {
    wchar_t p[MAX_PATH], v[MAX_PATH], m[MAX_PATH];
    path_join(p, appdir, L"VERSION"); path_join(v, appdir, L".venv\\Scripts\\pythonw.exe"); path_join(m, appdir, L"server\\main.py");
    read_version(p, local_ver);
    installed = file_exists(v) && file_exists(m);
    char buf[16384]; wchar_t c[MAX_PATH]; path_join(c, appdir, L"config.json");
    port = 8765;
    if (read_small(c, buf, sizeof buf)) {
        char *q = strstr(buf, "\"port\"");
        if (q && (q = strchr(q, ':'))) { int n = atoi(q + 1); if (n > 0 && n < 65536) port = n; }
    }
}

static int update_available(void) { return installed && remote_state == 1 && remote_ver[0] && vercmp(local_ver, remote_ver) < 0; }

static int run_wait(const wchar_t *cmd, const wchar_t *cwd, int visible, DWORD *code) {
    wchar_t cl[2048]; wcsncpy(cl, cmd, 2047); cl[2047] = 0;
    STARTUPINFOW si; PROCESS_INFORMATION pi;
    memset(&si, 0, sizeof si); si.cb = sizeof si; memset(&pi, 0, sizeof pi);
    if (!visible) { si.dwFlags = STARTF_USESHOWWINDOW; si.wShowWindow = SW_HIDE; }
    if (!CreateProcessW(NULL, cl, NULL, NULL, FALSE, visible ? CREATE_NEW_CONSOLE : CREATE_NO_WINDOW, NULL, cwd, &si, &pi)) return 0;
    WaitForSingleObject(pi.hProcess, INFINITE);
    DWORD c = 1; GetExitCodeProcess(pi.hProcess, &c); if (code) *code = c;
    CloseHandle(pi.hProcess); CloseHandle(pi.hThread);
    return 1;
}

static void remove_tree(const wchar_t *dir) {
    if (!dir_exists(dir)) return;
    wchar_t cmd[1024]; _snwprintf(cmd, 1023, L"cmd.exe /c rmdir /s /q \"%ls\"", dir); cmd[1023] = 0;
    run_wait(cmd, NULL, 0, NULL);
}

/* ---------- rete locale: server di Kairos ---------- */

/* connessione non bloccante: su Windows un connect verso una porta chiusa puo' durare 1-2 s */
static int server_up(void) {
    SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (s == INVALID_SOCKET) return 0;
    u_long nb = 1; ioctlsocket(s, FIONBIO, &nb);
    struct sockaddr_in a; memset(&a, 0, sizeof a);
    a.sin_family = AF_INET; a.sin_port = htons((u_short)port); a.sin_addr.s_addr = htonl(0x7F000001);
    int ok = connect(s, (struct sockaddr *)&a, sizeof a) == 0;
    if (!ok && WSAGetLastError() == WSAEWOULDBLOCK) {
        fd_set w, e; FD_ZERO(&w); FD_ZERO(&e); FD_SET(s, &w); FD_SET(s, &e);
        struct timeval tv = { 0, 250000 };
        if (select(0, NULL, &w, &e, &tv) > 0 && FD_ISSET(s, &w) && !FD_ISSET(s, &e)) ok = 1;
    }
    closesocket(s);
    return ok;
}

/* POST al server locale; 1 se risponde 200 */
static int http_post(const char *path, const char *body) {
    SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (s == INVALID_SOCKET) return 0;
    struct sockaddr_in a; memset(&a, 0, sizeof a);
    a.sin_family = AF_INET; a.sin_port = htons((u_short)port); a.sin_addr.s_addr = htonl(0x7F000001);
    int ok = 0;
    if (connect(s, (struct sockaddr *)&a, sizeof a) == 0) {
        char req[512];
        snprintf(req, sizeof req, "POST %s HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: %d\r\nConnection: close\r\n\r\n%s",
                 path, (int)strlen(body), body);
        send(s, req, (int)strlen(req), 0);
        char b[512]; int n = recv(s, b, sizeof b - 1, 0);
        if (n > 12) { b[n] = 0; ok = strstr(b, " 200 ") != NULL; }
    }
    closesocket(s);
    return ok;
}

static void server_shutdown(void) {
    http_post("/api/shutdown", "");
    for (int i = 0; i < 80 && server_up(); i++) Sleep(100);
    Sleep(500); /* lascia a Python il tempo di chiudere i file */
}

/* la finestra di Kairos e' aperta? (titolo "Kairos", non il launcher) */
static BOOL CALLBACK find_app_cb(HWND h, LPARAM lp) {
    wchar_t t[64], c[64];
    if (!IsWindowVisible(h)) return TRUE;
    if (!GetWindowTextW(h, t, 64) || wcscmp(t, L"Kairos") != 0) return TRUE;
    GetClassNameW(h, c, 64);
    if (wcscmp(c, L"KairosLauncher") == 0) return TRUE;
    *(HWND *)lp = h;
    return FALSE;
}
static HWND find_app_window(void) { HWND h = NULL; EnumWindows(find_app_cb, (LPARAM)&h); return h; }

static void focus_app(HWND w) {
    if (IsIconic(w)) ShowWindow(w, SW_RESTORE);
    SetForegroundWindow(w);
}

/* ---------- download da GitHub con avanzamento ---------- */

static ULONG dl_total;
static HRESULT STDMETHODCALLTYPE cb_qi(IBindStatusCallback *t, REFIID r, void **o) {
    if (IsEqualIID(r, &IID_IUnknown) || IsEqualIID(r, &IID_IBindStatusCallback)) { *o = t; return S_OK; }
    *o = NULL; return E_NOINTERFACE;
}
static ULONG STDMETHODCALLTYPE cb_ref(IBindStatusCallback *t) { (void)t; return 1; }
static HRESULT STDMETHODCALLTYPE cb_start(IBindStatusCallback *t, DWORD r, IBinding *b) { (void)t; (void)r; (void)b; return S_OK; }
static HRESULT STDMETHODCALLTYPE cb_prio(IBindStatusCallback *t, LONG *p) { (void)t; (void)p; return E_NOTIMPL; }
static HRESULT STDMETHODCALLTYPE cb_low(IBindStatusCallback *t, DWORD r) { (void)t; (void)r; return S_OK; }
static HRESULT STDMETHODCALLTYPE cb_prog(IBindStatusCallback *t, ULONG cur, ULONG max, ULONG code, LPCWSTR txt) {
    (void)t; (void)code; (void)txt;
    if (cur) {
        dl_total = cur;
        if (max && max >= cur) { progress = (double)cur / max; set_status(0, TR(L"Scarico Kairos da GitHub\x2026  %.1f MB", L"Downloading Kairos from GitHub\x2026  %.1f MB"), cur / 1048576.0); }
        else { progress = -2; set_status(0, TR(L"Scarico Kairos da GitHub\x2026  %.1f MB", L"Downloading Kairos from GitHub\x2026  %.1f MB"), cur / 1048576.0); }
    }
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE cb_stop(IBindStatusCallback *t, HRESULT h, LPCWSTR e) { (void)t; (void)h; (void)e; return S_OK; }
static HRESULT STDMETHODCALLTYPE cb_info(IBindStatusCallback *t, DWORD *f, BINDINFO *bi) {
    (void)t; (void)bi;
    *f = BINDF_GETNEWESTVERSION | BINDF_NOWRITECACHE | BINDF_PRAGMA_NO_CACHE | BINDF_RESYNCHRONIZE;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE cb_data(IBindStatusCallback *t, DWORD f, DWORD s, FORMATETC *fe, STGMEDIUM *sm) { (void)t; (void)f; (void)s; (void)fe; (void)sm; return S_OK; }
static HRESULT STDMETHODCALLTYPE cb_obj(IBindStatusCallback *t, REFIID r, IUnknown *u) { (void)t; (void)r; (void)u; return S_OK; }
static IBindStatusCallbackVtbl cb_vt = { cb_qi, cb_ref, cb_ref, cb_start, cb_prio, cb_low, cb_prog, cb_stop, cb_info, cb_data, cb_obj };
static IBindStatusCallback cb_obj_inst = { &cb_vt };

static HRESULT download(const wchar_t *url, const wchar_t *dest, int with_progress) {
    wchar_t u[512];
    _snwprintf(u, 511, L"%ls?t=%lu", url, (unsigned long)GetTickCount()); u[511] = 0;
    DeleteUrlCacheEntryW(u);
    DeleteFileW(dest);
    return URLDownloadToFileW(NULL, u, dest, 0, with_progress ? &cb_obj_inst : NULL);
}

/* ---------- operazioni ---------- */

static void op_check(void) {
    remote_state = 0; redraw();
    wchar_t f[MAX_PATH]; path_join(f, tmpdir, L"VERSION.txt");
    CreateDirectoryW(tmpdir, NULL);
    if (SUCCEEDED(download(VERSION_URL, f, 0))) {
        read_version(f, remote_ver);
        remote_state = remote_ver[0] ? 1 : 2;
    } else remote_state = 2;
    DeleteFileW(f);
    if (remote_state == 1) {
        wchar_t nf[MAX_PATH]; path_join(nf, tmpdir, L"CHANGELOG.txt");
        if (SUCCEEDED(download(TR(NOTES_URL, NOTES_URL_EN), nf, 0))) load_notes(nf, update_available() || !installed ? remote_ver : local_ver);
        DeleteFileW(nf);
    }
    if (!notes_n && installed) { wchar_t lf[MAX_PATH]; path_join(lf, appdir, TR(L"CHANGELOG.md", L"CHANGELOG.en.md")); load_notes(lf, local_ver); }
    if (busy) { redraw(); return; }
    if (remote_state == 2) set_status(2, TR(L"GitHub non raggiungibile: controlla la connessione.", L"GitHub unreachable: check your connection."));
    else if (!installed) set_status(0, TR(L"Kairos %ls \x00e8 pronto da installare.", L"Kairos %ls is ready to install."), remote_ver);
    else if (update_available()) set_status(1, TR(L"Nuova versione %ls disponibile.", L"New version %ls available."), remote_ver);
    else set_status(0, TR(L"Kairos \x00e8 aggiornato.", L"Kairos is up to date."));
}

static int files_equal(const wchar_t *a, const wchar_t *b) {
    FILE *fa = _wfopen(a, L"rb"), *fb = _wfopen(b, L"rb");
    int eq = fa && fb;
    while (eq) {
        int ca = fgetc(fa), cb = fgetc(fb);
        if (ca != cb) eq = 0;
        if (ca == EOF || cb == EOF) break;
    }
    if (fa) fclose(fa);
    if (fb) fclose(fb);
    return eq;
}

static int find_root(const wchar_t *dir, wchar_t *out) {
    wchar_t pat[MAX_PATH]; path_join(pat, dir, L"*");
    WIN32_FIND_DATAW fd; HANDLE h = FindFirstFileW(pat, &fd);
    if (h == INVALID_HANDLE_VALUE) return 0;
    int ok = 0;
    do {
        if ((fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) && wcscmp(fd.cFileName, L".") && wcscmp(fd.cFileName, L"..")) {
            path_join(out, dir, fd.cFileName); ok = 1; break;
        }
    } while (FindNextFileW(h, &fd));
    FindClose(h);
    return ok;
}

/* Scarica il branch main, lo copia in appdir lasciando stare dati e ambiente, aggiorna i pacchetti. */
static int op_deploy(int first) {
    wchar_t zip[MAX_PATH], ext[MAX_PATH], src[MAX_PATH], cmd[2048];
    DWORD code = 0;
    remove_tree(tmpdir);
    CreateDirectoryW(tmpdir, NULL);
    path_join(zip, tmpdir, L"kairos.zip"); path_join(ext, tmpdir, L"src");
    CreateDirectoryW(ext, NULL);

    set_progress(-2); set_status(0, TR(L"Scarico Kairos da GitHub\x2026", L"Downloading Kairos from GitHub\x2026"));
    HRESULT hr = download(ZIP_URL, zip, 1);
    if (FAILED(hr) || !file_exists(zip)) { set_progress(-1); set_status(2, TR(L"Download non riuscito (0x%08lX): controlla la connessione e riprova.", L"Download failed (0x%08lX): check your connection and try again."), (unsigned long)hr); return 0; }

    set_progress(-2); set_status(0, TR(L"Estraggo i file\x2026", L"Extracting files\x2026"));
    _snwprintf(cmd, 2047, L"tar.exe -xf \"%ls\" -C \"%ls\"", zip, ext); cmd[2047] = 0;
    if (!run_wait(cmd, tmpdir, 0, &code) || code != 0 || !find_root(ext, src)) {
        _snwprintf(cmd, 2047, L"powershell.exe -NoProfile -ExecutionPolicy Bypass -Command \"Expand-Archive -LiteralPath '%ls' -DestinationPath '%ls' -Force\"", zip, ext); cmd[2047] = 0;
        if (!run_wait(cmd, tmpdir, 0, &code) || code != 0 || !find_root(ext, src)) { set_progress(-1); set_status(2, TR(L"Non riesco a estrarre l'archivio scaricato.", L"Can't extract the downloaded archive.")); return 0; }
    }

    if (server_up()) { set_status(0, TR(L"Spengo Kairos per aggiornarlo\x2026", L"Shutting down Kairos to update it\x2026")); server_shutdown(); }

    set_status(0, TR(L"Installo i file\x2026", L"Installing files\x2026"));
    CreateDirectoryW(appdir, NULL);
    _snwprintf(cmd, 2047,
        L"robocopy.exe \"%ls\" \"%ls\" /MIR /XD \"%ls\\data\" \"%ls\\.venv\" data .venv __pycache__ node_modules /XF config.json /R:3 /W:1 /NFL /NDL /NJH /NJS /NP",
        src, appdir, appdir, appdir); cmd[2047] = 0;
    if (!run_wait(cmd, appdir, 0, &code) || code >= 8) { set_progress(-1); set_status(2, TR(L"Copia dei file non riuscita (robocopy %lu). Chiudi Kairos e riprova.", L"File copy failed (robocopy %lu). Close Kairos and try again."), (unsigned long)code); return 0; }

    if (first) set_status(0, TR(L"Preparo Python e i pacchetti (la prima volta 2-4 minuti, segui la finestra)\x2026", L"Setting up Python and packages (2-4 minutes the first time, follow the window)\x2026"));
    else set_status(0, TR(L"Aggiorno i pacchetti Python\x2026", L"Updating Python packages\x2026"));
    _snwprintf(cmd, 2047, first ? L"cmd.exe /c Kairos.bat --install" : L"cmd.exe /c Kairos.bat --install --quiet"); cmd[2047] = 0;
    if (!run_wait(cmd, appdir, first, &code) || code != 0) {
        set_progress(-1);
        set_status(2, code == 2 ? TR(L"Python non installato: installalo da python.org e premi di nuovo Installa.", L"Python isn't installed: install it from python.org and press Install again.") : TR(L"Installazione dei pacchetti non riuscita: controlla la connessione e riprova.", L"Package installation failed: check your connection and try again."));
        refresh_local();
        return 0;
    }

    remove_tree(tmpdir);
    refresh_local();
    set_progress(-1);

    /* il launcher stesso e' cambiato? */
    wchar_t nl[MAX_PATH]; path_join(nl, appdir, NEW_LAUNCHER);
    if (file_exists(nl) && !files_equal(nl, selfpath)) {
        wchar_t old[MAX_PATH]; _snwprintf(old, MAX_PATH - 1, L"%ls.old", selfpath); old[MAX_PATH - 1] = 0;
        DeleteFileW(old);
        if (MoveFileExW(selfpath, old, MOVEFILE_REPLACE_EXISTING)) {
            if (CopyFileW(nl, selfpath, FALSE)) return 2;
            MoveFileExW(old, selfpath, MOVEFILE_REPLACE_EXISTING);
        }
    }
    return 1;
}

static void op_launch(void) {
    refresh_local();
    HWND w = find_app_window();
    if (w) { focus_app(w); set_status(1, TR(L"Kairos \x00e8 gi\x00e0 aperto.", L"Kairos is already open.")); Sleep(700); PostMessageW(hwnd, WM_APP_CLOSE, 0, 0); return; }
    set_progress(-2); set_status(0, TR(L"Avvio Kairos\x2026", L"Starting Kairos\x2026"));
    wchar_t cl[MAX_PATH * 2];
    _snwprintf(cl, MAX_PATH * 2 - 1, L"\"%ls\\.venv\\Scripts\\pythonw.exe\" -m server.app", appdir); cl[MAX_PATH * 2 - 1] = 0;
    STARTUPINFOW si; PROCESS_INFORMATION pi;
    memset(&si, 0, sizeof si); si.cb = sizeof si; memset(&pi, 0, sizeof pi);
    if (!CreateProcessW(NULL, cl, NULL, NULL, FALSE, CREATE_NO_WINDOW | DETACHED_PROCESS, NULL, appdir, &si, &pi)) {
        set_progress(-1); set_status(2, TR(L"Impossibile avviare Kairos. Prova \"Reinstalla\" dal menu \x2022\x2022\x2022.", L"Can't start Kairos. Try \"Reinstall files\" from the \x2022\x2022\x2022 menu.")); return;
    }
    CloseHandle(pi.hThread);
    for (int i = 0; i < 900; i++) {            /* fino a 90 secondi: il primo avvio prepara il motore della finestra */
        if (i == 80) set_status(0, TR(L"Avvio Kairos\x2026 (il primo avvio dopo un aggiornamento \x00e8 pi\x00f9 lento)", L"Starting Kairos\x2026 (the first start after an update is slower)"));
        if ((w = find_app_window()) != NULL) {
            CloseHandle(pi.hProcess); set_progress(-1); running = 1;
            focus_app(w); set_status(1, TR(L"Kairos aperto.", L"Kairos open."));
            Sleep(700); PostMessageW(hwnd, WM_APP_CLOSE, 0, 0); return;
        }
        DWORD code; if (GetExitCodeProcess(pi.hProcess, &code) && code != STILL_ACTIVE) break;
        Sleep(100);
    }
    CloseHandle(pi.hProcess);
    set_progress(-1);
    if (server_up()) { set_status(0, TR(L"Kairos \x00e8 acceso ma la finestra non si \x00e8 vista: controlla la barra delle applicazioni o il log (menu \x2022\x2022\x2022).", L"Kairos is running but its window didn't show up: check the taskbar or the log (\x2022\x2022\x2022 menu).")); return; }
    set_status(2, TR(L"Kairos non \x00e8 partito: apri il log dal menu \x2022\x2022\x2022 per il dettaglio.", L"Kairos didn't start: open the log from the \x2022\x2022\x2022 menu for details."));
}

static DWORD WINAPI worker(LPVOID arg) {
    int op = (int)(INT_PTR)arg;
    CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
    switch (op) {
    case OP_CHECK: op_check(); break;
    case OP_INSTALL: case OP_UPDATE: case OP_REINSTALL: {
        int first = !installed;
        int r = op_deploy(first);
        if (r) {
            set_status(1, TR(L"Kairos %ls installato.", L"Kairos %ls installed."), local_ver);
            if (remote_state != 1) { wcscpy(remote_ver, local_ver); remote_state = 1; }
            if (r == 2) { set_status(1, TR(L"Kairos %ls installato. Riavvio il launcher aggiornato\x2026", L"Kairos %ls installed. Restarting the updated launcher\x2026"), local_ver); Sleep(1200); PostMessageW(hwnd, WM_APP_RELAUNCH, first, 0); break; }
            if (first) op_launch();
        }
        break;
    }
    case OP_LAUNCH: op_launch(); break;
    case OP_SHUTDOWN: set_status(0, TR(L"Spengo Kairos\x2026", L"Shutting down Kairos\x2026")); server_shutdown(); running = server_up(); set_status(0, running ? TR(L"Kairos non si \x00e8 spento.", L"Kairos didn't shut down.") : TR(L"Kairos spento.", L"Kairos shut down.")); break;
    }
    CoUninitialize();
    if (op == OP_CHECK) { InterlockedExchange(&checking, 0); redraw(); return 0; }
    InterlockedExchange(&busy, 0);
    redraw();
    return 0;
}

static void start_op(int op) {
    if (op == OP_CHECK) {
        if (InterlockedCompareExchange(&checking, 1, 0) != 0) return;
        HANDLE t = CreateThread(NULL, 0, worker, (LPVOID)(INT_PTR)op, 0, NULL);
        if (t) CloseHandle(t); else InterlockedExchange(&checking, 0);
        return;
    }
    if (InterlockedCompareExchange(&busy, 1, 0) != 0) return;
    HANDLE t = CreateThread(NULL, 0, worker, (LPVOID)(INT_PTR)op, 0, NULL);
    if (t) CloseHandle(t); else InterlockedExchange(&busy, 0);
    redraw();
}

/* ---------- interfaccia ---------- */

#define C_BG RGB(0, 0, 0)
#define C_PANEL RGB(7, 9, 13)
#define C_BORDER RGB(30, 34, 42)
#define C_TEXT RGB(230, 233, 238)
#define C_MUTED RGB(118, 126, 138)
#define C_ACCENT RGB(255, 159, 28)
#define C_UP RGB(31, 210, 134)
#define C_DOWN RGB(255, 61, 87)
#define W_CLIENT 560
#define H_CLIENT 446

static int S(int v) { return (int)(v * sc + 0.5); }

static HFONT mkfont(int px, int weight, const wchar_t *face) {
    return CreateFontW(-S(px), 0, 0, 0, weight, 0, 0, 0, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY, DEFAULT_PITCH, face);
}
static HFONT f_brand, f_small, f_label, f_value, f_btn, f_status;

static void button_rect(int i, RECT *r) {
    int y = S(H_CLIENT - 28 - 44), h = S(44);
    if (i == 0) SetRect(r, S(28), y, S(28 + 262), y + h);
    else if (i == 1) SetRect(r, S(302), y, S(302 + 178), y + h);
    else SetRect(r, S(492), y, S(532), y + h);
}

static int button_enabled(int i) {
    if (busy) return 0;
    if (i == 1) return installed && ((remote_state == 2 && !checking) || update_available());
    return 1;
}

static void fill(HDC dc, const RECT *r, COLORREF c) { HBRUSH b = CreateSolidBrush(c); FillRect(dc, r, b); DeleteObject(b); }
static void frame(HDC dc, const RECT *r, COLORREF c) { HBRUSH b = CreateSolidBrush(c); FrameRect(dc, r, b); DeleteObject(b); }
static void text(HDC dc, HFONT f, COLORREF c, int x, int y, const wchar_t *s) { SelectObject(dc, f); SetTextColor(dc, c); TextOutW(dc, x, y, s, (int)wcslen(s)); }

static void paint(HDC dc, RECT *cr) {
    fill(dc, cr, C_BG);
    SetBkMode(dc, TRANSPARENT);

    /* testata */
    if (big_icon) DrawIconEx(dc, S(28), S(24), big_icon, S(30), S(30), 0, NULL, DI_NORMAL);
    text(dc, f_brand, C_TEXT, S(68), S(24), L"KAIROS");
    text(dc, f_small, C_MUTED, S(68), S(54) - S(2), TR(L"Charting XAUUSD \x00b7 dati gratuiti", L"XAUUSD charting \x00b7 free data"));
    SelectObject(dc, f_small); SetTextColor(dc, C_MUTED);
    RECT rr; SetRect(&rr, S(300), S(28), S(532), S(44));
    DrawTextW(dc, L"LAUNCHER " LAUNCHER_VERSION, -1, &rr, DT_RIGHT | DT_SINGLELINE);
    RECT line; SetRect(&line, S(28), S(76), S(532), S(77)); fill(dc, &line, C_BORDER);

    /* tre celle informative */
    const wchar_t *labels[3] = { TR(L"INSTALLATA", L"INSTALLED"), TR(L"SU GITHUB", L"ON GITHUB"), TR(L"STATO", L"STATUS") };
    wchar_t vals[3][64]; COLORREF cols[3] = { C_TEXT, C_TEXT, C_MUTED };
    wcscpy(vals[0], installed && local_ver[0] ? local_ver : L"\x2014");
    if (remote_state == 0) wcscpy(vals[1], TR(L"controllo\x2026", L"checking\x2026"));
    else if (remote_state == 2) { wcscpy(vals[1], TR(L"non raggiungibile", L"unreachable")); cols[1] = C_DOWN; }
    else { wcscpy(vals[1], remote_ver); if (update_available()) cols[1] = C_ACCENT; }
    if (!installed) wcscpy(vals[2], TR(L"NON INSTALLATO", L"NOT INSTALLED"));
    else if (running) { wcscpy(vals[2], TR(L"\x25cf IN ESECUZIONE", L"\x25cf RUNNING")); cols[2] = C_UP; }
    else wcscpy(vals[2], TR(L"\x25cb SPENTO", L"\x25cb STOPPED"));
    for (int i = 0; i < 3; i++) {
        RECT c; SetRect(&c, S(28 + i * 172), S(96), S(28 + i * 172 + 160), S(156));
        fill(dc, &c, C_PANEL); frame(dc, &c, C_BORDER);
        text(dc, f_label, C_MUTED, c.left + S(12), c.top + S(10), labels[i]);
        text(dc, f_value, cols[i], c.left + S(12), c.top + S(28), vals[i]);
    }

    /* novita' della versione */
    RECT nb; SetRect(&nb, S(28), S(168), S(532), S(296));
    fill(dc, &nb, C_PANEL); frame(dc, &nb, C_BORDER);
    EnterCriticalSection(&cs);
    {
        wchar_t head[64];
        if (notes_n) _snwprintf(head, 63, TR(L"NOVIT\x00c0 DI KAIROS %ls", L"WHAT'S NEW IN KAIROS %ls"), notes_ver); else wcscpy(head, TR(L"NOVIT\x00c0", L"WHAT'S NEW"));
        head[63] = 0;
        text(dc, f_label, C_ACCENT, nb.left + S(12), nb.top + S(10), head);
        SelectObject(dc, f_small); SetTextColor(dc, C_TEXT);
        if (!notes_n) { SetTextColor(dc, C_MUTED); TextOutW(dc, nb.left + S(12), nb.top + S(30), TR(L"Le note di versione compaiono dopo il controllo degli aggiornamenti.", L"Release notes appear after checking for updates."), (int)wcslen(TR(L"Le note di versione compaiono dopo il controllo degli aggiornamenti.", L"Release notes appear after checking for updates."))); }
        for (int i = 0; i < notes_n && i < 6; i++) {
            RECT lr; SetRect(&lr, nb.left + S(24), nb.top + S(28) + S(16) * i, nb.right - S(10), nb.top + S(28) + S(16) * (i + 1));
            SetTextColor(dc, C_ACCENT); TextOutW(dc, nb.left + S(12), lr.top, L"\x25aa", 1);
            SetTextColor(dc, C_TEXT); DrawTextW(dc, notes[i], -1, &lr, DT_LEFT | DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX);
        }
    }
    LeaveCriticalSection(&cs);

    /* stato e avanzamento */
    EnterCriticalSection(&cs);
    COLORREF sc_col = status_kind == 2 ? C_DOWN : status_kind == 1 ? C_UP : C_MUTED;
    SelectObject(dc, f_status); SetTextColor(dc, sc_col);
    RECT st; SetRect(&st, S(28), S(304), S(532), S(336));
    DrawTextW(dc, status_text, -1, &st, DT_LEFT | DT_WORDBREAK | DT_END_ELLIPSIS);
    LeaveCriticalSection(&cs);
    RECT pb; SetRect(&pb, S(28), S(342), S(532), S(342) + S(3));
    if (progress != -1) {
        fill(dc, &pb, C_BORDER);
        RECT pf = pb;
        if (progress >= 0) pf.right = pb.left + (int)((pb.right - pb.left) * progress);
        else { int w = (pb.right - pb.left) / 4, off = (int)((GetTickCount() / 4) % (pb.right - pb.left + w)) - w; pf.left = pb.left + (off < 0 ? 0 : off); pf.right = pb.left + off + w; if (pf.right > pb.right) pf.right = pb.right; }
        fill(dc, &pf, C_ACCENT);
    }

    /* pulsanti */
    wchar_t b0[64], b1[64];
    wcscpy(b0, !installed ? TR(L"INSTALLA KAIROS", L"INSTALL KAIROS") : TR(L"AVVIA KAIROS", L"LAUNCH KAIROS"));
    if (!installed) wcscpy(b1, TR(L"AGGIORNA", L"UPDATE"));
    else if (remote_state == 0) wcscpy(b1, TR(L"CONTROLLO\x2026", L"CHECKING\x2026"));
    else if (remote_state == 2) wcscpy(b1, TR(L"RIPROVA", L"RETRY"));
    else if (update_available()) _snwprintf(b1, 63, TR(L"AGGIORNA A %ls", L"UPDATE TO %ls"), remote_ver);
    else wcscpy(b1, TR(L"AGGIORNATO", L"UP TO DATE"));
    const wchar_t *lbl[3] = { b0, b1, L"\x2022\x2022\x2022" };
    for (int i = 0; i < 3; i++) {
        RECT r; button_rect(i, &r);
        int en = button_enabled(i), hv = en && hover == i, pr = en && pressed == i;
        int primary = i == 0 || (i == 1 && update_available());
        COLORREF bg, fg, bd;
        if (primary && en) { bg = pr ? RGB(214, 130, 18) : hv ? RGB(255, 178, 74) : C_ACCENT; fg = RGB(0, 0, 0); bd = bg; }
        else { bg = hv ? RGB(18, 22, 30) : C_PANEL; fg = en ? C_TEXT : RGB(70, 76, 86); bd = hv ? RGB(60, 66, 78) : C_BORDER; }
        fill(dc, &r, bg); frame(dc, &r, bd);
        SelectObject(dc, f_btn); SetTextColor(dc, fg);
        DrawTextW(dc, lbl[i], -1, &r, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
    }
}

static int hit(int x, int y) {
    POINT p = { x, y };
    for (int i = 0; i < 3; i++) { RECT r; button_rect(i, &r); if (PtInRect(&r, p)) return i; }
    return -1;
}

static void set_lang(const char *v) {
    char body[48]; snprintf(body, sizeof body, "{\"lang\": \"%s\"}", v);
    int ok = (installed && server_up() && http_post("/api/lang", body)) || write_lang_file(v);
    detect_lang();
    if (!ok) { set_status(2, TR(L"Non riesco a salvare la lingua in config.json.", L"Can't save the language to config.json.")); return; }
    notes_n = 0; start_op(OP_CHECK);
    if (find_app_window()) set_status(1, TR(L"Lingua cambiata: Kairos la applica quando torni sulla sua finestra.", L"Language changed: Kairos applies it when you switch back to its window."));
    else set_status(1, TR(L"Lingua cambiata.", L"Language changed."));
    InvalidateRect(hwnd, NULL, FALSE);
}

static void show_menu(void) {
    RECT r; button_rect(2, &r);
    POINT p = { r.right, r.bottom }; ClientToScreen(hwnd, &p);
    HMENU m = CreatePopupMenu();
    UINT dis = busy ? MF_GRAYED : 0;
    AppendMenuW(m, MF_STRING | dis, M_CHECK, TR(L"Controlla aggiornamenti", L"Check for updates"));
    AppendMenuW(m, MF_STRING | (installed ? 0 : MF_GRAYED) | dis, M_REINSTALL, TR(L"Reinstalla i file (dati e impostazioni restano)", L"Reinstall files (data and settings are kept)"));
    AppendMenuW(m, MF_STRING | (running ? 0 : MF_GRAYED) | dis, M_SHUTDOWN, TR(L"Spegni Kairos", L"Shut down Kairos"));
    AppendMenuW(m, MF_SEPARATOR, 0, NULL);
    AppendMenuW(m, MF_STRING | (dir_exists(appdir) ? 0 : MF_GRAYED), M_FOLDER, TR(L"Apri la cartella di Kairos", L"Open the Kairos folder"));
    AppendMenuW(m, MF_STRING | (installed ? 0 : MF_GRAYED), M_LOG, TR(L"Apri il log", L"Open the log"));
    AppendMenuW(m, MF_STRING, M_NOTES, TR(L"Tutte le novit\x00e0 (CHANGELOG)", L"All release notes (CHANGELOG)"));
    AppendMenuW(m, MF_STRING, M_GITHUB, TR(L"Apri il repo su GitHub", L"Open the repo on GitHub"));
    AppendMenuW(m, MF_SEPARATOR, 0, NULL);
    HMENU lm = CreatePopupMenu();
    AppendMenuW(lm, MF_STRING | (!lang_pref[0] ? MF_CHECKED : 0), M_LANG_AUTO, TR(L"Automatica (lingua di Windows)", L"Automatic (Windows language)"));
    AppendMenuW(lm, MF_STRING | (!strcmp(lang_pref, "it") ? MF_CHECKED : 0), M_LANG_IT, L"Italiano");
    AppendMenuW(lm, MF_STRING | (!strcmp(lang_pref, "en") ? MF_CHECKED : 0), M_LANG_EN, L"English");
    AppendMenuW(m, MF_POPUP | dis, (UINT_PTR)lm, TR(L"Lingua", L"Language"));
    TrackPopupMenu(m, TPM_RIGHTALIGN | TPM_TOPALIGN, p.x, p.y, 0, hwnd, NULL);
    DestroyMenu(m);
}

static void click(int i) {
    if (!button_enabled(i)) return;
    if (i == 0) start_op(installed ? OP_LAUNCH : OP_INSTALL);
    else if (i == 1) start_op(remote_state == 2 ? OP_CHECK : OP_UPDATE);
    else show_menu();
}

static LRESULT CALLBACK wndproc(HWND h, UINT msg, WPARAM wp, LPARAM lp) {
    switch (msg) {
    case WM_PAINT: {
        PAINTSTRUCT ps; HDC dc = BeginPaint(h, &ps);
        RECT cr; GetClientRect(h, &cr);
        HDC mem = CreateCompatibleDC(dc); HBITMAP bmp = CreateCompatibleBitmap(dc, cr.right, cr.bottom);
        HGDIOBJ old = SelectObject(mem, bmp);
        paint(mem, &cr);
        BitBlt(dc, 0, 0, cr.right, cr.bottom, mem, 0, 0, SRCCOPY);
        SelectObject(mem, old); DeleteObject(bmp); DeleteDC(mem);
        EndPaint(h, &ps); return 0;
    }
    case WM_ERASEBKGND: return 1;
    case WM_MOUSEMOVE: {
        int n = hit((short)LOWORD(lp), (short)HIWORD(lp));
        if (n != hover) { hover = n; InvalidateRect(h, NULL, FALSE); }
        TRACKMOUSEEVENT t = { sizeof t, TME_LEAVE, h, 0 }; TrackMouseEvent(&t);
        SetCursor(LoadCursorW(NULL, n >= 0 && button_enabled(n) ? IDC_HAND : IDC_ARROW));
        return 0;
    }
    case WM_SETCURSOR: if (LOWORD(lp) == HTCLIENT) return TRUE; break;
    case WM_MOUSELEAVE: hover = -1; pressed = -1; InvalidateRect(h, NULL, FALSE); return 0;
    case WM_LBUTTONDOWN: pressed = hit((short)LOWORD(lp), (short)HIWORD(lp)); SetCapture(h); InvalidateRect(h, NULL, FALSE); return 0;
    case WM_LBUTTONUP: {
        int n = hit((short)LOWORD(lp), (short)HIWORD(lp)); ReleaseCapture();
        int p = pressed; pressed = -1; InvalidateRect(h, NULL, FALSE);
        if (n >= 0 && n == p) click(n);
        return 0;
    }
    case WM_KEYDOWN: if (wp == VK_RETURN) click(0); else if (wp == VK_ESCAPE) DestroyWindow(h); return 0;
    case WM_COMMAND:
        switch (LOWORD(wp)) {
        case M_CHECK: start_op(OP_CHECK); break;
        case M_REINSTALL: start_op(OP_REINSTALL); break;
        case M_SHUTDOWN: start_op(OP_SHUTDOWN); break;
        case M_FOLDER: ShellExecuteW(NULL, L"open", appdir, NULL, NULL, SW_SHOWNORMAL); break;
        case M_LOG: {
            wchar_t lg[MAX_PATH]; path_join(lg, appdir, L"data\\kairos.log");
            if (file_exists(lg)) ShellExecuteW(NULL, L"open", L"notepad.exe", lg, NULL, SW_SHOWNORMAL);
            else set_status(0, TR(L"Il log non c'\x00e8 ancora: si crea al primo avvio senza console.", L"There's no log yet: it's created on the first start without a console."));
            break;
        }
        case M_GITHUB: ShellExecuteW(NULL, L"open", REPO_URL, NULL, NULL, SW_SHOWNORMAL); break;
        case M_NOTES: ShellExecuteW(NULL, L"open", TR(REPO_URL L"/blob/" BRANCH L"/CHANGELOG.md", REPO_URL L"/blob/" BRANCH L"/CHANGELOG.en.md"), NULL, NULL, SW_SHOWNORMAL); break;
        case M_LANG_AUTO: set_lang(""); break;
        case M_LANG_IT: set_lang("it"); break;
        case M_LANG_EN: set_lang("en"); break;
        }
        return 0;
    case WM_TIMER: {
        if (wp == 1) { int r = installed && server_up(); if (r != running) { running = r; InvalidateRect(h, NULL, FALSE); } }
        else if (progress == -2) InvalidateRect(h, NULL, FALSE);
        return 0;
    }
    case WM_APP_REDRAW: InvalidateRect(h, NULL, FALSE); return 0;
    case WM_APP_CLOSE: DestroyWindow(h); return 0;
    case WM_APP_RELAUNCH:
        if (mutex) { CloseHandle(mutex); mutex = NULL; }
        ShellExecuteW(NULL, L"open", selfpath, wp ? L"--updated --launch" : L"--updated", NULL, SW_SHOWNORMAL);
        DestroyWindow(h); return 0;
    case WM_DESTROY: PostQuitMessage(0); return 0;
    }
    return DefWindowProcW(h, msg, wp, lp);
}

int WINAPI WinMain(HINSTANCE inst, HINSTANCE prev, LPSTR cmdline, int show) {
    (void)prev;
    mutex = CreateMutexW(NULL, TRUE, L"KairosLauncher.SingleInstance");
    if (GetLastError() == ERROR_ALREADY_EXISTS) {
        HWND other = FindWindowW(L"KairosLauncher", NULL);
        if (other) { ShowWindow(other, SW_RESTORE); SetForegroundWindow(other); }
        return 0;
    }
    SetProcessDPIAware();
    InitializeCriticalSection(&cs);
    WSADATA wsa; WSAStartup(MAKEWORD(2, 2), &wsa);

    GetModuleFileNameW(NULL, selfpath, MAX_PATH);
    { wchar_t old[MAX_PATH]; _snwprintf(old, MAX_PATH - 1, L"%ls.old", selfpath); old[MAX_PATH - 1] = 0; DeleteFileW(old); }
    wchar_t la[MAX_PATH];
    if (!GetEnvironmentVariableW(L"LOCALAPPDATA", la, MAX_PATH)) wcscpy(la, L"C:\\");
    path_join(appdir, la, L"Kairos");
    wchar_t tp[MAX_PATH]; GetTempPathW(MAX_PATH, tp);
    _snwprintf(tmpdir, MAX_PATH - 1, L"%lskairos-update", tp); tmpdir[MAX_PATH - 1] = 0;
    refresh_local(); detect_lang();
    running = installed && server_up();
    int updated = cmdline && strstr(cmdline, "--updated") != NULL;
    int launch_after = cmdline && strstr(cmdline, "--launch") != NULL;
    if (updated) set_status(1, TR(L"Launcher aggiornato.", L"Launcher updated."));
    else set_status(0, TR(L"Controllo gli aggiornamenti\x2026", L"Checking for updates\x2026"));

    HDC sdc = GetDC(NULL); sc = GetDeviceCaps(sdc, LOGPIXELSY) / 96.0; ReleaseDC(NULL, sdc);
    f_brand = mkfont(24, FW_BOLD, L"Segoe UI");
    f_small = mkfont(12, FW_NORMAL, L"Segoe UI");
    f_label = mkfont(11, FW_SEMIBOLD, L"Segoe UI");
    f_value = mkfont(17, FW_SEMIBOLD, L"Consolas");
    f_btn = mkfont(13, FW_BOLD, L"Segoe UI");
    f_status = mkfont(13, FW_NORMAL, L"Segoe UI");
    big_icon = (HICON)LoadImageW(inst, MAKEINTRESOURCEW(1), IMAGE_ICON, S(30), S(30), LR_DEFAULTCOLOR);

    WNDCLASSEXW wc; memset(&wc, 0, sizeof wc);
    wc.cbSize = sizeof wc; wc.lpfnWndProc = wndproc; wc.hInstance = inst; wc.lpszClassName = L"KairosLauncher";
    wc.hCursor = LoadCursorW(NULL, IDC_ARROW); wc.hbrBackground = (HBRUSH)GetStockObject(BLACK_BRUSH);
    wc.hIcon = LoadIconW(inst, MAKEINTRESOURCEW(1));
    wc.hIconSm = (HICON)LoadImageW(inst, MAKEINTRESOURCEW(1), IMAGE_ICON, 16, 16, 0);
    RegisterClassExW(&wc);

    DWORD style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX;
    RECT r = { 0, 0, S(W_CLIENT), S(H_CLIENT) }; AdjustWindowRect(&r, style, FALSE);
    int w = r.right - r.left, h = r.bottom - r.top;
    RECT wa; SystemParametersInfoW(SPI_GETWORKAREA, 0, &wa, 0);
    hwnd = CreateWindowExW(0, wc.lpszClassName, L"Kairos Launcher", style,
                           wa.left + (wa.right - wa.left - w) / 2, wa.top + (wa.bottom - wa.top - h) / 2, w, h, NULL, NULL, inst, NULL);
    BOOL dark = TRUE;
    if (FAILED(DwmSetWindowAttribute(hwnd, 20, &dark, sizeof dark))) DwmSetWindowAttribute(hwnd, 19, &dark, sizeof dark);
    ShowWindow(hwnd, show);
    UpdateWindow(hwnd);
    SetTimer(hwnd, 1, 1500, NULL);
    SetTimer(hwnd, 2, 30, NULL);

    if (launch_after && installed) { wcscpy(remote_ver, local_ver); remote_state = 1; start_op(OP_LAUNCH); }
    else start_op(OP_CHECK);

    MSG m;
    while (GetMessageW(&m, NULL, 0, 0)) { TranslateMessage(&m); DispatchMessageW(&m); }
    if (mutex) CloseHandle(mutex);
    WSACleanup();
    return 0;
}
