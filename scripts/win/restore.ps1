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
New-Item -ItemType Directory -Force -Path $work | Out-Null
try {
  Invoke-Python $spec @($util, "unpack", "--archive", $archive, "--dest", $work)
  Invoke-Python $spec @($util, "inspect", "--root", "$RepoRoot", "--dir", $work)

  Write-Host "[restore] stopping app"
  Invoke-Stop
  Invoke-Python $spec @($util, "load-db", "--root", "$RepoRoot", "--dir", $work, "--install-files")

  if ($env:ZHANGE_RESTORE_NO_START -eq "1") {
    Write-Host "[restore] ZHANGE_RESTORE_NO_START=1 set; skipping automatic start"
  } else {
    Write-Host "[restore] starting app"
    Ensure-ZhangeDeps
    Invoke-Start
    Write-Host "[restore] done"
  }
} finally {
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
