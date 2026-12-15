@echo off
rem Kairos: installazione automatica e avvio con console (utile per vedere i messaggi).
rem Per l'uso normale usa "Kairos Launcher" sul Desktop.
rem   Kairos.bat                   avvia il server con la console visibile
rem   Kairos.bat --install         prepara Python e i pacchetti, poi esce (usato dal launcher)
rem   Kairos.bat --install --quiet come sopra, senza pause in caso di errore
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
title Kairos

set "INSTALL="
set "QUIET="
if /i "%~1"=="--install" set "INSTALL=1"
if /i "%~2"=="--quiet" set "QUIET=1"

if exist ".venv\Scripts\python.exe" (
  if defined INSTALL goto :deps
  goto :ready
)

echo ============================================================
echo   KAIROS - prima installazione
echo ============================================================
echo.

rem ---- 1. cerca un Python compatibile (3.12, 3.13, 3.11) gia' installato
set "PYEXE="
for %%V in (3.12 3.13 3.11) do (
  if not defined PYEXE (
    for /f "delims=" %%P in ('py -%%V -c "import sys;print(sys.executable)" 2^>nul') do set "PYEXE=%%P"
  )
)
for %%D in ("%LOCALAPPDATA%\Programs\Python\Python312" "%LOCALAPPDATA%\Programs\Python\Python313" "%ProgramFiles%\Python312" "%ProgramFiles%\Python313") do (
  if not defined PYEXE if exist "%%~D\python.exe" set "PYEXE=%%~D\python.exe"
)

rem ---- 2. se manca, installa Python 3.12 solo per questo utente (non servono permessi di amministratore)
if not defined PYEXE (
  echo Python non trovato: lo installo io ^(Python 3.12.10, circa 25 MB^)...
  where winget >nul 2>nul
  if !errorlevel!==0 (
    echo   - installazione tramite winget...
    winget install -e --id Python.Python.3.12 --scope user --silent --accept-package-agreements --accept-source-agreements --disable-interactivity
  )
  if exist "%LOCALAPPDATA%\Programs\Python\Python312\python.exe" set "PYEXE=%LOCALAPPDATA%\Programs\Python\Python312\python.exe"
)
if not defined PYEXE (
  echo   - scarico l'installer ufficiale da python.org...
  set "PYSETUP=%TEMP%\python-3.12.10-amd64.exe"
  powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol='Tls12'; Invoke-WebRequest -UseBasicParsing 'https://www.python.org/ftp/python/3.12.10/python-3.12.10-amd64.exe' -OutFile '!PYSETUP!'"
  if not exist "!PYSETUP!" goto :nopython
  echo   - installo Python in modalita' silenziosa...
  "!PYSETUP!" /quiet InstallAllUsers=0 PrependPath=1 Include_launcher=1 Include_test=0 Include_doc=0 Shortcuts=0
  del "!PYSETUP!" >nul 2>nul
  if exist "%LOCALAPPDATA%\Programs\Python\Python312\python.exe" set "PYEXE=%LOCALAPPDATA%\Programs\Python\Python312\python.exe"
)
if not defined PYEXE goto :nopython
echo Python pronto: !PYEXE!
echo.

rem ---- 3. ambiente di Kairos
echo Creo l'ambiente di Kairos...
"!PYEXE!" -m venv .venv
if errorlevel 1 goto :fail
".venv\Scripts\python.exe" -m pip install --upgrade pip --disable-pip-version-check -q

:deps
rem ---- 4. pacchetti (veloce se sono gia' tutti presenti)
echo Installo i pacchetti di Kairos...
".venv\Scripts\python.exe" -m pip install -r server\requirements.txt --disable-pip-version-check -q
if errorlevel 1 goto :fail
echo Pacchetti pronti.
if defined INSTALL exit /b 0

:ready
".venv\Scripts\python.exe" -m server.main %*
if errorlevel 1 pause
exit /b 0

:nopython
echo.
echo Non sono riuscito a installare Python in automatico.
echo Installalo a mano da https://www.python.org/downloads/ (spunta "Add python.exe to PATH")
echo e poi riapri Kairos.
if not defined QUIET pause
exit /b 2

:fail
echo.
echo Installazione dei pacchetti non riuscita: controlla la connessione a internet e riprova.
echo Se il problema resta, cancella la cartella .venv e riapri Kairos.
if not defined QUIET pause
exit /b 1
