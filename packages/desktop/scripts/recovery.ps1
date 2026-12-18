param([switch]$Repair)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
Set-Location $env:TEMP
$report = Join-Path ([Environment]::GetFolderPath('Desktop')) 'LMP-diagnostics.txt'
if ($Repair) {
  $summary = @("Checked $(Get-Date -Format o)", "Windows $([Environment]::OSVersion.Version)")
  foreach ($directory in Get-ChildItem -LiteralPath $env:APPDATA -Directory -ErrorAction SilentlyContinue) {
    $diagnostics = Join-Path $directory.FullName 'LMP-diagnostics.json'
    if (Test-Path -LiteralPath $diagnostics) { $summary += Get-Content -LiteralPath $diagnostics -Raw }
  }
  $summary | Set-Content -LiteralPath $report -Encoding UTF8
  & (Join-Path $root 'transaction.ps1') repair $root
  exit $LASTEXITCODE
}
& (Join-Path $root 'LMP.exe')
