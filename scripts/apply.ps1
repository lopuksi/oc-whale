#Requires -Version 5.1
<#
  apply.ps1 - install the whale widget into an OpenChamber installation.

  What it does (idempotent):
    1. verifies resources\web-dist\index.html is editable and has no CSP meta
    2. backs up index.html into <repo>\backups (once per original content hash)
    3. mirrors <repo>\whale  ->  <target>\resources\web-dist\oc-whale
    4. adds exactly ONE line to index.html: <script src="/oc-whale/whale.js" ...>
    5. registers + starts the sidecar as a per-user logon task (unless -SkipSidecar)

  Re-run after every OpenChamber auto-update: the update replaces resources\,
  so the line and oc-whale\ disappear; this script puts them back and keeps the
  pre-update backup intact.

  Usage:
    powershell -ExecutionPolicy Bypass -File scripts\apply.ps1
    powershell -ExecutionPolicy Bypass -File scripts\apply.ps1 -Target "C:\Path\To\OpenChamber-dev"
    powershell -ExecutionPolicy Bypass -File scripts\apply.ps1 -SkipSidecar
#>
[CmdletBinding()]
param(
  [string]$Target = "$env:ProgramFiles\OpenChamber",
  [string]$Repo = '',
  [switch]$SkipSidecar,
  [switch]$DryRun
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
$version = ''
try { $version = (Get-Content -LiteralPath (Join-Path $Repo 'VERSION') -Raw).Trim() } catch {}
$vq = if ($version) { '?v=' + $version } else { '' }
$Snippet = '    <script src="/oc-whale/whale.js' + $vq + '" data-oc-whale="1"></script>'

function Write-Step([string]$Text) { Write-Host "==> $Text" -ForegroundColor Cyan }
function Write-Ok([string]$Text) { Write-Host "    $Text" -ForegroundColor Green }
function Write-Warn2([string]$Text) { Write-Host "    $Text" -ForegroundColor Yellow }
function Fail([string]$Text) {
  Write-Host "ERROR: $Text" -ForegroundColor Red
  exit 1
}

$webDist = Join-Path $Target 'resources\web-dist'
$index = Join-Path $webDist 'index.html'
$repoFull = (Resolve-Path -LiteralPath $Repo).Path
$whaleSrc = Join-Path $repoFull 'whale'
$backupDir = Join-Path $repoFull 'backups'
$manifestPath = Join-Path $backupDir 'manifest.json'

Write-Step "Target: $Target"
if (-not (Test-Path -LiteralPath $Target)) { Fail "OpenChamber folder not found: $Target" }
if (-not (Test-Path -LiteralPath $index)) { Fail "index.html not found: $index (web-dist moved into app.asar? see README)" }
if (-not (Test-Path -LiteralPath $whaleSrc)) { Fail "widget sources not found: $whaleSrc" }

# ---- 1. 兼容性检查：CSP / SRI / 注入锚点 ----
$original = [System.IO.File]::ReadAllText($index)
if ($original -match 'http-equiv\s*=\s*["'']?Content-Security-Policy') {
  Fail "index.html now ships a Content-Security-Policy meta tag. Injection would be blocked. See README 'upstream changes'."
}
if ($original -match 'integrity\s*=\s*["'']sha(256|384|512)-') {
  Write-Warn2 "index.html contains Subresource Integrity attributes (we do not modify hashed assets, so this is only informational)."
}
$bodyMatches = [regex]::Matches($original, '</body>', 'IgnoreCase')
if ($bodyMatches.Count -lt 1) { Fail "could not find </body> in index.html - refusing to guess the injection point." }

# ---- 2. 备份（按原始内容哈希去重） ----
$alreadyInjected = $original.Contains($Marker)
$originalHash = ''
if ($alreadyInjected) {
  Write-Step "index.html already carries the widget line - nothing to inject"
} else {
  if (-not (Test-Path -LiteralPath $backupDir)) { New-Item -ItemType Directory -Path $backupDir | Out-Null }
  $originalHash = (Get-FileHash -LiteralPath $index -Algorithm SHA256).Hash.ToLower()
  $manifest = @()
  if (Test-Path -LiteralPath $manifestPath) {
    try {
      $parsed = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
      # ConvertFrom-Json 会把 JSON 数组当作单个对象输出，必须显式展开
      if ($parsed -is [System.Array]) { $manifest = $parsed } else { $manifest = @($parsed) }
    } catch { $manifest = @() }
  }
  $known = @($manifest | Where-Object { $_.sha256 -eq $originalHash -and $_.target -eq $Target })
  if ($known.Count -eq 0) {
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $backupName = "index.html.$stamp.bak"
    Copy-Item -LiteralPath $index -Destination (Join-Path $backupDir $backupName) -Force
    $manifest += [pscustomobject]@{
      target    = $Target
      file      = $backupName
      sha256    = $originalHash
      createdAt = (Get-Date).ToString('o')
      appVersion = (Get-Item -LiteralPath (Join-Path $Target 'OpenChamber.exe')).VersionInfo.FileVersion
    }
    # PowerShell 5.1 的 ConvertTo-Json 会把单元素数组写成对象，这里手动拼数组
    $items = @($manifest | ForEach-Object { $_ | ConvertTo-Json -Depth 4 -Compress })
    $json = '[' + ($items -join ',') + ']'
    [System.IO.File]::WriteAllText($manifestPath, $json, (New-Object System.Text.UTF8Encoding($false)))
    Write-Ok "backup: backups\$backupName (sha256 $($originalHash.Substring(0,12)))"
  } else {
    Write-Ok "backup already exists for this exact index.html"
  }
}

# ---- 3. 复制挂件资源 ----
Write-Step "Copying widget resources to resources\web-dist\oc-whale"
$dest = Join-Path $webDist 'oc-whale'
if ($DryRun) {
  Write-Ok "[dry run] would mirror $whaleSrc -> $dest"
} else {
  if (Test-Path -LiteralPath $dest) { Remove-Item -LiteralPath $dest -Recurse -Force }
  New-Item -ItemType Directory -Path $dest | Out-Null
  Copy-Item -Path (Join-Path $whaleSrc '*') -Destination $dest -Recurse -Force
  $fileCount = (Get-ChildItem -LiteralPath $dest -Recurse -File).Count
  Write-Ok "$fileCount files copied"
}

# ---- 3.5 统计面板：所有时间范围每 60s 自动刷新 ----
Write-Step "Patching usage stats auto-refresh (60s)"
$assetsDir = Join-Path $webDist 'assets'
if (Test-Path -LiteralPath $assetsDir) {
  $usageFiles = @(Get-ChildItem -LiteralPath $assetsDir -Filter 'UsageStatsView-*.js' -File -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -notlike '*.bak*' })
  $patchedCount = 0
  foreach ($f in $usageFiles) {
    $txt = [System.IO.File]::ReadAllText($f.FullName)
    $pat = '\(\s*[A-Za-z_$][\w$]*\s*===\s*"1d"\s*,\s*([A-Za-z_$][\w$]*)\s*\)'
    if ($txt -match '\(!0,[A-Za-z_$][\w$]*\)') { Write-Ok "already patched: $($f.Name)"; continue }
    if ($txt -notmatch $pat) { Write-Warn2 "usage refresh pattern not found in $($f.Name)"; continue }
    $bak = $f.FullName + '.bak-ocw-usage-refresh'
    if (-not (Test-Path -LiteralPath $bak)) { Copy-Item -LiteralPath $f.FullName -Destination $bak -Force }
    if ($DryRun) { Write-Ok "[dry run] would patch $($f.Name)"; continue }
    $newTxt = [regex]::Replace($txt, $pat, '(!0,$1)')
    [System.IO.File]::WriteAllText($f.FullName, $newTxt, (New-Object System.Text.UTF8Encoding($false)))
    $patchedCount += 1
  }
  if ($patchedCount -gt 0) { Write-Ok "patched $patchedCount usage stats bundle(s) to refresh every 60s" }
} else {
  Write-Warn2 "assets directory not found - skipped usage refresh patch"
}

