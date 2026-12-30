@echo off
rem Opens ClankerGUI. If it is not installed yet, this downloads the newest version and installs it first.
set "APP=%LOCALAPPDATA%\ClankerGUI\clankergui.exe"
if exist "%APP%" (
  start "" "%APP%"
  exit /b
)

set "SETUP=%TEMP%\ClankerGUI-Setup.exe"
echo Downloading ClankerGUI...
curl.exe -fL# -o "%SETUP%" https://github.com/DingoDevYT/ClankerGUI/releases/latest/download/ClankerGUI-Setup.exe
if errorlevel 1 (
  echo Could not download it. Check your internet connection and try again.
  pause
  exit /b 1
)
rem The installer opens ClankerGUI when it is done.
start "" "%SETUP%"
