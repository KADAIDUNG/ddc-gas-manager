@echo off
title DDC GAS CONTROL v2 - Bot Zalo Group Bridge
cd /d "%~dp0"
set "PATH=%~dp0runtime\node-v22.14.0-win-x64;%~dp0runtime;%PATH%"
if not exist ".env" (
  copy ".env.example" ".env" >nul
)
if not exist "node_modules" (
  echo Dang cai dat thu vien Bot Zalo (chi chay 1 lan)...
  call npm install
)
echo Dang khoi dong Bot Zalo Group Bridge tai http://localhost:3030 ...
call npm start
pause
