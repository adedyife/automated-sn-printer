@echo off
setlocal
title SN Printer Agent - Zebra ZT411
cd /d "%~dp0"

set "NODE_DIR=%LOCALAPPDATA%\Programs\nodejs"
set "NODE_EXE=%NODE_DIR%\node.exe"
if exist "%NODE_EXE%" (
  set "PATH=%NODE_DIR%;%PATH%"
) else (
  set "NODE_EXE=node"
  for /f "delims=" %%I in ('where node 2^>nul') do (
    set "NODE_EXE=%%I"
    for %%D in ("%%~dpI.") do set "NODE_DIR=%%~fD"
    goto :node_found
  )
)
:node_found

set "MISSING_DEP=0"
if not exist "%~dp0node_modules\pdfkit\package.json" set "MISSING_DEP=1"
if not exist "%~dp0node_modules\bwip-js\package.json" set "MISSING_DEP=1"
if not exist "%~dp0node_modules\pngjs\package.json" set "MISSING_DEP=1"

if "%MISSING_DEP%"=="1" (
  echo [Setup] Missing dependencies detected. Installing packages in "%~dp0"...
  set "NPM_CLI="
  if exist "%NODE_DIR%\node_modules\npm\bin\npm-cli.js" set "NPM_CLI=%NODE_DIR%\node_modules\npm\bin\npm-cli.js"
  if defined NPM_CLI (
    "%NODE_EXE%" "%NPM_CLI%" install --omit=dev --no-audit --no-fund
  ) else (
    call npm.cmd install --omit=dev --no-audit --no-fund
  )
  if errorlevel 1 (
    echo [Setup] First install attempt failed. Retrying...
    if defined NPM_CLI (
      "%NODE_EXE%" "%NPM_CLI%" install --omit=dev --no-audit --no-fund
    ) else (
      call npm.cmd install --omit=dev --no-audit --no-fund
    )
  )
  if not exist "%~dp0node_modules\pdfkit\package.json" (
    echo.
    echo [ERROR] Could not install npm dependencies ^(pdfkit/bwip-js/pngjs^).
    echo Check internet connection or run: npm install --omit=dev
    pause
    exit /b 1
  )
)

if not exist "%~dp0.env" (
  echo.
  echo [ERROR] Missing .env file in "%~dp0".
  echo Copy .env.example to .env and configure GOOGLE_APPS_SCRIPT_URL, GOOGLE_APPS_SCRIPT_TOKEN, and PRINTER_TARGET.
  pause
  exit /b 1
)

"%NODE_EXE%" "%~dp0src\cli.js" agent %*
if errorlevel 1 (
  echo.
  echo SN Printer Agent exited with an error.
  pause
)
