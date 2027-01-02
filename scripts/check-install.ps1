# Installs ClankerGUI from its public link the way the README says, on a Windows that has never had it,
# looks whether it really opens, and removes it again. Used by .github/workflows/install.yml.
# It works with what every Windows has, so it also runs in Windows Sandbox:
#   powershell -ExecutionPolicy Bypass -File check-install.ps1 -Out C:\results
param([string]$Out = "install-check", [string]$Launcher = "$PSScriptRoot\..\Install or open ClankerGUI.cmd")

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$download = "https://github.com/DingoDevYT/ClankerGUI/releases/latest/download"
$app = "$env:LOCALAPPDATA\ClankerGUI\clankergui.exe"
$data = "$env:APPDATA\com.clankergui.desktop"
$uninstall = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\ClankerGUI"
$shortcuts = "$([Environment]::GetFolderPath('Desktop'))\ClankerGUI.lnk", "$([Environment]::GetFolderPath('Programs'))\ClankerGUI.lnk"
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing

# Removing it would end the chats of someone who uses it.
if ((Test-Path $app) -or (Test-Path $data)) { throw "ClankerGUI is on this PC already. This is only for a clean Windows." }

New-Item -ItemType Directory -Force $Out | Out-Null
$Out = (Resolve-Path $Out).Path
Start-Transcript "$Out\log.txt" | Out-Null

function Wait-Until([string]$What, [int]$Seconds, [scriptblock]$Ready) {
  $clock = [Diagnostics.Stopwatch]::StartNew()
  while (-not (& $Ready)) {
    if ($clock.Elapsed.TotalSeconds -gt $Seconds) { throw "Waited $Seconds seconds for $What." }
    Start-Sleep -Milliseconds 500
  }
  Write-Host ("ok   {0} ({1:n0} s)" -f $What, $clock.Elapsed.TotalSeconds)
}

function Confirm-That([string]$What, $Good) {
  if (-not $Good) { throw "Not so: $What" }
  Write-Host "ok   $What"
}

# The words in the app's window, read as a screen reader does. That works for a window Windows opened too, and
# however it was started, where a debugging port only works for one this script opens, and not on every Windows.
function Read-Window {
  $running = Get-Process clankergui -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $running) { return "" }
  $its = New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::ProcessIdProperty), $running.Id
  $window = [Windows.Automation.AutomationElement]::RootElement.FindFirst("Children", $its)
  if (-not $window) { return "" }
  # It changes while it is being read.
  try { ($window.FindAll("Descendants", [Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name }) -join "`n" } catch { "" }
}

# What someone in front of it would see.
function Save-Screen([string]$Picture) {
  $screen = [Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bitmap = New-Object Drawing.Bitmap $screen.Width, $screen.Height
  [Drawing.Graphics]::FromImage($bitmap).CopyFromScreen($screen.Location, [Drawing.Point]::Empty, $screen.Size)
  $bitmap.Save("$Out\$Picture")
}

function Stop-App { Get-Process clankergui -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep 2 }

function Confirm-Installed([string]$Version, [string]$Picture) {
  Wait-Until "it is installed, without a question" 240 { (Test-Path $app) -and (Test-Path $uninstall) -and ($shortcuts | Where-Object { Test-Path $_ }).Count -eq 2 }
  Confirm-That "it is version $Version" ((Get-ItemProperty $uninstall).DisplayVersion -eq $Version -and (Get-Item $app).VersionInfo.ProductVersion -like "$Version*")
  $shell = New-Object -ComObject WScript.Shell
  foreach ($shortcut in $shortcuts) { Confirm-That "$shortcut opens it" ($shell.CreateShortcut($shortcut).TargetPath -eq $app) }
  Wait-Until "it opened by itself" 60 { Get-Process clankergui -ErrorAction SilentlyContinue }
  Wait-Until "its window shows the app" 120 { (Read-Window) -match "New chat" }
  if (-not (Get-Command claude -ErrorAction SilentlyContinue)) {
    Wait-Until "it says how to get Claude Code, which is not here" 60 { (Read-Window) -match "Claude Code needs setting up" }
  }
  Save-Screen "$Picture.png"
}

function Remove-App([string[]]$Arguments) {
  Stop-App
  Start-Process "$env:LOCALAPPDATA\ClankerGUI\uninstall.exe" $Arguments
  Wait-Until "uninstalling removes it and its shortcuts" 60 { -not ((Test-Path $app) -or (Test-Path $uninstall) -or ($shortcuts | Where-Object { Test-Path $_ })) }
}

try {
  Write-Host ((Get-CimInstance Win32_OperatingSystem).Caption, [Environment]::OSVersion.Version)
  $runtime = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
  $webview = "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\$runtime", "HKCU:\Software\Microsoft\EdgeUpdate\Clients\$runtime" | Where-Object { Test-Path $_ }
  Write-Host ("WebView2 was here before: " + [bool]$webview)
  $version = (Invoke-RestMethod "$download/latest.json").version

  Write-Host "`nThe setup, as the README has it for a terminal"
  irm "$download/ClankerGUI-Setup.exe" -OutFile "$env:TEMP\ClankerGUI-Setup.exe"; & "$env:TEMP\ClankerGUI-Setup.exe"
  Confirm-Installed $version "installed"

  Write-Host "`nThe file in the folder, with the app there already"
  Stop-App
  & cmd /c "`"$Launcher`""
  Wait-Until "it opens the app" 60 { (Read-Window) -match "New chat" }
  Stop-App
  Start-Process $shortcuts[0]
  Wait-Until "and so does the desktop" 60 { (Read-Window) -match "New chat" }

  Write-Host "`nUninstalling"
  Remove-App "/S"
  Confirm-That "chats and settings stay" (Test-Path "$data\clankergui.db")

  Write-Host "`nThe file in the folder, without the app"
  & cmd /c "`"$Launcher`""
  Confirm-Installed $version "installed-by-file"

  Write-Host "`nUninstalling with everything"
  Remove-App "/S", "/DELETEAPPDATA"
  Wait-Until "chats and settings are gone" 30 { -not (Test-Path $data) }
  Write-Host "`nALL OK"
  "ALL OK" | Set-Content "$Out\result.txt"
} catch {
  Write-Host "`nBAD  $_"
  "BAD $_" | Set-Content "$Out\result.txt"
  # What is on the screen usually says why.
  try {
    Save-Screen "screen.png"
    Write-Host "Its window says:" (Read-Window)
  } catch {}
  exit 1
} finally {
  Stop-Transcript | Out-Null
}
