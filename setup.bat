@echo off
REM NARA-CLAW Windows Setup v1.0.0
chcp 65001 >nul 2>&1
setlocal EnableDelayedExpansion
set "SD=%~dp0"
if "!SD:~-1!"=="\" set "SD=!SD:~0,-1!"
set "NARA_DIR=!SD!"
echo.
echo ====================================================
echo   NARA-CLAW Setup v1.0.0 - Windows
echo   National Archives Records Management AI Agent
echo   Soli Deo Gloria
echo ====================================================
echo.
echo [1/6] Checking Node.js...
node --version >nul 2>&1
if %errorlevel% neq 0 (
    echo   [ERROR] Node.js not found.
    echo   Please install Node.js 22+ from: https://nodejs.org
    pause & exit /b 1
)
for /f "tokens=1 delims=." %%v in ('node --version 2^>nul') do set "NV=%%v"
set "NV=!NV:v=!"
set /a "NVC=!NV!"
if !NVC! LSS 22 (
    echo   [ERROR] Node.js 22+ required. Current: v!NV!
    echo   Download: https://nodejs.org
    pause & exit /b 1
)
echo   [OK] Node.js v!NV!
echo.
echo [2/6] Installing npm packages...
cd /d "%NARA_DIR%"
call npm install --production 2>&1
if !errorlevel! neq 0 (
    echo   [ERROR] npm install failed.
    echo   Check internet connection and try again.
    pause & exit /b 1
)
echo   [OK] Packages installed
echo.
echo [3/6] Creating directories...
for %%d in (logs sessions output certificates data workspace) do (
    if not exist "%NARA_DIR%\%%d\" mkdir "%NARA_DIR%\%%d" >nul 2>&1
)
if not exist "%NARA_DIR%\data\wal\" mkdir "%NARA_DIR%\data\wal" >nul 2>&1
echo   [OK] Directories created
echo.
echo [4/6] Checking config...
if exist "%NARA_DIR%\config.json" (
    echo   [OK] config.json exists
    goto CFGDONE
)
if not exist "%NARA_DIR%\config.json.example" (
    echo   [WARN] config.json.example not found
    goto CFGDONE
)
copy "%NARA_DIR%\config.json.example" "%NARA_DIR%\config.json" >nul
echo   [CREATED] config.json
echo.
echo Please enter your API keys (press Enter to skip):
set "AK=" & set "TT=" & set "TC="
set /p "AK=  Anthropic API Key (sk-ant-...): "
set /p "TT=  Telegram Bot Token: "
set /p "TC=  Telegram Chat ID: "
set "TF=%NARA_DIR%\__t.js"
echo var c=require('crypto'); > "!TF!"
echo console.log(c.randomBytes(32).toString('hex')); >> "!TF!"
set "WT="
for /f "tokens=*" %%t in ('node "!TF!" 2^>nul') do set "WT=%%t"
del "!TF!" >nul 2>&1
if "!WT!"=="" set "WT=nara-claw-change-this-token-please"
set "CF=%NARA_DIR%\__cfg.js"
echo var fs=require('fs'); > "!CF!"
echo var p=process.argv[1]; >> "!CF!"
echo var c=JSON.parse(fs.readFileSync(p,'utf8')); >> "!CF!"
echo var a=process.argv,ak=a[2],tt=a[3],tc=a[4],wt=a[5]; >> "!CF!"
echo if(ak)c.anthropic.apiKey=ak; >> "!CF!"
echo if(tt)c.telegram.token=tt; >> "!CF!"
echo if(tc)c.telegram.chatId=tc; >> "!CF!"
echo c.webhook.token=wt; >> "!CF!"
echo fs.writeFileSync(p,JSON.stringify(c,null,2),'utf8'); >> "!CF!"
echo console.log('config.json updated'); >> "!CF!"
node "!CF!" "%NARA_DIR%\config.json" "!AK!" "!TT!" "!TC!" "!WT!" 2>nul
del "!CF!" >nul 2>&1
echo   [OK] Config saved. Webhook token: !WT!
:CFGDONE
echo.
echo [5/6] Checking .env...
if not exist "%NARA_DIR%\.env" (
    if exist "%NARA_DIR%\.env.example" (
        copy "%NARA_DIR%\.env.example" "%NARA_DIR%\.env" >nul
        echo   [CREATED] .env (edit before use)
    )
) else (
    echo   [OK] .env exists
)
echo.
echo [6/6] Running unit tests...
node "%NARA_DIR%\test-unit.js"
set /a TRESULT=%errorlevel%
if %TRESULT% equ 0 (
    echo   [OK] All unit tests passed!
) else (
    echo   [WARN] Some tests failed.
    echo   Run manually: node test-unit.js
)
echo.
echo ====================================================
echo   Setup Complete!
echo ====================================================
echo.
echo   Commands:
echo     kyle-claw.bat start         Start all services
echo     kyle-claw.bat status        Check status
echo     kyle-claw.bat edu           Education stats
echo     kyle-claw.bat expiring      Expiring records
echo     kyle-claw.bat chat "msg"    AI chat
echo     kyle-claw.bat search "q"    Search archives
echo     kyle-claw.bat verify        Run all tests
echo.
echo   Manual: MANUAL.md
echo   Dashboard: dashboard.html
echo.
set "SN=Y"
set /p "SN=  Start services now? [Y/n]: "
if /i "!SN!"=="n" goto SETUPEND
if /i "!SN!"=="no" goto SETUPEND
call "%NARA_DIR%\kyle-claw.bat" start
:SETUPEND
echo.
echo   Soli Deo Gloria
echo.
pause
endlocal
