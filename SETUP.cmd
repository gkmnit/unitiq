@echo off
title UnitIQ - start the practice data again
cd /d "%~dp0"
where node >nul 2>nul || (echo. & echo Node.js is not installed. Install the LTS version from https://nodejs.org, then double-click this file again. & echo. & pause & exit /b 1)
set STRIPE_MODE=mock
echo This deletes the practice data and builds it again from the demo. Close any UnitIQ window first.
node setup.js
echo.
pause
