<#
  Builds the Productivity app icon set from a source image.

  Usage:
    powershell -ExecutionPolicy Bypass -File scripts\make-app-icon.ps1
    powershell -ExecutionPolicy Bypass -File scripts\make-app-icon.ps1 -Source "C:\path\to\icon.png"

  Looks for  icon-source.png / .jpg / .jpeg / .bmp  in the project root when
  -Source is not given, then produces in electron\ :
      icon.ico        16, 24, 32, 48, 64, 128, 256
      icon.png        512x512
      tray-icon.png   32x32 (system tray)

  System.Drawing decodes any common format; scripts\make-app-icon.js does the
  trimming, background removal, resizing and encoding (no npm dependencies).
#>

param(
  [string]$Source = "",
  [string]$OutDir = ""
)

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($OutDir)) { $OutDir = Join-Path $root "electron" }

# ---------- locate the source image ----------
if ([string]::IsNullOrWhiteSpace($Source)) {
  $candidates = @("icon-source.png", "icon-source.jpg", "icon-source.jpeg", "icon-source.bmp", "icon-source.webp")
  foreach ($c in $candidates) {
    $p = Join-Path $root $c
    if (Test-Path $p) { $Source = $p; break }
  }
}
if ([string]::IsNullOrWhiteSpace($Source) -or -not (Test-Path $Source)) {
  Write-Host ""
  Write-Host "Source image not found." -ForegroundColor Yellow
  Write-Host "Save the reference picture as:" -ForegroundColor Yellow
  Write-Host "    $root\icon-source.png" -ForegroundColor Cyan
  Write-Host "or pass it explicitly:  -Source `"C:\path\to\icon.png`"" -ForegroundColor Yellow
  Write-Host ""
  exit 1
}

$Source = (Resolve-Path $Source).Path
Write-Host "[icon] source: $Source"

# ---------- decode to raw BGRA ----------
Add-Type -AssemblyName System.Drawing

$img = [System.Drawing.Image]::FromFile($Source)
$w = $img.Width
$h = $img.Height

$bmp = New-Object System.Drawing.Bitmap $w, $h, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CompositingMode = [System.Drawing.Drawing2D.CompositingMode]::SourceCopy
$g.DrawImage($img, (New-Object System.Drawing.Rectangle 0, 0, $w, $h))
$g.Dispose()
$img.Dispose()

$rect = New-Object System.Drawing.Rectangle 0, 0, $w, $h
$data = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$stride = $data.Stride
$bytes = New-Object byte[] ($stride * $h)
[System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $bytes, 0, $bytes.Length)
$bmp.UnlockBits($data)
$bmp.Dispose()

$tmp = Join-Path $env:TEMP ("productivity-icon-{0}.bgra" -f ([guid]::NewGuid().ToString("N")))
[System.IO.File]::WriteAllBytes($tmp, $bytes)
Write-Host "[icon] decoded ${w}x${h} (stride $stride) -> $tmp"

# ---------- process + encode with node ----------
$js = Join-Path $PSScriptRoot "make-app-icon.js"
& node $js $tmp $w $h $stride $OutDir
$code = $LASTEXITCODE
Remove-Item -Force $tmp -ErrorAction SilentlyContinue

if ($code -ne 0) {
  Write-Host "[icon] FAILED (node exited $code)" -ForegroundColor Red
  exit $code
}

Write-Host ""
Write-Host "Icon set written to $OutDir :" -ForegroundColor Green
Get-ChildItem $OutDir -Filter "icon.*" | ForEach-Object { "  {0,-16} {1,8} bytes" -f $_.Name, $_.Length }
Get-ChildItem $OutDir -Filter "tray-icon.png" | ForEach-Object { "  {0,-16} {1,8} bytes" -f $_.Name, $_.Length }
