@echo off
cd /d "%~dp0"
echo Restarting VibeCut...
start "VibeCut AI" cmd /c ""%~dp0START.bat""
exit /b 0
