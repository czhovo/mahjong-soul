@echo off
chcp 65001 >nul
cd /d "%~dp0"
node ui.mjs %*
if errorlevel 1 pause
