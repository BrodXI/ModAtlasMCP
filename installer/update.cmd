@echo off
rem Downloads the newest version over this one. Settings, keys, packs and the index are kept.
(
copy /y "%~dp0install.ps1" "%TEMP%\mod-atlas-update.ps1" >nul
for %%I in ("%~dp0..") do powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%TEMP%\mod-atlas-update.ps1" -Dir "%%~fI" %*
if not defined MODATLAS_NO_PAUSE pause
exit /b
)
