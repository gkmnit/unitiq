@echo off
title UnitIQ check
cd /d "%~dp0"
node test\run.js
node test\industries.js
echo.
pause
