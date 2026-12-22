@echo off
cd /d "%~dp0"
if exist "dist\win-unpacked\Kevin-OS Desktop.exe" (
  echo Launching Kevin-OS Desktop...
  start "" "%~dp0dist\win-unpacked\Kevin-OS Desktop.exe"
  exit /b 0
)
if not exist "node_modules\electron\dist\electron.exe" (
  echo Installing Kevin-OS Desktop dependencies...
  call npm.cmd install
)
echo Launching Kevin-OS Desktop Companion...
start "" "node_modules\electron\dist\electron.exe" .
