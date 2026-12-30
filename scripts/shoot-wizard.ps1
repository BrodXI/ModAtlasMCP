# CI only: opens a setup file over an install and saves pictures of its first two pages. Installs nothing.
param([string]$Setup, [string]$Out)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
function Shot($file) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $img = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($img)
  $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $img.Save($file); $g.Dispose(); $img.Dispose()
}
$p = Start-Process $Setup -ArgumentList "/NORESTART" -PassThru
Start-Sleep -Seconds 5
(New-Object -ComObject WScript.Shell).AppActivate("Mod Atlas") | Out-Null
Start-Sleep -Seconds 1
Shot "$Out-choice.png"
[System.Windows.Forms.SendKeys]::SendWait("{ENTER}")
Start-Sleep -Seconds 2
Shot "$Out-next.png"
# Only the pages were wanted: stop the setup and the copy of itself it runs from.
Get-Process | Where-Object { $_.ProcessName -like "ModAtlas-Setup*" } | Stop-Process -Force
