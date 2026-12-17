@echo off
setlocal
rem ============================================================================
rem  Noname local stack launcher (Windows) - starts API, edge worker and client.
rem
rem  This file is only glue. The single source of truth for starting the stack is
rem  scripts/dev.mjs (published as `pnpm dev:stack`). This launcher exists so the
rem  stack can be started from any directory, from Explorer, or from a fresh
rem  terminal without knowing the repo layout, and so a failed start leaves a
rem  readable window instead of a flash.
rem
rem    dev.cmd                     start api :3100, edge :8787, client :5173
rem    dev.cmd --only api,edge     start a subset
rem    dev.cmd --no-kill           do not kill an existing listener
rem    dev.cmd --parallel          start all three at once
rem    dev.cmd --help              flag reference (printed by scripts/dev.mjs)
rem
rem  Infra (Postgres, Redis, Zitadel) is NOT started here - see skills/noname-dev
rem  step 0. Whatever is already holding :3100/:8787/:5173 is stopped first, including a
rem  stack another window or an agent started, so a run always ends with one owned stack.
rem ============================================================================

cd /d "%~dp0"

rem --help must never pay for the prerequisite probes below.
if /i "%~1"=="--help" goto :exec
if /i "%~1"=="-h" goto :exec

where node >nul 2>nul
if errorlevel 1 (
  echo [dev] node is not on PATH.
  echo [dev]   install Node 20 or newer, then re-run this script.
  goto :fail
)
where pnpm >nul 2>nul
if errorlevel 1 (
  echo [dev] pnpm is not on PATH.
  echo [dev]   enable it with: corepack enable     or: npm i -g pnpm
  goto :fail
)

rem Infra is deliberately not the stack's job, but starting without it is the
rem classic "sign-in 500s while /health is 200". Warn, never block: the API
rem boots fine and analytics are simply empty.
set "INFRA_DOWN="
for /f "delims=" %%R in ('powershell -NoProfile -Command "$c=30432,6379,8080; $d=@($c ^| Where-Object { $x=New-Object Net.Sockets.TcpClient; try { $x.Connect("127.0.0.1",$_); $false } catch { $true } finally { $x.Dispose() } }); if ($d.Count) { $d -join ',' }" 2^>nul') do set "INFRA_DOWN=%%R"
if defined INFRA_DOWN (
  echo [dev] warning: nothing listening on 127.0.0.1: %INFRA_DOWN%
  echo [dev]   postgres 30432 / redis 6379 / zitadel 8080 come from Rancher Desktop
  echo [dev]   and its port-forwards. the stack still starts, but sign-in and data
  echo [dev]   calls will fail. see skills/noname-dev step 0.
  echo.
)

:run
echo [dev] repo   %CD%
echo [dev] start  api :3100, edge :8787, client :5173
echo.

:exec
call pnpm dev:stack %*
set "CODE=%ERRORLEVEL%"

if not "%CODE%"=="0" (
  echo.
  echo [dev] the stack exited with code %CODE% - read the [api] / [edge] / [client] lines above.
  echo [dev] press any key to close this window.
  pause >nul
  exit /b %CODE%
)

rem Exit 0 means the stack reached readiness and was stopped on purpose (ctrl+c),
rem so the window does not need to stay open.
exit /b 0

:fail
echo.
echo [dev] press any key to close this window.
pause >nul
exit /b 1
