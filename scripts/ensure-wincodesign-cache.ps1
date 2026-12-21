<#
  Repairs electron-builder's "winCodeSign" cache so that `npm run pack` / `npm run dist`
  can stamp the app icon into Productivity.exe.

  Why this is needed
  ------------------
  On Windows, electron-builder edits the executable's resources (icon, version info)
  through app-builder.exe's internal `rcedit` command, which downloads the "winCodeSign"
  package into:
      %LOCALAPPDATA%\electron-builder\Cache\winCodeSign\winCodeSign-2.6.0
  app-builder extracts that archive with 7-Zip, and the archive contains two macOS-only
  symbolic links (darwin\10.12\lib\libcrypto.dylib, libssl.dylib). Creating a symbolic
  link on Windows requires either administrator rights or Developer Mode, so the
  extraction aborts with:

      ERROR: Cannot create symbolic link : 客户端没有所需的特权
      Cannot spawn ... app-builder.exe: Error: spawn EPERM   (or "cannot execute")

  electron-builder retries the download 4 times and then fails, so NO packaged exe is
  produced. The darwin/ folder is only used when signing on macOS, so it can simply be
  skipped: this script extracts the same archive with `-x!darwin` straight into the
  directory app-builder expects.

  Usage:
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ensure-wincodesign-cache.ps1
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ensure-wincodesign-cache.ps1 -Force
#>

param(
  [switch]$Force
)

$ErrorActionPreference = "Continue"

$WCS_VERSION = "2.6.0"
$ARCHIVE_URL = "https://github.com/electron-userland/electron-builder-binaries/releases/download/winCodeSign-$WCS_VERSION/winCodeSign-$WCS_VERSION.7z"

function Info($m) { Write-Host "  $m" }

Write-Host "winCodeSign cache check" -ForegroundColor Cyan

# ---------- locate the cache ----------
$cacheRoot = $env:ELECTRON_BUILDER_CACHE
if ([string]::IsNullOrWhiteSpace($cacheRoot)) {
  $cacheRoot = Join-Path $env:LOCALAPPDATA "electron-builder\Cache"
}
$wcsDir = Join-Path $cacheRoot "winCodeSign"
$target = Join-Path $wcsDir "winCodeSign-$WCS_VERSION"
$marker = Join-Path $target "rcedit-x64.exe"

if ((Test-Path $marker) -and -not $Force) {
  Write-Host "  OK - already valid: $target" -ForegroundColor Green
  exit 0
}

Info "cache root : $cacheRoot"
Info "target dir : $target"

# ---------- find 7za ----------
$sevenZa = Join-Path (Split-Path -Parent $PSScriptRoot) "node_modules\7zip-bin\win\x64\7za.exe"
if (-not (Test-Path $sevenZa)) {
  Write-Host "  WARN: 7za.exe not found at $sevenZa - skipping (run 'npm install' first)." -ForegroundColor Yellow
  exit 0
}

# ---------- obtain the archive ----------
New-Item -ItemType Directory -Path $wcsDir -Force | Out-Null

$archive = Join-Path $wcsDir "winCodeSign-$WCS_VERSION.7z"
if (-not (Test-Path $archive)) {
  # app-builder may have left the archive under a random name from a failed attempt
  $stray = Get-ChildItem $wcsDir -File -Filter "*.7z" -ErrorAction SilentlyContinue |
           Sort-Object Length -Descending | Select-Object -First 1
  if ($stray -and $stray.Length -gt 1000000) {
    Info "reusing archive : $($stray.Name)"
    $archive = $stray.FullName
  }
}

if (-not (Test-Path $archive)) {
  Info "downloading    : $ARCHIVE_URL"
  try {
    $old = $ProgressPreference
    $ProgressPreference = "SilentlyContinue"
    Invoke-WebRequest -Uri $ARCHIVE_URL -OutFile $archive -UseBasicParsing -TimeoutSec 120
    $ProgressPreference = $old
  } catch {
    Write-Host "  WARN: download failed ($($_.Exception.Message))." -ForegroundColor Yellow
    Write-Host "        Check your network, then re-run this script." -ForegroundColor Yellow
    exit 0
  }
}
Info "archive        : $archive ($((Get-Item $archive).Length) bytes)"

# ---------- extract, skipping the macOS-only symlinks ----------
$staging = Join-Path ([System.IO.Path]::GetTempPath()) ("productivity-wcs-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $staging -Force | Out-Null

& $sevenZa x $archive "-o$staging" "-x!darwin" -y > $null 2>&1
$code = $LASTEXITCODE

if ($code -ne 0 -or -not (Test-Path (Join-Path $staging "rcedit-x64.exe"))) {
  Write-Host "  WARN: extraction failed (7za exit $code)." -ForegroundColor Yellow
  Remove-Item $staging -Recurse -Force -ErrorAction SilentlyContinue
  exit 0
}

# ---------- install into the layout app-builder accepts ----------
Remove-Item $target -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path $target -Force | Out-Null
Copy-Item (Join-Path $staging "*") $target -Recurse -Force
Remove-Item $staging -Recurse -Force -ErrorAction SilentlyContinue

# clean up the leftover random extraction dirs from failed attempts
Get-ChildItem $wcsDir -Directory -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -match '^\d+$' } |
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue

if (Test-Path $marker) {
  Write-Host "  FIXED - app-builder will now find rcedit at:" -ForegroundColor Green
  Info $target
} else {
  Write-Host "  WARN: rcedit-x64.exe is still missing after extraction." -ForegroundColor Yellow
}
exit 0
