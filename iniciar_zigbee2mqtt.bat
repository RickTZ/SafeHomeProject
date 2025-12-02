@echo off
cd /d C:\SafeHomeProject\zigbee2mqtt
powershell -Command "Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass"
pnpm start
