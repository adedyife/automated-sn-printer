@echo off
title SN Printer Agent - Zebra ZT411
set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not exist "%NODE_EXE%" set "NODE_EXE=node"
"%NODE_EXE%" "%~dp0src\cli.js" agent %*
if errorlevel 1 (
  echo.
  echo SN Printer Agent exited with an error.
  pause
)
