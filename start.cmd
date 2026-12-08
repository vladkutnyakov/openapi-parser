@echo off
rem Launch the web build as an app window.
rem Usage: start.cmd            - run (builds only when dist is missing)
rem        start.cmd --build    - rebuild dist first
rem ASCII only, CRLF only: cmd on Windows 10 splits lines of a batch file
rem after `chcp 65001`, so non-ASCII text here corrupts parsing.
setlocal
cd /d "%~dp0"

if /i "%~1"=="--build" goto build
if not exist "apps\web\dist\index.html" goto build
goto serve

:build
call npm run build
if errorlevel 1 (
  echo.
  echo Build failed - the app was not started.
  pause
  exit /b 1
)

:serve
rem Fixed port: history, theme and language live in localStorage per origin.
netstat -ano | findstr /c:":4173 " | findstr /i "LISTENING" >nul
if not errorlevel 1 goto open

rem The server lives in a minimized window: closing it stops the app.
start "openapi-parser" /min cmd /c "npm run preview"
powershell -NoProfile -Command "for($i=0;$i -lt 60;$i++){try{$c=New-Object Net.Sockets.TcpClient;$c.Connect('127.0.0.1',4173);$c.Close();exit 0}catch{Start-Sleep -Milliseconds 250}};exit 1"
if errorlevel 1 (
  echo Server did not start - check the "openapi-parser" window.
  pause
  exit /b 1
)

:open
set "EDGE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE%" set "EDGE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
if exist "%EDGE%" (
  start "" "%EDGE%" --app=http://127.0.0.1:4173
) else (
  rem No Edge installed - open a normal browser tab instead.
  start "" http://127.0.0.1:4173
)
endlocal
