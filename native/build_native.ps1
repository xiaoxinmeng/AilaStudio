#Requires -Version 5.1
# Aila Studio native-shell build script. Writes only under AilaUi\native.
param(
  [string] $Source = (Join-Path $PSScriptRoot "src\AiliClient.cs"),
  [string] $SplashSource = (Join-Path $PSScriptRoot "src\BrandSplash.cs"),
  [string] $TrayFlyoutSource = (Join-Path $PSScriptRoot "src\TrayFlyout.cs"),
  [string] $BrandIcon = (Join-Path $PSScriptRoot "assets\aila.ico"),
  [string] $OutDir = (Join-Path $PSScriptRoot "build"),
  [string] $WebView2Version = "1.0.2903.40",
  [string] $NugetRoot = (Join-Path $env:USERPROFILE ".nuget\packages\microsoft.web.webview2")
)
$ErrorActionPreference = "Stop"
if (-not (Test-Path $Source)) { throw "missing source: $Source" }
if (-not (Test-Path $SplashSource)) { throw "missing source: $SplashSource" }
if (-not (Test-Path $TrayFlyoutSource)) { throw "missing source: $TrayFlyoutSource" }
$cscandidates = @(
  "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe",
  "C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe"
)
$csc = $cscandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $csc) { throw "csc.exe not found; install .NET Framework 4.x developer tools" }
$fw = Split-Path $csc
$webRoot = Join-Path $NugetRoot $WebView2Version
$lib = Join-Path $webRoot "lib\net462"
$loader = Join-Path $webRoot "build\native\x64\WebView2Loader.dll"
$refs = @(
  (Join-Path $fw "mscorlib.dll"),
  (Join-Path $fw "System.dll"),
  (Join-Path $fw "System.Core.dll"),
  (Join-Path $fw "System.Drawing.dll"),
  (Join-Path $fw "System.Windows.Forms.dll"),
  (Join-Path $lib "Microsoft.Web.WebView2.Core.dll"),
  (Join-Path $lib "Microsoft.Web.WebView2.WinForms.dll")
)
$missing = @($refs | Where-Object { -not (Test-Path $_) })
if ($missing.Count -gt 0) { throw "missing references: $($missing -join "; ")" }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$refArgs = @(); foreach ($r in $refs) { $refArgs += "/r:$r" }
$exe = Join-Path $OutDir "AilaStudio.exe"
$iconArg = @(); if (Test-Path $BrandIcon) { $iconArg = @("/win32icon:$BrandIcon") }
& $csc /nologo /target:winexe /langversion:5 /optimize+ /platform:x64 /utf8output /out:$exe @iconArg @refArgs $Source $SplashSource $TrayFlyoutSource 2>&1
if ($LASTEXITCODE -ne 0) { throw "csc failed with exit $LASTEXITCODE" }
Copy-Item (Join-Path $lib "Microsoft.Web.WebView2.Core.dll") $OutDir -Force
Copy-Item (Join-Path $lib "Microsoft.Web.WebView2.WinForms.dll") $OutDir -Force
Copy-Item $loader $OutDir -Force
$assetOut = Join-Path $OutDir "assets"
$trayMenu = Join-Path $PSScriptRoot "assets\tray-menu.html"
if (-not (Test-Path $trayMenu)) { throw "missing tray menu asset: $trayMenu" }
New-Item -ItemType Directory -Force -Path $assetOut | Out-Null
if (Test-Path $BrandIcon) { Copy-Item $BrandIcon $assetOut -Force }
Copy-Item $trayMenu $assetOut -Force
Write-Output "built: $exe"
Get-ChildItem $OutDir | Select-Object Name,Length | Format-Table -AutoSize | Out-String -Width 200
