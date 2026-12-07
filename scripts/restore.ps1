#Requires -Version 5.1
<#
  restore.ps1 - remove the whale widget and put index.html back.

  Steps:
    1. restores index.html from the newest backup recorded in backups\manifest.json
    2. removes resources\web-dist\oc-whale
    3. unregisters the logon task and stops a running sidecar
    4. verifies the injection marker is gone

  Usage:
    powershell -ExecutionPolicy Bypass -File scripts\restore.ps1
    powershell -ExecutionPolicy Bypass -File scripts\restore.ps1 -Target "C:\Path\To\OpenChamber-dev"
#>
[CmdletBinding()]
param(
  [string]$Target = "$env:ProgramFiles\OpenChamber",
  [string]$Repo = '',
  [switch]$KeepSidecar
)

$ErrorActionPreference = 'Stop'

# $PSScriptRoot 在 param 默认值里不可靠（相对路径调用时为空），所以在这里解析
if ([string]::IsNullOrWhiteSpace($Repo)) {
  $self = $PSCommandPath
  if ([string]::IsNullOrWhiteSpace($self)) { $self = $MyInvocation.MyCommand.Path }
  $Repo = Split-Path -Parent (Split-Path -Parent $self)
}
$Marker = 'data-oc-whale="1"'
$TaskName = 'OpenChamberWhaleSidecar'

function Write-Step([string]$Text) { Write-Host "==> $Text" -ForegroundColor Cyan }
function Write-Ok([string]$Text) { Write-Host "    $Text" -ForegroundColor Green }
function Write-Warn2([string]$Text) { Write-Host "    $Text" -ForegroundColor Yellow }
function Fail([string]$Text) { Write-Host "ERROR: $Text" -ForegroundColor Red; exit 1 }

$repoFull = (Resolve-Path -LiteralPath $Repo).Path
$webDist = Join-Path $Target 'resources\web-dist'
$index = Join-Path $webDist 'index.html'
$backupDir = Join-Path $repoFull 'backups'
$manifestPath = Join-Path $backupDir 'manifest.json'
$dest = Join-Path $webDist 'oc-whale'

Write-Step "Target: $Target"
if (-not (Test-Path -LiteralPath $index)) { Fail "index.html not found: $index" }

# ---- 1. 选择备份 ----
if (-not (Test-Path -LiteralPath $manifestPath)) { Fail "no backups\manifest.json - nothing to restore from." }
$manifest = @()
try {
  $parsed = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  if ($parsed -is [System.Array]) { $manifest = $parsed } else { $manifest = @($parsed) }
} catch { Fail "manifest.json is unreadable." }

$current = [System.IO.File]::ReadAllText($index)
$currentHash = (Get-FileHash -LiteralPath $index -Algorithm SHA256).Hash.ToLower()

$candidates = @($manifest | Where-Object { $_.target -eq $Target } | Sort-Object createdAt -Descending)
if ($candidates.Count -eq 0) {
  Fail "manifest has no backup for target '$Target'. Nothing was restored. (Check -Target, or re-run apply.ps1 to create a backup first.)"
}

$chosen = $candidates[0]
$chosenPath = Join-Path $backupDir $chosen.file
if (-not (Test-Path -LiteralPath $chosenPath)) { Fail "backup file missing: $chosenPath" }

if ($current.Contains($Marker)) {
  $backupHash = (Get-FileHash -LiteralPath $chosenPath -Algorithm SHA256).Hash.ToLower()
  if ($backupHash -ne $chosen.sha256) { Fail "backup file does not match its recorded sha256 - refusing to restore." }

  # 强校验：把当前文件里我们加的那一行精确去掉后，必须与备份逐字节一致。
  # 这样即使磁盘上已被别的工具改过，也不会用旧备份覆盖掉对方的改动。
  $backupText = [System.IO.File]::ReadAllText($chosenPath)
  $lineText = '<script src="/oc-whale/whale.js" data-oc-whale="1"></script>'
  $at = $current.IndexOf($lineText)
  if ($at -lt 0) { Fail 'internal: widget line not found by exact match.' }
  $lineStart = $current.LastIndexOf("`n", $at) + 1
  $lineEnd = $current.IndexOf("`n", $at)
  if ($lineEnd -lt 0) { $lineEnd = $current.Length } else { $lineEnd = $lineEnd + 1 }
  $stripped = $current.Remove($lineStart, $lineEnd - $lineStart)
  if ($stripped -ne $backupText) {
    Fail "current index.html minus the widget line does not match the backup - refusing to overwrite (inspect manually)."
  }
  Copy-Item -LiteralPath $chosenPath -Destination $index -Force
  Write-Ok "index.html restored from backups\$($chosen.file)"
} else {
  Write-Warn2 "index.html has no widget marker; it will be left untouched (a newer OpenChamber update probably replaced it)."
}

# ---- 2. 移除资源目录 ----
if (Test-Path -LiteralPath $dest) {
  Remove-Item -LiteralPath $dest -Recurse -Force
  Write-Ok "removed resources\web-dist\oc-whale"
} else {
  Write-Ok "resources\web-dist\oc-whale already absent"
}

# ---- 3. 卸载任务 + 停掉 sidecar ----
if (-not $KeepSidecar) {
  $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($task) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Ok "logon task '$TaskName' removed"
  } else {
    Write-Ok "logon task '$TaskName' not present"
  }
  try {
    Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -and $_.CommandLine -match 'oc-whale' -and $_.CommandLine -match 'server\.mjs' } |
      ForEach-Object {
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
        Write-Ok "stopped sidecar pid $($_.ProcessId)"
      }
  } catch {}
}

# ---- 4. 校验 ----
$after = [System.IO.File]::ReadAllText($index)
if ($after.Contains($Marker)) { Fail "marker still present after restore - inspect $index manually." }
# 还原统计面板的 60s 自动刷新补丁
Write-Step "Restoring usage stats auto-refresh"
$assetsDir = Join-Path $webDist 'assets'
$usageBaks = @()
if (Test-Path -LiteralPath $assetsDir) {
  $usageBaks = @(Get-ChildItem -LiteralPath $assetsDir -Filter 'UsageStatsView-*.js.bak-ocw-usage-refresh' -File -ErrorAction SilentlyContinue)
  foreach ($b in $usageBaks) {
    $target = $b.FullName.Substring(0, $b.FullName.Length - '.bak-ocw-usage-refresh'.Length)
    Copy-Item -LiteralPath $b.FullName -Destination $target -Force
    Remove-Item -LiteralPath $b.FullName -Force
  }
}
if ($usageBaks.Count -gt 0) { Write-Ok "restored $($usageBaks.Count) usage stats bundle(s)" } else { Write-Ok "no usage stats patch to restore" }

Write-Step "Done - widget removed, index.html is back to the backed-up version."
Write-Ok "Restart OpenChamber to unload the injected script."
