@echo off
setlocal
cd /d "%~dp0"
set "NODE_DIR=%LOCALAPPDATA%\Programs\nodejs"
set "NODE_EXE=%NODE_DIR%\node.exe"
if exist "%NODE_DIR%\node.exe" set "PATH=%NODE_DIR%;%PATH%"
if not exist "%NODE_EXE%" set "NODE_EXE=node"
"%NODE_EXE%" "%~dp0src\cli.js" clear-queue %*
pause
