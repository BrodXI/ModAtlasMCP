@echo off
rem Removes Mod Atlas from this Windows user. Copied to TEMP first because it deletes its own folder.
rem One block, so cmd has read all of it before this file disappears.
(
copy /y "%~dp0uninstall.ps1" "%TEMP%\mod-atlas-uninstall.ps1" >nul
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%TEMP%\mod-atlas-uninstall.ps1" -App "%~dp0.." %*
if not defined MODATLAS_NO_PAUSE pause
exit /b
)
