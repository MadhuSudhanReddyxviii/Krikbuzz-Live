@echo off
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo Install Node.js version 24 or newer, then run this file again.
  pause
  exit /b 1
)
node -e "if(Number(process.versions.node.split('.')[0])<24){console.error('Node.js 24+ required');process.exit(1)}"
if errorlevel 1 (pause & exit /b 1)
start "" cmd /c "timeout /t 2 /nobreak >nul & start http://localhost:3000"
npm start
pause
