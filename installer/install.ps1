# Installs or updates Mod Atlas for the current user.
#   -Dir     where to install        -Branch  which branch or tag to download when not run from a full copy
#   -NoConfigure  leave AI clients alone
param([string]$Dir = "$env:LOCALAPPDATA\Programs\ModAtlas", [string]$Branch = "main", [switch]$NoConfigure)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$repo = "BrodXI/ModAtlasMCP"
function Say($t) { Write-Host "  $t" }
function Good-Node($exe) {
  try { $v = & $exe -p "process.versions.node" 2>$null; return ([version]$v -ge [version]"22.13.0") } catch { return $false }
}
Write-Host "Mod Atlas"
$tmp = Join-Path ([IO.Path]::GetTempPath()) ("mod-atlas-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tmp | Out-Null
try {
  # --- files: next to this script when the whole project was downloaded, otherwise from GitHub
  $src = Split-Path -Parent $PSScriptRoot
  if (-not $src -or -not (Test-Path (Join-Path $src "dist\mod-atlas.mjs"))) {
    Say "Downloading Mod Atlas ($Branch)"
    Invoke-WebRequest -UseBasicParsing "https://codeload.github.com/$repo/zip/$Branch" -OutFile "$tmp\src.zip"
    Expand-Archive "$tmp\src.zip" "$tmp\src"
    $src = (Get-ChildItem "$tmp\src" -Directory | Select-Object -First 1).FullName
  }
  # --- Node 22.13 or newer: use the installed one, or put a private copy beside the app
  $node = $null
  $found = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($found -and (Good-Node $found.Source)) { $node = $found.Source; Say "Using Node at $node" }
  if (-not $node -and (Test-Path "$Dir\node\node.exe") -and (Good-Node "$Dir\node\node.exe")) { $node = "$Dir\node\node.exe"; Say "Using the private Node copy" }
  if (-not $node) {
    $arch = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64" -or $env:PROCESSOR_ARCHITEW6432 -eq "ARM64") { "arm64" } else { "x64" }
    Say "Downloading a private copy of Node (nothing is installed system-wide)"
    $sums = (Invoke-WebRequest -UseBasicParsing "https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt").Content
    if ($sums -is [byte[]]) { $sums = [Text.Encoding]::UTF8.GetString($sums) }
    $line = $sums -split "`n" | Where-Object { $_ -match "node-v[\d.]+-win-$arch\.zip\s*$" } | Select-Object -First 1
    if (-not $line) { throw "nodejs.org lists no Node 22 build for $arch" }
    $hash, $file = ($line.Trim() -split "\s+")
    Invoke-WebRequest -UseBasicParsing "https://nodejs.org/dist/latest-v22.x/$file" -OutFile "$tmp\node.zip"
    if ((Get-FileHash "$tmp\node.zip" -Algorithm SHA256).Hash -ne $hash) { throw "The Node download does not match its published checksum" }
    Expand-Archive "$tmp\node.zip" "$tmp\node"
    New-Item -ItemType Directory -Force -Path "$Dir\node" | Out-Null
    Copy-Item (Join-Path (Get-ChildItem "$tmp\node" -Directory | Select-Object -First 1).FullName "node.exe") "$Dir\node\node.exe" -Force
    $node = "$Dir\node\node.exe"
  }
  # --- copy the app; data lives elsewhere and is kept across updates
  if ((Resolve-Path $src).Path.TrimEnd("\") -ne $Dir.TrimEnd("\")) {
    foreach ($d in "dist", "skill", "installer", "docs") {
      if (Test-Path "$src\$d") { New-Item -ItemType Directory -Force -Path "$Dir\$d" | Out-Null; Copy-Item "$src\$d\*" "$Dir\$d" -Recurse -Force }
    }
    foreach ($f in "README.md", "LICENSE", "NOTICE.md") { if (Test-Path "$src\$f") { Copy-Item "$src\$f" $Dir -Force } }
  }
  Set-Content -Encoding ASCII "$Dir\mod-atlas.cmd" "@echo off`r`n`"$node`" `"%~dp0dist\mod-atlas.mjs`" %*"
  $v = & $node "$Dir\dist\mod-atlas.mjs" version
  if ($LASTEXITCODE -ne 0) { throw "Mod Atlas was copied but does not start" }
  Say "Installed version $v to $Dir"
  # --- user PATH, so 'mod-atlas ui' works in a new terminal
  $path = [Environment]::GetEnvironmentVariable("Path", "User")
  if (($path -split ";") -notcontains $Dir) { [Environment]::SetEnvironmentVariable("Path", (@($path, $Dir) | Where-Object { $_ }) -join ";", "User"); Say "Added mod-atlas to your PATH" }
  if (-not $NoConfigure) {
    Say "Setting up AI clients:"
    & $node "$Dir\dist\mod-atlas.mjs" configure | ForEach-Object { Say "  $_" }
    if ($LASTEXITCODE -ne 0) { throw "Client setup failed; see docs\INSTALL.md for manual setup" }
  }
  # --- shortcuts that open the setup page
  $places = @(
    @{ Folder = "$env:APPDATA\Microsoft\Windows\Start Menu\Programs"; Name = "Mod Atlas settings"; Label = "Start menu" },
    @{ Folder = [Environment]::GetFolderPath("Desktop"); Name = "Mod Atlas"; Label = "Desktop" })
  foreach ($s in $places) {
    if (-not $s.Folder -or -not (Test-Path $s.Folder)) { continue }
    try {
      $lnk = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $s.Folder "$($s.Name).lnk"))
      $lnk.TargetPath = "$Dir\mod-atlas.cmd"; $lnk.Arguments = "ui"; $lnk.Save()
      Say "$($s.Label): $($s.Name)"
    } catch { Say "Could not add the $($s.Label) shortcut: $($_.Exception.Message)" }
  }
  Write-Host "`nDone. Restart your AI client, then ask it for mods. Settings and keys: open Mod Atlas on your desktop."
  # Show the setup page, except in unattended runs. Its window closes when you press Finish on the page.
  if (-not $NoConfigure -and -not $env:MODATLAS_NO_PAUSE) {
    Say "Opening setup in your browser"
    Start-Process -FilePath "$Dir\mod-atlas.cmd" -ArgumentList "ui" -WindowStyle Minimized
  }
} finally { Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue }
