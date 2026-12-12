@echo off
title UnitIQ - check my Stripe key
cd /d "%~dp0"
if not exist ".env" copy ".env.example" ".env" >nul
set STRIPE_MODE=sandbox
node check-stripe.js
echo.
pause
