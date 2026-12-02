@echo off
cd /d "%~dp0"
if not exist "node_modules" (
  echo Installing Kevin-OS Desktop dependencies...
  call npm.cmd install
)
echo Launching Kevin-OS Desktop Companion...
call npm.cmd start
