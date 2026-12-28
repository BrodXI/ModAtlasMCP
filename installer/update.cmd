@echo off
rem Downloads the newest version over this one. Settings, keys, packs and the index are kept.
copy /y "%~dp0install.ps1" "%TEMP%\mod-atlas-update.ps1" >nul
for %%I in ("%~dp0..") do set "MODATLAS_APP=%%~fI"
rem "(goto)" closes this batch file first, because the update replaces it.
(goto) 2>nul & powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%TEMP%\mod-atlas-update.ps1" -Dir "%MODATLAS_APP%" %* & if not defined MODATLAS_NO_PAUSE pause
