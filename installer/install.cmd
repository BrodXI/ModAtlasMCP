@echo off
rem Double-click to install Mod Atlas for this Windows user. No administrator rights needed.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
if errorlevel 1 (echo. & echo Installation did not finish. The message above says why.)
if not defined MODATLAS_NO_PAUSE pause
