@echo off
title UnitIQ - REAL STRIPE (test mode)
cd /d "%~dp0"
where node >nul 2>nul || (echo. & echo Node.js is not installed. Install the LTS version from https://nodejs.org, then double-click this file again. & echo. & pause & exit /b 1)
if not exist ".env" copy ".env.example" ".env" >nul
set STRIPE_MODE=sandbox
node check-stripe.js
if errorlevel 2 (
  echo.
  echo Your Stripe test key is missing or wrong.
  echo Notepad is opening the settings file. Paste the key after STRIPE_SECRET_KEY=
  echo It starts with sk_test_  Save the file, close Notepad, then double-click this file again.
  echo.
  start notepad ".env"
  pause
  exit /b 1
)
if errorlevel 1 ( echo. & echo Could not check the key. Is the internet on? & pause & exit /b 1 )
if not exist "data\stripe-sandbox.db" (
  echo.
  echo First time with your Stripe account: building the demo there. This can take 20 to 40 minutes.
  node setup.js --fresh --yes --days 35 || (pause & exit /b 1)
) else (
  node setup.js --yes --finish || (pause & exit /b 1)
)
echo Adding the extra demo customers (only the first time, takes a minute or two)...
node add-customers.js
echo.
echo REAL STRIPE (test mode): everything you do shows in your Stripe Dashboard, test mode.
echo Every login uses the password Password@123
echo Keep this window open while you use UnitIQ. Close it to stop.
echo.
start "" cmd /c "timeout /t 2 >nul & start http://localhost:4242"
node server.js
echo.
pause
