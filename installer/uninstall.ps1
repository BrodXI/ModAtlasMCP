# Removes Mod Atlas. Saved packs, keys and the index stay unless -Data is given.
param([string]$App = "$env:LOCALAPPDATA\Programs\ModAtlas", [switch]$Data)
$ErrorActionPreference = "Stop"
$App = [IO.Path]::GetFullPath($App).TrimEnd("\")
if (-not (Test-Path "$App\dist\mod-atlas.mjs") -or -not (Test-Path "$App\mod-atlas.cmd")) { throw "$App is not an installed copy of Mod Atlas" }
if (Test-Path "$App\.git") { throw "$App is a source checkout; delete it yourself if you want it gone" }
& "$App\mod-atlas.cmd" unconfigure | ForEach-Object { Write-Host "  $_" }
$path = [Environment]::GetEnvironmentVariable("Path", "User")
[Environment]::SetEnvironmentVariable("Path", (($path -split ";" | Where-Object { $_ -and $_.TrimEnd("\") -ne $App }) -join ";"), "User")
Remove-Item "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Mod Atlas settings.lnk" -ErrorAction SilentlyContinue
$desktop = [Environment]::GetFolderPath("Desktop")
if ($desktop -and (Test-Path "$desktop\Mod Atlas.lnk")) {
  # Leave a shortcut of the same name that points somewhere else.
  if ((New-Object -ComObject WScript.Shell).CreateShortcut("$desktop\Mod Atlas.lnk").TargetPath -eq "$App\mod-atlas.cmd") { Remove-Item "$desktop\Mod Atlas.lnk" }
}
# Only what the installer created, in case someone keeps other files in this folder.
foreach ($p in "dist", "skill", "installer", "docs", "node", "README.md", "LICENSE", "NOTICE.md", "mod-atlas.cmd") { if (Test-Path "$App\$p") { Remove-Item "$App\$p" -Recurse -Force } }
if (-not (Get-ChildItem $App -Force)) { Remove-Item $App }
$home_ = if ($env:MODATLAS_HOME) { $env:MODATLAS_HOME } else { "$env:LOCALAPPDATA\ModAtlas" }
if ($Data -and (Test-Path $home_)) { Remove-Item $home_ -Recurse -Force; Write-Host "  Removed saved data" } elseif (Test-Path $home_) { Write-Host "  Kept your data in $home_ (use -Data to remove it too)" }
Write-Host "Mod Atlas is uninstalled."
