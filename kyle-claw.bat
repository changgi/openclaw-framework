@echo off
REM NARA-CLAW Windows CLI v1.0.0
chcp 65001 >nul 2>&1
setlocal EnableDelayedExpansion
set "SD=%~dp0"
if "!SD:~-1!"=="\" set "SD=!SD:~0,-1!"
set "NARA_DIR=!SD!"
set "CMD=%~1"
set "A2=%~2"
set "API=http://localhost:18789"
if "!CMD!"=="" goto HELP
if /i "!CMD!"=="help"      goto HELP
if /i "!CMD!"=="start"     goto START
if /i "!CMD!"=="stop"      goto STOP
if /i "!CMD!"=="status"    goto STATUS
if /i "!CMD!"=="restart"   goto RESTART
if /i "!CMD!"=="logs"      goto LOGS
if /i "!CMD!"=="dashboard" goto DASH
if /i "!CMD!"=="chat"      goto CHAT
if /i "!CMD!"=="briefing"  goto BRIEF
if /i "!CMD!"=="search"    goto SEARCH
if /i "!CMD!"=="edu"       goto EDU
if /i "!CMD!"=="cert"      goto CERT
if /i "!CMD!"=="expiring"  goto EXPIRING
if /i "!CMD!"=="timeline"  goto TIMELINE
if /i "!CMD!"=="test"      goto TEST
if /i "!CMD!"=="smoke"     goto SMOKE
if /i "!CMD!"=="verify"    goto VERIFY
if /i "!CMD!"=="db"        goto DB
echo   Unknown command: !CMD!
echo   Run: kyle-claw.bat help
exit /b 1
:HELP
echo.
echo NARA-CLAW CLI v1.0.0 (Windows)
echo.
echo   Service:    start stop restart status logs
echo   Records:    edu expiring cert timeline
echo   Search:     chat search briefing
echo   System:     dashboard test smoke verify
echo   Database:   db [stats^|backup^|recover^|reset]
echo.
echo   Example:
echo     kyle-claw.bat start
echo     kyle-claw.bat chat "기록물 보존기간"
echo     kyle-claw.bat search "한국전쟁 포로"
echo     kyle-claw.bat edu
echo.
goto END
:START
echo.
echo   ====================================================
echo   NARA-CLAW - Starting Services
echo   ====================================================
echo.
REM %~dp0 = 이 bat 파일이 있는 디렉터리 (항상 신뢰 가능)
set "NARA_DIR=%~dp0"
if "%NARA_DIR:~-1%"=="\" set "NARA_DIR=%NARA_DIR:~0,-1%"
if not exist "%NARA_DIR%\logs" mkdir "%NARA_DIR%\logs"
if not exist "%NARA_DIR%\config.json" (
    if not exist "%NARA_DIR%\.env" (
        echo   [WARNING] config.json and .env not found.
        echo   Please run setup.bat first.
        echo.
    )
)
where pm2 >nul 2>&1
set PM2_FOUND=%errorlevel%
if %PM2_FOUND% neq 0 goto DIRECT_START
echo   [PM2] PM2 detected - launching all services...
REM PM2에는 절대경로 대신 cd 후 상대경로 사용 (!SD! 미확장 문제 우회)
pushd "%NARA_DIR%"
pm2 start ecosystem.config.js 2>&1
popd
REM PM2 시작 후 3초 대기
ping -n 4 127.0.0.1 >nul 2>&1
REM 상태 확인 — 파일로 저장 후 findstr (파이프 errorlevel 불안정 우회)
pm2 list > "%NARA_DIR%\__pm2_status.txt" 2>&1
findstr /i "online" "%NARA_DIR%\__pm2_status.txt" >nul 2>&1
set PM2_ONLINE=%errorlevel%
del "%NARA_DIR%\__pm2_status.txt" >nul 2>&1
if %PM2_ONLINE% equ 0 (
    echo   [OK] PM2 services online
    pm2 list
    goto STARTOK
)
echo   [INFO] PM2 apps may still be starting (check: pm2 list)
pm2 list
goto STARTOK
echo   [1/7] Gateway server (:18789)...
start "NARA-CLAW-Gateway" /min cmd /c "cd /d "%NARA_DIR%" && node server.js 2>>"%NARA_DIR%\logs\gateway-error.log""
echo         launched
echo   [2/7] Telegram Bot...
start "NARA-CLAW-Bot" /min cmd /c "cd /d "%NARA_DIR%" && node telegram-bot.js 2>>"%NARA_DIR%\logs\bot-error.log""
echo         launched
echo   [3/7] MCP nara-excavation (:3001)...
start "MCP-excavation" /min cmd /c "cd /d "%NARA_DIR%" && node mcp\nara-excavation\index.js 2>>"%NARA_DIR%\logs\mcp-excavation.log""
echo         launched
echo   [4/7] MCP nara-vision (:3002)...
start "MCP-vision" /min cmd /c "cd /d "%NARA_DIR%" && node mcp\nara-vision\index.js 2>>"%NARA_DIR%\logs\mcp-vision.log""
echo         launched
echo   [5/7] MCP nara-search (:3003)...
start "MCP-search" /min cmd /c "cd /d "%NARA_DIR%" && node mcp\nara-search\index.js 2>>"%NARA_DIR%\logs\mcp-search.log""
echo         launched
echo   [6/7] MCP nara-media (:3004)...
start "MCP-media" /min cmd /c "cd /d "%NARA_DIR%" && node mcp\nara-media\index.js 2>>"%NARA_DIR%\logs\mcp-media.log""
echo         launched
echo   [7/7] MCP nara-data (:3005)...
start "MCP-data" /min cmd /c "cd /d "%NARA_DIR%" && node mcp\nara-data\index.js 2>>"%NARA_DIR%\logs\mcp-data.log""
echo         launched
echo.
echo   Waiting 5 seconds for Gateway to initialize...
ping -n 6 127.0.0.1 >nul 2>&1
:STARTOK
echo.
curl -sf --max-time 5 "http://localhost:18789/health" >nul 2>&1
if %errorlevel% equ 0 (
    echo   [ONLINE] Gateway :18789 is ready
) else (
    echo   [STARTING] Gateway not ready yet - check in a few seconds
    echo   If offline after 30s, check: type logs\gateway-error.log
)
echo.
echo   Commands:
echo     kyle-claw.bat status       Check all services
echo     kyle-claw.bat logs         View Gateway log
echo     kyle-claw.bat stop         Stop all services
echo.

