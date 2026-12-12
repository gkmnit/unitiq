@echo off
title UnitIQ - PRACTICE MODE (pretend Stripe)
cd /d "%~dp0"
where node >nul 2>nul || (echo. & echo Node.js is not installed. Install the LTS version from https://nodejs.org, then double-click this file again. & echo. & pause & exit /b 1)
set STRIPE_MODE=mock
if not exist "data\unitiq.db" (
  echo First time: building the practice data. This takes a few seconds.
  node setup.js --yes || (pause & exit /b 1)
)
echo Adding the extra demo customers (only the first time, takes a minute or two)...
node add-customers.js
echo.
echo PRACTICE MODE: everything works with a pretend Stripe. No account, no internet needed.
echo Every login uses the password Password@123
echo Keep this window open while you use UnitIQ. Close it to stop.
echo.
start "" cmd /c "timeout /t 2 >nul & start http://localhost:4242"
node server.js
echo.
pause
