@echo off
rem Removes Mod Atlas from this Windows user. The script runs from TEMP because it deletes its own folder.
copy /y "%~dp0uninstall.ps1" "%TEMP%\mod-atlas-uninstall.ps1" >nul
rem "(goto)" closes this batch file first, so cmd does not look for it again after it is gone.
(goto) 2>nul & powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%TEMP%\mod-atlas-uninstall.ps1" -App "%~dp0.." %* & if not defined MODATLAS_NO_PAUSE pause