# ---- 4. 注入一行 ----
if (-not $alreadyInjected) {
  Write-Step "Injecting script tag into index.html"
  $nl = if ($original.Contains("`r`n")) { "`r`n" } else { "`n" }
  $idx = $original.LastIndexOf('</body>', [System.StringComparison]::OrdinalIgnoreCase)
  $indent = ''
  # 保持和 </body> 所在行的缩进一致（如果有）
  $lineStart = $original.LastIndexOf("`n", $idx) + 1
  if ($lineStart -gt 0 -and $lineStart -lt $idx) {
    $prefix = $original.Substring($lineStart, $idx - $lineStart)
    if ($prefix -match '^[ \t]*$') { $indent = $prefix }
  }
  $line = $indent + $Snippet.TrimStart() + $nl
  $patched = $original.Substring(0, $lineStart) + $line + $original.Substring($lineStart)
  if (([regex]::Matches($patched, [regex]::Escape($Marker))).Count -ne 1) { Fail "injection sanity check failed (marker count != 1)" }
  if ($patched.Length - $original.Length -gt 300) { Fail "injection grew the file unexpectedly - aborting" }
  if ($DryRun) {
    Write-Ok "[dry run] would write $($patched.Length) bytes to $index"
  } else {
    $enc = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($index, $patched, $enc)
    Write-Ok "index.html patched (+$($patched.Length - $original.Length) bytes)"
  }
} else {
  Write-Ok "script tag already present"
}

