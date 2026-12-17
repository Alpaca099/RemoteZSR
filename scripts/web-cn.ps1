param(
  [switch]$Rebuild,
  [int]$Port = 8088,
  [switch]$NoOpen
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$PortableNode = "D:\forfun\tools\node-v22.20.0-win-x64"
if (Test-Path $PortableNode) {
  $env:PATH = "$PortableNode;$env:PATH"
}

Set-Location $RepoRoot
$DistIndex = Join-Path $RepoRoot "packages\app\dist\index.html"
if ($Rebuild -or -not (Test-Path $DistIndex)) {
  Write-Host "[lmp-web] Building Let Me Play Web Edition (packages/app/dist)..."
  npm.cmd run build:web --workspace=@getpaseo/app
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

$env:LMP_WEB_PORT = "$Port"
if (-not $NoOpen) {
  Start-Process "http://127.0.0.1:$Port"
}
node (Join-Path $RepoRoot "scripts\web-cn.mjs")
