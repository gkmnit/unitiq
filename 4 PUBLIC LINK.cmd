@echo off
title UnitIQ - public link
where cloudflared >nul 2>nul || (
  echo Installing Cloudflare Tunnel, one time only...
  winget install --id Cloudflare.cloudflared -e --accept-source-agreements --accept-package-agreements
  echo.
  echo Installed. Close this window and double-click this file again.
  pause
  exit /b
)
echo.
echo Keep the UnitIQ START window open too.
echo In a few seconds a line appears with an address ending in .trycloudflare.com
echo That is your public link. It works while this window and the START window stay open.
echo.
cloudflared tunnel --url http://localhost:4242
pause
