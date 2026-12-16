@echo off
setlocal EnableExtensions EnableDelayedExpansion

set "REPO_URL=https://github.com/adedyife/automated-sn-printer"
set "ZIP_URL=https://github.com/adedyife/automated-sn-printer/archive/refs/heads/main.zip"
set "NODE_ZIP_URL=https://nodejs.org/dist/v22.14.0/node-v22.14.0-win-x64.zip"
set "INSTALL_DIR=%SystemDrive%\Automated-Print"

echo.
echo ============================================================
echo   Automated SN Printer - Windows Laptop Installer
echo ============================================================
echo.

:: Verify write permission to root folder (%SystemDrive%\Automated-Print)
if not exist "%INSTALL_DIR%" (
  mkdir "%INSTALL_DIR%" 2>nul
)
echo test > "%INSTALL_DIR%\.write_test.tmp" 2>nul
if errorlevel 1 (
  echo [WARN] Cannot write to %INSTALL_DIR%. Falling back to "%USERPROFILE%\Automated-Print".
  set "INSTALL_DIR=%USERPROFILE%\Automated-Print"
  if not exist "%INSTALL_DIR%" mkdir "%INSTALL_DIR%"
) else (
  del "%INSTALL_DIR%\.write_test.tmp" >nul 2>&1
)

echo [1/5] Target folder: %INSTALL_DIR%

:: Preserve existing .env if updating an existing install
set "ENV_BACKUP="
if exist "%INSTALL_DIR%\.env" (
  set "ENV_BACKUP=%TEMP%\automated-print-env-%RANDOM%.bak"
  copy /Y "%INSTALL_DIR%\.env" "!ENV_BACKUP!" >nul
)

:: Download or update repository
where git >nul 2>&1
if %ERRORLEVEL% EQU 0 (
  if exist "%INSTALL_DIR%\.git" (
    echo [2/5] Updating existing Git repository...
    pushd "%INSTALL_DIR%"
    git pull --ff-only
    popd
  ) else (
    echo [2/5] Cloning repository via Git...
    set "CLONE_TMP=%TEMP%\automated-print-clone-%RANDOM%"
    git clone "%REPO_URL%.git" "!CLONE_TMP!"
    if errorlevel 1 (
      echo [ERROR] Failed to clone %REPO_URL%.git
      pause
      exit /b 1
    )
    robocopy "!CLONE_TMP!" "%INSTALL_DIR%" /E /NFL /NDL /NJH /NJS /NC /NS >nul
    rmdir /S /Q "!CLONE_TMP!" >nul 2>&1
  )
) else (
  echo [2/5] Git not found - downloading repository ZIP...
  powershell -NoProfile -ExecutionPolicy Bypass -Command ^
    "$ProgressPreference='SilentlyContinue'; $zip=Join-Path $env:TEMP 'automated-print-main.zip'; $ext=Join-Path $env:TEMP 'automated-print-ext'; if(Test-Path $ext){Remove-Item $ext -Recurse -Force}; Invoke-WebRequest -Uri '%ZIP_URL%' -OutFile $zip; Expand-Archive -Path $zip -DestinationPath $ext -Force; $src=Get-ChildItem $ext | Select-Object -First 1; Copy-Item -Path (Join-Path $src.FullName '*') -Destination '%INSTALL_DIR%' -Recurse -Force; Remove-Item $zip,$ext -Recurse -Force"
  if errorlevel 1 (
    echo [ERROR] Failed to download %ZIP_URL%
    pause
    exit /b 1
  )
)

if defined ENV_BACKUP (
  copy /Y "!ENV_BACKUP!" "%INSTALL_DIR%\.env" >nul
  del "!ENV_BACKUP!" >nul 2>&1
)

:: Ensure user-space Node.js is available
set "NODE_DIR=%LOCALAPPDATA%\Programs\nodejs"
set "NODE_EXE=%NODE_DIR%\node.exe"
set "NPM_CMD=%NODE_DIR%\npm.cmd"

if not exist "%NODE_EXE%" (
  for /f "delims=" %%I in ('where node 2^>nul') do (
    set "NODE_EXE=%%I"
    for %%D in ("%%~dpI.") do set "NPM_CMD=%%~fD\npm.cmd"
    goto :node_ready
  )
  echo [3/5] Installing portable Node.js into "%NODE_DIR%" (no admin needed)...
  powershell -NoProfile -ExecutionPolicy Bypass -Command ^
    "$ProgressPreference='SilentlyContinue'; $zip=Join-Path $env:TEMP 'node-win-x64.zip'; $ext=Join-Path $env:TEMP 'node-ext'; if(Test-Path $ext){Remove-Item $ext -Recurse -Force}; Invoke-WebRequest -Uri '%NODE_ZIP_URL%' -OutFile $zip; Expand-Archive -Path $zip -DestinationPath $ext -Force; $src=Get-ChildItem $ext | Select-Object -First 1; New-Item -ItemType Directory -Force -Path '%NODE_DIR%' | Out-Null; Copy-Item -Path (Join-Path $src.FullName '*') -Destination '%NODE_DIR%' -Recurse -Force; $userPath=[Environment]::GetEnvironmentVariable('Path','User'); if(($userPath -split ';') -notcontains '%NODE_DIR%'){ [Environment]::SetEnvironmentVariable('Path', ($userPath.TrimEnd(';') + ';%NODE_DIR%'), 'User') }; Remove-Item $zip,$ext -Recurse -Force"
  if errorlevel 1 (
    echo [ERROR] Failed to install Node.js.
    pause
    exit /b 1
  )
) else (
  echo [3/5] Node.js found at "%NODE_EXE%".
)