# ---- 4.5 强制刷新脚本缓存键 ----
if (-not $DryRun) {
  $current = [System.IO.File]::ReadAllText($index)
  $updated = [regex]::Replace($current, 'src="/oc-whale/whale\.js[^"]*"', 'src="/oc-whale/whale.js' + $vq + '"')
  if ($updated -ne $current) {
    [System.IO.File]::WriteAllText($index, $updated, (New-Object System.Text.UTF8Encoding($false)))
    Write-Ok "refreshed script cache key: $vq"
  }
}

# ---- 5. sidecar ----
if (-not $SkipSidecar) {
  Write-Step "Registering sidecar logon task '$TaskName'"
  $nodeExe = $null
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($cmd) { $nodeExe = $cmd.Source }
  if (-not $nodeExe) {
    $guess = Join-Path $env:ProgramFiles 'nodejs\node.exe'
    if (Test-Path -LiteralPath $guess) { $nodeExe = $guess }
  }
  if (-not $nodeExe) { Fail "node.exe not found. Install Node.js 22+ (node:sqlite is required) or re-run with -SkipSidecar." }

  $vbs = Join-Path $repoFull 'scripts\start-sidecar.vbs'
  $vbsBody = @"
' Generated by apply.ps1 - starts the whale sidecar without a console window.
Option Explicit
Dim sh, fso, repo, nodeExe, cmd
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
repo = "$repoFull"
nodeExe = "$nodeExe"
If Not fso.FileExists(nodeExe) Then nodeExe = "node.exe"
sh.CurrentDirectory = repo
cmd = """" & nodeExe & """ """ & repo & "\sidecar\server.mjs"""
sh.Run cmd, 0, False
"@
  if ($DryRun) {
    Write-Ok "[dry run] would write $vbs"
  } else {
    $enc = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($vbs, $vbsBody, $enc)
    $action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument ('"' + $vbs + '"')
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Description 'DeepSeek balance whale sidecar for OpenChamber' -Force | Out-Null
    Start-ScheduledTask -TaskName $TaskName
    Write-Ok "task registered and started"
  }
}

# ---- 6. 结果 ----
Write-Step "Done"
Write-Ok "Launch (or refresh) OpenChamber - the whale appears in the bottom-right corner."
Write-Ok "Sidecar health: http://127.0.0.1:47831/health"
Write-Ok "Rollback: powershell -ExecutionPolicy Bypass -File scripts\restore.ps1"
