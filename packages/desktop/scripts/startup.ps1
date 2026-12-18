param([string[]]$Arguments)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$executable = Join-Path $root 'LMP.exe'
function Start-LmpProcess {
  param([switch]$PassThru)
  $startParameters = @{ FilePath = $executable }
  if ($Arguments -and $Arguments.Count -gt 0) {
    $startParameters.ArgumentList = $Arguments
  }
  if ($PassThru) { $startParameters.PassThru = $true }
  Start-Process @startParameters
}
if (Get-Process -Name 'LMP' -ErrorAction SilentlyContinue) {
  Start-LmpProcess
  exit
}
$diagnostics = Get-ChildItem -LiteralPath $env:APPDATA -Directory -ErrorAction SilentlyContinue |
  ForEach-Object { Join-Path $_.FullName 'LMP-diagnostics.json' } |
  Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
$startedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$process = Start-LmpProcess -PassThru
if ($process.WaitForExit(75000)) {
  $ready = $false
  try {
    $events = Get-Content -LiteralPath $diagnostics -Raw | ConvertFrom-Json
    $ready = [bool]($events | Where-Object { $_.reason -eq 'ready' -and $_.at -ge $startedAt })
  } catch { }
  if (-not $ready) {
    & (Join-Path $root 'transaction.ps1') rollback $root
    if ($LASTEXITCODE -eq 0) { Start-LmpProcess }
  }
}
