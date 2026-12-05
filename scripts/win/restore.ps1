#Requires -Version 5.1
# Restore from a backup.ps1 tar.gz: check version -> stop app -> optional DB import -> replace config/ and data/ -> start.
# Requires:
#   $env:ZHANGE_RESTORE_CONFIRM = "YES"
#   $env:ZHANGE_RESTORE_ARCHIVE = "C:\path\zhange-YYYYMMDD-HHMMSS.tar.gz"

$ErrorActionPreference = "Stop"
. "$PSScriptRoot\_lib.ps1"

$archive = $env:ZHANGE_RESTORE_ARCHIVE
if (-not $archive -or -not (Test-Path $archive)) {
  throw "Set ZHANGE_RESTORE_ARCHIVE to a backup tar.gz"
}
if ($env:ZHANGE_RESTORE_CONFIRM -ne "YES") {
  throw "This overwrites the current DB, config/, and data/. Confirm with ZHANGE_RESTORE_CONFIRM=YES"
}
$archive = (Resolve-Path $archive).Path

$util = Join-Path $RepoRoot "scripts\common\backup_util.py"
$spec = Get-ProvisionPython
New-Item -ItemType Directory -Force -Path $TmpDir | Out-Null
$work = Join-Path $TmpDir ("zhange-restore-" + [guid]::NewGuid().ToString())
$stageId = [guid]::NewGuid().ToString("N").Substring(0, 12)
$swapped = New-Object System.Collections.ArrayList
$stagedNew = New-Object System.Collections.ArrayList
$restoreCommitted = $false
New-Item -ItemType Directory -Force -Path $work | Out-Null
try {
  Invoke-Python $spec @($util, "unpack", "--archive", $archive, "--dest", $work)
  Invoke-Python $spec @($util, "inspect", "--root", "$RepoRoot", "--dir", $work)

  $hostDbConfig = Join-Path $RepoRoot "config\database.json"
  $hadHostDbConfig = Test-Path $hostDbConfig
  $useArchiveDbConfig = $env:ZHANGE_RESTORE_USE_ARCHIVE_DB_CONFIG -eq "1"

  Write-Host "[restore] stopping app"
  Invoke-Stop

  & $spec.File @($spec.Prefix + @($util, "load-db", "--root", "$RepoRoot", "--dir", $work))
  if ($LASTEXITCODE -ne 0) {
    throw "[restore] DB import failed: config/ and data/ are untouched and the app stays stopped; fix it and re-run restore"
  }

  $configSrc = Join-Path $work "config"
  if ((Test-Path $configSrc) -and -not $useArchiveDbConfig) {
    $archiveDbConfig = Join-Path $configSrc "database.json"
    if ($hadHostDbConfig) {
      Write-Host "[restore] preserving host config/database.json (set ZHANGE_RESTORE_USE_ARCHIVE_DB_CONFIG=1 to overwrite)"
      Copy-Item $hostDbConfig $archiveDbConfig -Force
    } elseif ($env:DATABASE_URL -and (Test-Path $archiveDbConfig)) {
      Write-Host "[restore] DATABASE_URL is set; skipping archived config/database.json"
      Remove-Item $archiveDbConfig -Force
    }
  }

  function Swap-Path([string]$Src, [string]$Dest) {
    if (-not (Test-Path $Src)) { return }
    $parent = Split-Path $Dest -Parent
    if ($parent) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
    $staged = "$Dest.restore-new.$stageId"
    $backup = "$Dest.pre-restore.$stageId"
    if (Test-Path $staged) { Remove-Item $staged -Recurse -Force }
    if (Test-Path $backup) { Remove-Item $backup -Recurse -Force }
    [void]$stagedNew.Add($staged)
    Copy-Item $Src $staged -Recurse -Force
    $hadExisting = Test-Path $Dest
    if ($hadExisting) {
      Move-Item $Dest $backup
    }
    [void]$swapped.Add(@{ Dest = $Dest; Backup = $backup; HadExisting = $hadExisting })
    Move-Item $staged $Dest
  }

  if (Test-Path $configSrc) {
    Swap-Path $configSrc (Join-Path $RepoRoot "config")
  }
  if (Test-Path (Join-Path $work ".env")) {
    Swap-Path (Join-Path $work ".env") (Join-Path $RepoRoot ".env")
  }

  $dataRoot = Join-Path $RepoRoot "data"
  New-Item -ItemType Directory -Force -Path $dataRoot | Out-Null
  Swap-Path (Join-Path $work "data\runtime") (Join-Path $dataRoot "runtime")
  Swap-Path (Join-Path $work "data\uploads") (Join-Path $dataRoot "uploads")
  Swap-Path (Join-Path $work "data\models") (Join-Path $dataRoot "models")
  if (-not (Test-Path (Join-Path $work "data\runtime"))) {
    Swap-Path (Join-Path $work "var\data") (Join-Path $dataRoot "runtime")
  }
  if (-not (Test-Path (Join-Path $work "data\uploads"))) {
    Swap-Path (Join-Path $work "var\uploads") (Join-Path $dataRoot "uploads")
  }

  $restoreCommitted = $true
  foreach ($entry in $swapped) {
    if ($entry.HadExisting -and (Test-Path $entry.Backup)) {
      Remove-Item $entry.Backup -Recurse -Force -ErrorAction SilentlyContinue
    }
  }

  if ($env:ZHANGE_RESTORE_NO_START -eq "1") {
    Write-Host "[restore] ZHANGE_RESTORE_NO_START=1 set; skipping automatic start"
  } else {
    Write-Host "[restore] starting app"
    Ensure-ZhangeDeps
    Invoke-Start
    Write-Host "[restore] done"
  }
} catch {
  if (-not $restoreCommitted -and $swapped.Count -gt 0) {
    Write-Warning "[restore] restore failed; rolling back swapped paths"
    for ($i = $swapped.Count - 1; $i -ge 0; $i--) {
      $entry = $swapped[$i]
      if (Test-Path $entry.Dest) { Remove-Item $entry.Dest -Recurse -Force -ErrorAction SilentlyContinue }
      if ($entry.HadExisting -and (Test-Path $entry.Backup)) {
        Move-Item $entry.Backup $entry.Dest -ErrorAction SilentlyContinue
      }
    }
  }
  throw
} finally {
  foreach ($staged in $stagedNew) {
    if (Test-Path $staged) { Remove-Item $staged -Recurse -Force -ErrorAction SilentlyContinue }
  }
  Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
}