:node_ready
for %%D in ("%NODE_EXE%") do set "NODE_DIR=%%~dpD"
if "%NODE_DIR:~-1%"=="\" set "NODE_DIR=%NODE_DIR:~0,-1%"
set "PATH=%NODE_DIR%;%PATH%"
set "NPM_CMD=%NODE_DIR%\npm.cmd"
set "NPM_CLI=%NODE_DIR%\node_modules\npm\bin\npm-cli.js"

echo [4/5] Installing npm dependencies...
pushd "%INSTALL_DIR%"
if exist "%NPM_CLI%" (
  "%NODE_EXE%" "%NPM_CLI%" install --omit=dev --no-audit --no-fund
) else (
  call "%NPM_CMD%" install --omit=dev --no-audit --no-fund
)
if errorlevel 1 (
  echo [WARN] First npm install attempt failed. Retrying...
  if exist "%NPM_CLI%" (
    "%NODE_EXE%" "%NPM_CLI%" install --omit=dev --no-audit --no-fund
  ) else (
    call "%NPM_CMD%" install --omit=dev --no-audit --no-fund
  )
)
if errorlevel 1 (
  echo [ERROR] npm install failed.
  popd
  pause
  exit /b 1
)
if not exist "%INSTALL_DIR%\node_modules\pdfkit\package.json" (
  echo [ERROR] pdfkit package missing after npm install.
  popd
  pause
  exit /b 1
)
if not exist "%INSTALL_DIR%\node_modules\bwip-js\package.json" (
  echo [ERROR] bwip-js package missing after npm install.
  popd
  pause
  exit /b 1
)
if not exist "%INSTALL_DIR%\node_modules\pngjs\package.json" (
  echo [ERROR] pngjs package missing after npm install.
  popd
  pause
  exit /b 1
)

:: First-time .env creation with automatic Zebra printer detection
if not exist "%INSTALL_DIR%\.env" (
  echo [5/5] Creating .env and checking connected Zebra printers...
  copy /Y "%INSTALL_DIR%\.env.example" "%INSTALL_DIR%\.env" >nul

  powershell -NoProfile -ExecutionPolicy Bypass -Command ^
    "$p = Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Print\Printers\*' -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'ZDesigner|Zebra|ZT411' } | Select-Object -First 1; if ($p) { $name=$p.Name; $dpi='600'; if($name -match '203'){$dpi='203'} elseif($name -match '300'){$dpi='300'}; $envFile='%INSTALL_DIR%\.env'; $txt=Get-Content $envFile -Raw; $txt=$txt -replace '(?m)^PRINTER_TARGET=.*$', ('PRINTER_TARGET=win://' + $name); $txt=$txt -replace '(?m)^ZPL_DPI=.*$', ('ZPL_DPI=' + $dpi); Set-Content -Path $envFile -Value $txt -NoNewline; Write-Host ('  Detected Zebra printer: ' + $name + ' (' + $dpi + ' DPI)') } else { Write-Host '  No Zebra printer detected yet. You can plug it in and edit PRINTER_TARGET in .env later.' }"

  echo.
  set "INPUT_URL="
  set "INPUT_TOK="
  set /p "INPUT_URL=Paste GOOGLE_APPS_SCRIPT_URL (or press Enter to edit .env later): "
  if defined INPUT_URL (
    set /p "INPUT_TOK=Paste GOOGLE_APPS_SCRIPT_TOKEN (or press Enter to skip): "
    powershell -NoProfile -ExecutionPolicy Bypass -Command ^
      "$envFile='%INSTALL_DIR%\.env'; $txt=Get-Content $envFile -Raw; $txt=$txt -replace '(?m)^GOOGLE_APPS_SCRIPT_URL=.*$', ('GOOGLE_APPS_SCRIPT_URL=' + $env:INPUT_URL); if($env:INPUT_TOK){ $txt=$txt -replace '(?m)^GOOGLE_APPS_SCRIPT_TOKEN=.*$', ('GOOGLE_APPS_SCRIPT_TOKEN=' + $env:INPUT_TOK) }; Set-Content -Path $envFile -Value $txt -NoNewline"
  )
) else (
  echo [5/5] Existing .env preserved.
)

if not exist "%INSTALL_DIR%\.env" (
  echo [ERROR] .env file is missing in "%INSTALL_DIR%".
  popd
  pause
  exit /b 1
)

"%NODE_EXE%" "%INSTALL_DIR%\src\cli.js" --help >nul
if errorlevel 1 (
  echo [ERROR] CLI smoke check failed after installation.
  popd
  pause
  exit /b 1
)

:: Create Desktop shortcut for SN Printer Agent
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ws = New-Object -ComObject WScript.Shell; $lnk = $ws.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'SN Printer Agent.lnk')); $lnk.TargetPath = '%INSTALL_DIR%\start-printer-agent.cmd'; $lnk.WorkingDirectory = '%INSTALL_DIR%'; $lnk.Description = 'Connects Zebra ZT411 to SN PRINTER Google Sheet Sidebar'; $lnk.Save()"

popd

echo.
echo ============================================================
echo   Installation Complete!
echo   Folder:   %INSTALL_DIR%
echo   Shortcut: Desktop\SN Printer Agent.lnk
echo.
echo   Double-click "SN Printer Agent" on your Desktop, then
echo   click "Process & Print Queue" in your Google Sheet Sidebar!
echo ============================================================
echo.
pause
