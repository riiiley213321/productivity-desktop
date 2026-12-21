<#
  Creates a desktop shortcut named "Productivity" that opens the FULL Dashboard
  (the desktop Widget Panel still starts at Windows login).

  Usage:
    powershell -ExecutionPolicy Bypass -File scripts\create-desktop-shortcut.ps1
    powershell -ExecutionPolicy Bypass -File scripts\create-desktop-shortcut.ps1 -ExePath "C:\...\Productivity.exe"
    powershell -ExecutionPolicy Bypass -File scripts\create-desktop-shortcut.ps1 -Remove

  Target resolution order (a packaged .exe is always preferred over the dev runtime):
    1. -ExePath
    2. dist\win-unpacked\Productivity.exe                      (npm run pack)
    3. %LOCALAPPDATA%\Programs\Productivity\Productivity.exe   (installed)
    4. node_modules\electron\dist\electron.exe + project folder (dev fallback)

  The shortcut targets the GUI executable directly, so it never opens a console
  window and never needs `npm start`.
#>

param(
  [string]$ExePath = "",
  [string]$ShortcutName = "Productivity",
  [switch]$Remove
)

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$desktop = [Environment]::GetFolderPath("Desktop")
$lnk = Join-Path $desktop "$ShortcutName.lnk"

if ($Remove) {
  if (Test-Path $lnk) { Remove-Item -Force $lnk; Write-Host "Removed: $lnk" }
  else { Write-Host "Nothing to remove: $lnk" }
  exit 0
}

function FirstExisting($paths) {
  foreach ($p in $paths) { if ($p -and (Test-Path $p)) { return $p } }
  return ""
}

# ---------- resolve the target ----------
$arguments = ""
$mode = ""

if ([string]::IsNullOrWhiteSpace($ExePath)) {
  $packaged = FirstExisting @(
    (Join-Path $root "dist\win-unpacked\Productivity.exe"),
    (Join-Path $env:LOCALAPPDATA "Programs\Productivity\Productivity.exe"),
    (Join-Path ${env:ProgramFiles} "Productivity\Productivity.exe")
  )
  if ($packaged) {
    $ExePath = $packaged
    $arguments = ""            # no args -> panel + full Dashboard
    $mode = "packaged"
  } else {
    $devElectron = Join-Path $root "node_modules\electron\dist\electron.exe"
    if (-not (Test-Path $devElectron)) {
      throw "No packaged app found and Electron is not installed. Run 'npm install' and 'npm run pack' first, or pass -ExePath <Productivity.exe>."
    }
    $ExePath = $devElectron
    $arguments = '"' + $root + '"'   # electron <project>  -> panel + Dashboard
    $mode = "development"
  }
} else {
  if (-not (Test-Path $ExePath)) { throw "Target not found: $ExePath" }
  $mode = "explicit"
}

# ---------- create the shortcut ----------
$shell = New-Object -ComObject WScript.Shell
$sc = $shell.CreateShortcut($lnk)
$sc.TargetPath = $ExePath
if ($arguments) { $sc.Arguments = $arguments }
if ($mode -eq "packaged") { $sc.WorkingDirectory = Split-Path -Parent $ExePath } else { $sc.WorkingDirectory = $root }

$icon = FirstExisting @(
  (Join-Path $root "electron\icon.ico"),
  (Join-Path $root "electron\icon.png")
)
if ($icon) { $sc.IconLocation = $icon }

$sc.Description = "Productivity - open the full Dashboard"
$sc.WindowStyle = 1   # normal window, no console
$sc.Save()

Write-Host ""
Write-Host "Desktop shortcut created" -ForegroundColor Green
Write-Host "  shortcut : $lnk"
Write-Host "  target   : $ExePath $arguments"
Write-Host "  mode     : $mode"
if ($icon) { Write-Host "  icon     : $icon" }
if ($mode -eq "development") {
  Write-Host ""
  Write-Host "NOTE: this points at the development runtime. Run 'npm run pack' and re-run" -ForegroundColor Yellow
  Write-Host "      this script to switch the shortcut to the packaged Productivity.exe." -ForegroundColor Yellow
}