:STOP
REM PM2로 중지
where pm2 >nul 2>&1
if %errorlevel% equ 0 (
    pm2 stop all >nul 2>&1
    echo   [PM2] All PM2 processes stopped
)
REM 창 타이틀 기반 종료 (직접 실행했을 경우)
taskkill /f /fi "WINDOWTITLE eq NARA-CLAW-Gateway"  >nul 2>&1
taskkill /f /fi "WINDOWTITLE eq NARA-CLAW-Bot"      >nul 2>&1
taskkill /f /fi "WINDOWTITLE eq MCP-excavation"     >nul 2>&1
taskkill /f /fi "WINDOWTITLE eq MCP-vision"         >nul 2>&1
taskkill /f /fi "WINDOWTITLE eq MCP-search"         >nul 2>&1
taskkill /f /fi "WINDOWTITLE eq MCP-media"          >nul 2>&1
taskkill /f /fi "WINDOWTITLE eq MCP-data"           >nul 2>&1
REM 포트 점유 프로세스 강제 종료 (EADDRINUSE 방지)
echo   Freeing ports 18789,3001-3005...
for /f "tokens=5" %%p in ('netstat -ano 2^>nul ^| findstr ":18789 "') do taskkill /F /PID %%p >nul 2>&1
for /f "tokens=5" %%p in ('netstat -ano 2^>nul ^| findstr ":3001 "') do taskkill /F /PID %%p >nul 2>&1
for /f "tokens=5" %%p in ('netstat -ano 2^>nul ^| findstr ":3002 "') do taskkill /F /PID %%p >nul 2>&1
for /f "tokens=5" %%p in ('netstat -ano 2^>nul ^| findstr ":3003 "') do taskkill /F /PID %%p >nul 2>&1
for /f "tokens=5" %%p in ('netstat -ano 2^>nul ^| findstr ":3004 "') do taskkill /F /PID %%p >nul 2>&1
for /f "tokens=5" %%p in ('netstat -ano 2^>nul ^| findstr ":3005 "') do taskkill /F /PID %%p >nul 2>&1
ping -n 3 127.0.0.1 >nul 2>&1
echo   [OK] All services stopped, ports freed
echo   [OK] Stopped
goto END
:STATUS
node "%NARA_DIR%\scripts\cli\status.js"
goto END
:RESTART
call "%NARA_DIR%\kyle-claw.bat" stop
ping -n 3 127.0.0.1 >nul 2>&1call "%NARA_DIR%\kyle-claw.bat" start
goto END
:LOGS
set "LOG_MOD=gateway"
if not "%A2%"=="" set "LOG_MOD=%A2%"
echo.
echo   [로그] %LOG_MOD% (최근 50줄)
echo.
REM UTF-8 로그 파일을 올바르게 읽기 위해 PowerShell 사용
powershell -NoProfile -Command "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $f=Get-ChildItem '%NARA_DIR%\logs\%LOG_MOD%-*.log' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime | Select-Object -Last 1; if($f){Get-Content $f.FullName -Encoding UTF8 -Tail 50 | ForEach-Object{try{$_}catch{}}}else{Write-Host '  로그 파일 없음: %LOG_MOD%'; Write-Host '  서비스 시작 후 생성됩니다.'}"
goto END
:DASH
start "" "%NARA_DIR%\dashboard.html"
goto END
:CHAT
if "%A2%"=="" (echo 사용법: kyle-claw.bat chat "메시지" & goto END)
echo.
node "%NARA_DIR%\scripts\cli\chat.js" %A2% %3 %4 %5
goto END
:BRIEF
node "%NARA_DIR%\scripts\cli\chat.js" 교육 현황과 만료 예정 기록물 주요 알림 브리핑
goto END
:SEARCH
if "%A2%"=="" set "A2=한국전쟁 포로 기록"
echo.
node "%NARA_DIR%\scripts\cli\search.js" %A2% %3 %4 %5
goto END
:EDU
echo.
node "%NARA_DIR%\scripts\cli\edu.js"
goto END
:CERT
echo.
node "%NARA_DIR%\scripts\bulk-certificate.js" --dry-run --verbose 2>&1
goto END
:EXPIRING
echo.
set "DAYS=90"
if not "%A2%"=="" set "DAYS=%A2%"
node "%NARA_DIR%\scripts\cli\expiring.js" %DAYS%
goto END
:TIMELINE
echo.
node "%NARA_DIR%\scripts\cli\timeline.js"
goto END
:TEST
node "%NARA_DIR%\test.js" 2>&1
goto END
:SMOKE
node "%NARA_DIR%\scripts\smoke-test.js" 2>&1
goto END
:VERIFY
echo.
echo [Unit Tests]
node "%NARA_DIR%\test-unit.js" 2>&1
echo.
echo [Smoke Tests]
node "%NARA_DIR%\scripts\smoke-test.js" 2>&1
goto END
:DB
if "!A2!"=="stats"   node "%NARA_DIR%\scripts\recover-db.js" --stats 2>&1   & goto END
if "!A2!"=="backup"  node "%NARA_DIR%\scripts\recover-db.js" --backup 2>&1  & goto END
if "!A2!"=="recover" node "%NARA_DIR%\scripts\recover-db.js" 2>&1           & goto END
if "!A2!"=="reset"   node "%NARA_DIR%\scripts\recover-db.js" --reset 2>&1   & goto END
echo   Usage: kyle-claw.bat db [stats^|backup^|recover^|reset]
goto END
:END
endlocal
