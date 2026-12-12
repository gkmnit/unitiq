@echo off
title UnitIQ - let the phone in
net session >nul 2>nul || (powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs" & exit /b)
netsh advfirewall firewall delete rule name="UnitIQ phone demo" >nul 2>nul
netsh advfirewall firewall add rule name="UnitIQ phone demo" dir=in action=allow protocol=TCP localport=4242 profile=any
echo.
echo Done. A phone on the same network can now open UnitIQ.
echo Below are this laptop's addresses. Use the IPv4 Address under "Wireless LAN adapter Wi-Fi".
echo.
ipconfig | findstr /i /c:"adapter" /c:"IPv4"
echo.
pause
