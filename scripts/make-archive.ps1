#Requires -Version 5.1
<#
  make-archive.ps1 - build the local archive (zip + git bundle + checksums).

  Not for upstream submission: this packages the OpenChamber port so it can be
  restored or re-applied after an OpenChamber update.

  Output (in <repo>\dist):
    oc-whale-<version>-<yyyyMMdd>.zip
    oc-whale-history-<version>.bundle
    SHA256SUMS.txt
#>
[CmdletBinding()]
param(
  [string]$Repo = '',
  [string]$OutDir = ''
)

$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($Repo)) {
  $self = $PSCommandPath
  if ([string]::IsNullOrWhiteSpace($self)) { $self = $MyInvocation.MyCommand.Path }
  $Repo = Split-Path -Parent (Split-Path -Parent $self)
}
$Repo = (Resolve-Path -LiteralPath $Repo).Path
if ([string]::IsNullOrWhiteSpace($OutDir)) { $OutDir = Join-Path $Repo 'dist' }
New-Item -ItemType Directory -Path $OutDir -Force | Out-Null

$version = (Get-Content -LiteralPath (Join-Path $Repo 'VERSION') -Raw).Trim()
if (-not $version) { throw 'VERSION is empty' }
$stamp = Get-Date -Format 'yyyyMMdd'

$stage = Join-Path $env:TEMP ('oc-whale-pack-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path (Join-Path $stage 'oc-whale') -Force | Out-Null
Write-Host "Staging $Repo -> $stage" -ForegroundColor Cyan

# 只打包 git 跟踪的文件，避免把 data/、backups/、start-sidecar.vbs 等本机产物带进档案
$tracked = @()
try { $tracked = @(git -C $Repo ls-files 2>$null) } catch {}
if ($tracked.Count -gt 0) {
  foreach ($rel in $tracked) {
    $srcPath = Join-Path $Repo $rel
    if (-not (Test-Path -LiteralPath $srcPath)) { continue }
    $dstPath = Join-Path (Join-Path $stage 'oc-whale') $rel
    New-Item -ItemType Directory -Path (Split-Path -Parent $dstPath) -Force | Out-Null
    Copy-Item -LiteralPath $srcPath -Destination $dstPath -Force
  }
} else {
  $exclude = @('.git', 'data', 'backups', 'dist', 'node_modules', '.npm-cache')
  Get-ChildItem -LiteralPath $Repo -Force | Where-Object { $exclude -notcontains $_.Name } | ForEach-Object {
    Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $stage 'oc-whale') -Recurse -Force
  }
}

$commit = ''
try { $commit = (git -C $Repo rev-parse HEAD 2>$null).Trim() } catch {}
$fileCount = (Get-ChildItem -LiteralPath (Join-Path $stage 'oc-whale') -Recurse -File).Count
$info = [pscustomobject]@{
  name            = 'oc-whale'
  version         = $version
  packagedAt      = (Get-Date).ToString('o')
  repoCommit      = $commit
  openchamber     = @{ applied = '2.8.0'; audited = '2.8.0' }
  injection       = @{ file = 'resources/web-dist/index.html'; line = '<script src="/oc-whale/whale.js" data-oc-whale="1"></script>' }
  deployedFiles   = 11
  packagedFiles   = $fileCount
  sidecar         = @{ host = '127.0.0.1'; port = 47831; node = '>=22.5' }
  license         = 'MIT (see LICENSE / LICENSE.upstream / NOTICE.md)'
}
$infoJson = $info | ConvertTo-Json -Depth 5
[System.IO.File]::WriteAllText((Join-Path $stage 'PATCH-INFO.json'), $infoJson, (New-Object System.Text.UTF8Encoding($false)))

# 同一版本的旧日期包直接清掉，避免 dist 里堆积同名不同日的 zip
Get-ChildItem -LiteralPath $OutDir -Filter ("oc-whale-$version-*.zip") -File -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
$zip = Join-Path $OutDir ("oc-whale-$version-$stamp.zip")
if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
Write-Host "Compressing $zip" -ForegroundColor Cyan
Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -CompressionLevel Optimal

$bundle = Join-Path $OutDir ("oc-whale-history-$version.bundle")
if (Test-Path -LiteralPath $bundle) { Remove-Item -LiteralPath $bundle -Force }
Write-Host "Bundling git history $bundle" -ForegroundColor Cyan
& git -C $Repo bundle create $bundle --all | Out-Null

$lines = @()
$archives = @(Get-ChildItem -LiteralPath $OutDir -File -ErrorAction SilentlyContinue |
  Where-Object { $_.Extension -eq '.zip' -or $_.Extension -eq '.bundle' } | Sort-Object Name)
foreach ($f in $archives) {
  $hash = (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash.ToLower()
  $lines += "$hash *" + $f.Name
}
[System.IO.File]::WriteAllLines((Join-Path $OutDir 'SHA256SUMS.txt'), $lines, (New-Object System.Text.UTF8Encoding($false)))

Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
Write-Host "Done:" -ForegroundColor Green
$lines | ForEach-Object { Write-Host "  $_" }
Write-Host "  zip size: $([math]::Round((Get-Item $zip).Length / 1MB, 2)) MB"
