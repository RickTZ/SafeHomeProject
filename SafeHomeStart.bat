@echo off
title SafeHome 2.0 - Iniciando Servicios

echo ================================================
echo           Iniciando SafeHome 2.0
echo ================================================
echo.

REM ---------- INICIAR ZIGBEE2MQTT EN POWERSHELL ----------
echo Iniciando Zigbee2MQTT...
start "Zigbee2MQTT" powershell -NoExit -ExecutionPolicy Bypass -Command ^
 "cd 'C:\SafeHomeProject\zigbee2mqtt'; pnpm start"
echo Zigbee2MQTT lanzado.
echo.

REM ---------- INICIAR BACKEND (FASTAPI) EN POWERSHELL ----------
echo Iniciando backend...
start "Backend" powershell -NoExit -ExecutionPolicy Bypass -Command ^
 "cd 'C:\SafeHomeProject\backend'; .\venv\Scripts\activate.ps1; uvicorn main:app --host 0.0.0.0 --port 8000 --reload"
echo Backend lanzado.
echo.

REM ---------- INICIAR SERVIDOR WEB (HTTP SIMPLE) ----------
echo Iniciando servidor web...
start "Web" cmd /k ^
 "cd /d C:\SafeHomeProject\web && python -m http.server 5500"
echo Servidor web lanzado.
echo.

REM ---------- ABRIR LA WEB AUTOMATICAMENTE ----------
echo Abriendo la web en el navegador...
start "" http://127.0.0.1:5500/
echo.

echo ================================================
echo Todos los servicios fueron iniciados.
echo Cierra esta ventana si quieres.
echo ================================================
pause
