# CI only: installs the freshly built Setup.exe on a clean Windows machine and checks what a person would get.
$ErrorActionPreference = "Stop"
function Check($ok, $what) { if (-not $ok) { throw $what }; Write-Host "ok: $what" }
$app = "$env:LOCALAPPDATA\Programs\ModAtlas"
$desktop = [Environment]::GetFolderPath("Desktop")
$config = "$env:APPDATA\Claude\claude_desktop_config.json"
New-Item -ItemType Directory -Force "$env:APPDATA\Claude" | Out-Null
'{"mcpServers":{"other":{"command":"x"}}}' | Set-Content $config

# Leftovers of the script installer, which the new one replaces.
New-Item -ItemType Directory -Force "$app\node" | Out-Null
Set-Content "$app\node\node.exe" "old"; Set-Content "$app\mod-atlas.cmd" "old"

$setup = (Get-ChildItem build\ModAtlas-Setup-*.exe).FullName
$p = Start-Process $setup -ArgumentList "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/LOG=build\install.log" -Wait -PassThru
Check ($p.ExitCode -eq 0) "setup finished"
Check (-not (Test-Path "$app\node") -and -not (Test-Path "$app\mod-atlas.cmd")) "old script install cleared"
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
Check ((& "$app\mod-atlas.exe" version) -eq $version) "installed program reports $version"
Check (Test-Path "$desktop\Mod Atlas.lnk") "desktop shortcut"
Check (Test-Path "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Mod Atlas.lnk") "Start menu shortcut"
Check (([Environment]::GetEnvironmentVariable("Path", "User") -split ";") -contains $app) "on PATH"
Check (Test-Path "$HOME\.claude\skills\mod-atlas\SKILL.md") "skill installed"
$c = Get-Content $config -Raw | ConvertFrom-Json
Check ($c.mcpServers.other) "other server kept"
$m = $c.mcpServers.'mod-atlas'
Check ($m.command -eq "$app\mod-atlas.exe" -and $m.args.Count -eq 0) "AI app starts the console program"
node scripts/smoke.mjs $m.command
Check ($LASTEXITCODE -eq 0) "MCP smoke test on the installed program"

# The windowless app has to serve the setup page; --no-open keeps CI from needing a browser.
$ui = Start-Process "$app\Mod Atlas.exe" -ArgumentList "ui", "--app", "--no-open" -PassThru
Start-Sleep -Seconds 5
$ports = Get-NetTCPConnection -State Listen -OwningProcess $ui.Id -ErrorAction SilentlyContinue
Check (-not $ui.HasExited -and $ports) "Mod Atlas.exe serves the setup page"
Stop-Process -Id $ui.Id

# Update over a running install, through the app's own download and launch path.
$data = "$env:LOCALAPPDATA\ModAtlas"
Set-Content "$data\keep-me.txt" "saved"
$psi = [Diagnostics.ProcessStartInfo]::new("$app\mod-atlas.exe"); $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true
$server = [Diagnostics.Process]::Start($psi)
$ui = Start-Process "$app\Mod Atlas.exe" -ArgumentList "ui", "--app", "--no-open" -PassThru
Start-Sleep -Seconds 3
$newer = (Get-ChildItem build\upgrade\ModAtlas-Setup-99.0.0.exe).FullName
node scripts/check-update.ts $newer 99.0.0 "$PWD\build\update.log"
Check ($LASTEXITCODE -eq 0) "update started"
$key = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{6E1B6B0E-5B0C-4C57-9B1E-2F7E4F0A9D31}_is1"
for ($i = 0; $i -lt 90 -and -not ((Get-ItemProperty $key).DisplayVersion -eq "99.0.0" -and (Test-Path build\update.log) -and (Select-String "Log closed" build\update.log -Quiet)); $i++) { Start-Sleep -Seconds 2 }
if (Test-Path build\update.log) { Get-Content build\update.log -Tail 30 }
Check ((Get-ItemProperty $key).DisplayVersion -eq "99.0.0") "updated in place"
Check ($server.HasExited -and $ui.HasExited) "running copies were closed for the update"
$again = Get-Process "Mod Atlas" -ErrorAction SilentlyContinue
Check ($again) "app reopened after the update"
$again | Stop-Process -Force
Check ((Get-Content "$data\keep-me.txt") -eq "saved") "saved data kept"
Check ((& "$app\mod-atlas.exe" version) -eq $version) "program runs after the update"
$c = Get-Content $config -Raw | ConvertFrom-Json
Check ($c.mcpServers.'mod-atlas'.command -eq "$app\mod-atlas.exe" -and $c.mcpServers.other) "AI app still connected"
Check (Test-Path "$desktop\Mod Atlas.lnk") "desktop shortcut kept"

# A newer setup over a running install, unattended.
$data = "$env:LOCALAPPDATA\ModAtlas"
Set-Content "$data\keep-me.txt" "saved"
$psi = [Diagnostics.ProcessStartInfo]::new("$app\mod-atlas.exe"); $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true
$server = [Diagnostics.Process]::Start($psi)
Start-Sleep -Seconds 3
$newer = (Get-ChildItem build\upgrade\ModAtlas-Setup-99.0.0.exe).FullName
$p = Start-Process $newer -ArgumentList "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/CLOSEAPPLICATIONS", "/FORCECLOSEAPPLICATIONS", "/LOG=build\update.log" -Wait -PassThru
Check ($p.ExitCode -eq 0) "newer setup finished over a running copy"
$key = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{6E1B6B0E-5B0C-4C57-9B1E-2F7E4F0A9D31}_is1"
Check ((Get-ItemProperty $key).DisplayVersion -eq "99.0.0") "updated in place"
Check ((Get-Content "$data\keep-me.txt") -eq "saved") "saved data kept"
Check ((& "$app\mod-atlas.exe" version) -eq $version) "program runs after the update"
$c = Get-Content $config -Raw | ConvertFrom-Json
Check ($c.mcpServers.'mod-atlas'.command -eq "$app\mod-atlas.exe" -and $c.mcpServers.other) "AI app still connected"
Check (Test-Path "$desktop\Mod Atlas.lnk") "desktop shortcut kept"
# An older setup run unattended must leave the newer copy alone.
$p = Start-Process $setup -ArgumentList "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART" -Wait -PassThru
Check ($p.ExitCode -ne 0 -and (Get-ItemProperty $key).DisplayVersion -eq "99.0.0") "older setup refused"

# What a person sees when the newer version is installed and they open a setup file.
./scripts/shoot-wizard.ps1 -Setup $setup -Out build\wizard-older
./scripts/shoot-wizard.ps1 -Setup $newer -Out build\wizard-same

$p = Start-Process "$app\unins000.exe" -ArgumentList "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART" -Wait -PassThru
Check ($p.ExitCode -eq 0) "uninstaller finished"
Start-Sleep -Seconds 5
Check (-not (Test-Path "$app\mod-atlas.exe") -and -not (Test-Path "$desktop\Mod Atlas.lnk")) "program and shortcut gone"
$c = Get-Content $config -Raw | ConvertFrom-Json
Check (-not $c.mcpServers.'mod-atlas' -and $c.mcpServers.other) "removed from the AI app only"
