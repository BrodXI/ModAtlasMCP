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

$p = Start-Process "$app\unins000.exe" -ArgumentList "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART" -Wait -PassThru
Check ($p.ExitCode -eq 0) "uninstaller finished"
Start-Sleep -Seconds 5
Check (-not (Test-Path "$app\mod-atlas.exe") -and -not (Test-Path "$desktop\Mod Atlas.lnk")) "program and shortcut gone"
$c = Get-Content $config -Raw | ConvertFrom-Json
Check (-not $c.mcpServers.'mod-atlas' -and $c.mcpServers.other) "removed from the AI app only"
