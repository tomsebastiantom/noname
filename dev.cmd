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
rem    dev.cmd                     start api (PORT in .env), edge :8787, client :5173
rem    dev.cmd --only api,edge     start a subset
rem    dev.cmd --no-kill           do not kill an existing listener
rem    dev.cmd --parallel          start all three at once
rem    dev.cmd --help              flag reference (printed by scripts/dev.mjs)
rem
rem  Infra (Postgres, Redis, ClickHouse, Zitadel, ...) is NOT started here. It lives on the
rem  Debian k3s host; Rancher Desktop is fallback only and must not be started by default.
rem  Whatever is already holding the app ports is stopped first, so a run ends with one owned stack.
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

rem Infra is deliberately not the stack's job. Warn when the configured cluster is
rem unreachable; the stack still starts, but sign-in and data calls will fail.
node scripts/remote-infra.mjs status --brief >nul 2>nul
if errorlevel 1 (
  echo [dev] warning: configured infrastructure is not fully reachable.
  echo [dev]   run: pnpm infra status
  echo [dev]   infra lives on the Debian k3s host; do not start Rancher Desktop unless explicitly requested.
  echo.
)

:run
echo [dev] repo   %CD%
echo [dev] start  api (PORT from .env), edge :8787, client :5173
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
