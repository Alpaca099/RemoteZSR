param(
  [Parameter(Mandatory = $true)]
  [string]$Version,
  [string]$Notes = "",
  [ValidateRange(1, 100)]
  [int]$Rollout = 100,
  [switch]$Mandatory,
  [string]$BuildRoot = "D:\LMP\Workspace231\repo-files",
  [string]$SourceRoot = "D:\LMP\RemoteZSR",
  [string]$SshHost = "root@189.105.64.126",
  [string]$SshKey = "$env:USERPROFILE\.ssh\radarcloud.pem",
  [string]$TrustedReleasesPath = "/opt/lmp/data/accounts/trusted-releases.json",
  [string]$RemoteTemp = "/tmp/lmp-release-$Version",
  [switch]$SkipBuild,
  [switch]$SkipUpload,
  [switch]$NoPublish,
  [switch]$SkipFeedCheck,
  [ValidateRange(1, 20)]
  [int]$KeepReleaseVersions = 3
)

$ErrorActionPreference = "Stop"
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Version must look like 0.23.52" }
if (-not $Notes) { $Notes = "LMP $Version" }
if ($Notes.Length -gt 600) { throw "Notes must be 600 characters or fewer" }

function Set-JsonVersion([string]$FilePath, [string]$NewVersion) {
  if (-not (Test-Path $FilePath)) { return }
  $text = Get-Content -Raw -Encoding UTF8 $FilePath
  $updated = [regex]::Replace($text, '"version"\s*:\s*"[^"]+"', ('"version": "' + $NewVersion + '"'), 1)
  if ($updated -ne $text) { [System.IO.File]::WriteAllText($FilePath, $updated, (New-Object System.Text.UTF8Encoding($false))) }
}

function Invoke-Step([string]$Name, [scriptblock]$Action) {
  Write-Host "== $Name ==" -ForegroundColor Cyan
  & $Action
  if ($LASTEXITCODE -ne 0) { throw "Step failed: $Name (exit $LASTEXITCODE)" }
}

Write-Host "== Bump version to $Version ==" -ForegroundColor Cyan
foreach ($root in @($SourceRoot, $BuildRoot)) {
  foreach ($rel in @("packages/app/package.json", "packages/desktop/package.json")) {
    Set-JsonVersion (Join-Path $root $rel) $Version
  }
}

foreach ($root in @($SourceRoot, $BuildRoot)) {
  Set-JsonVersion (Join-Path $root "package.json") $Version
  Push-Location $root
  try { node scripts/sync-workspace-versions.mjs | Out-Host } finally { Pop-Location }
}
Push-Location $BuildRoot
 try {
   npm install --package-lock-only --ignore-scripts --offline --no-audit --no-fund | Out-Host
   Copy-Item (Join-Path $BuildRoot "package-lock.json") (Join-Path $SourceRoot "package-lock.json") -Force
 } finally { Pop-Location }

if (-not $SkipBuild) {
  Invoke-Step "Build server" { Push-Location $BuildRoot; try { npm run build:clean --workspace=@getpaseo/server } finally { Pop-Location } }
  Invoke-Step "Export web" { Push-Location (Join-Path $BuildRoot "packages/app"); try { $env:PASEO_WEB_PLATFORM = "electron"; npx expo export --platform web } finally { Pop-Location } }
  Invoke-Step "Precompress" { Push-Location $BuildRoot; try { node scripts/precompress-assets.mjs packages/app/dist } finally { Pop-Location } }
  Invoke-Step "Build desktop main" { Push-Location (Join-Path $BuildRoot "packages/desktop"); try { npm run build:main } finally { Pop-Location } }
  Invoke-Step "Package Windows installers" { Push-Location (Join-Path $BuildRoot "packages/desktop"); try { npx electron-builder --config electron-builder.yml --win --x64 } finally { Pop-Location } }
}

$releaseDir = Join-Path $BuildRoot "packages\desktop\release"
$x64Name = "LMP-Setup-$Version-x64.exe"
$armName = "LMP-Setup-$Version-arm64.exe"
$x64Path = Join-Path $releaseDir $x64Name
$armPath = Join-Path $releaseDir $armName
foreach ($file in @($x64Path, $armPath)) {
  if (-not (Test-Path $file)) { throw "Missing installer: $file" }
}
$x64Sha = (Get-FileHash -Algorithm SHA256 $x64Path).Hash.ToLowerInvariant()
$armSha = (Get-FileHash -Algorithm SHA256 $armPath).Hash.ToLowerInvariant()
Write-Host "x64   $x64Sha"
Write-Host "arm64 $armSha"

if ($SkipUpload) {
  Write-Host "SkipUpload set; stopping after build and hashes." -ForegroundColor Yellow
  exit 0
}

$sshArgs = @("-i", $SshKey, "-o", "StrictHostKeyChecking=accept-new")
function Invoke-Remote([string]$Command) {
  & ssh @sshArgs $SshHost $Command
  if ($LASTEXITCODE -ne 0) { throw "Remote command failed: $Command" }
}

function Get-RemoteSha([string]$RemotePath) {
  try {
    $line = & ssh @sshArgs $SshHost "sha256sum '$RemotePath' 2>/dev/null" 2>$null
    if ($LASTEXITCODE -ne 0 -or -not $line) { return "" }
    return ($line.Trim() -split '\s+')[0].ToLowerInvariant()
  } catch { return "" }
}
function Send-RemoteFile([string]$LocalPath, [string]$RemoteName, [string]$ExpectedSha) {
  $remotePath = "$RemoteTemp/$RemoteName"
  if ((Get-RemoteSha $remotePath) -eq $ExpectedSha) {
    Write-Host "$RemoteName already uploaded (sha matches)"
    return
  }
  for ($attempt = 1; $attempt -le 4; $attempt++) {
    Write-Host "Uploading $RemoteName (attempt $attempt)"
    Invoke-Remote "rm -f '$remotePath'"
    & scp @sshArgs $LocalPath "${SshHost}:$remotePath"
    if ($LASTEXITCODE -eq 0 -and (Get-RemoteSha $remotePath) -eq $ExpectedSha) {
      Write-Host "$RemoteName uploaded and verified"
      return
    }
    Write-Host "Upload of $RemoteName failed or checksum mismatched, retrying..." -ForegroundColor Yellow
    Start-Sleep -Seconds 5
  }
  throw "Failed to upload $RemoteName after retries"
}

Write-Host "== Uploading installers to ${SshHost}:${RemoteTemp} ==" -ForegroundColor Cyan
Invoke-Remote "mkdir -p '$RemoteTemp'"
Send-RemoteFile $x64Path $x64Name $x64Sha
Send-RemoteFile $armPath $armName $armSha

Write-Host "== Pinning trusted releases ==" -ForegroundColor Cyan
$pinScript = @'
import json, sys
path = sys.argv[1]
with open(path) as fh:
    pins = json.load(fh)
for entry in sys.argv[2:]:
    name, _, sha = entry.partition("=")
    pins[name] = sha
with open(path, "w") as fh:
    json.dump(pins, fh, indent=2)
    fh.write("\n")
'@
$pinLocal = Join-Path $env:TEMP "lmp-pin-trusted-$Version.py"
[System.IO.File]::WriteAllText($pinLocal, $pinScript, (New-Object System.Text.UTF8Encoding($false)))
& scp @sshArgs $pinLocal "${SshHost}:${RemoteTemp}/pin-trusted.py"
if ($LASTEXITCODE -ne 0) { throw "scp failed for pin-trusted.py" }
Invoke-Remote "python3 '${RemoteTemp}/pin-trusted.py' '$TrustedReleasesPath' '$x64Name=$x64Sha' '$armName=$armSha'"

$opsBase = "http://127.0.0.1:13114"

function Upload-Release([string]$Platform, [string]$FileName, [string]$Sha) {
  $cmd = (@(
    "curl -fsS --unix-socket /run/lmp-ops/admin.sock -X POST $opsBase/upload",
    "-H 'Host: 127.0.0.1:13114'",
    "-H 'Origin: $opsBase'",
    "-H 'x-lmp-ops: 1'",
    "-H 'Content-Type: application/octet-stream'",
    "-H 'x-platform: $Platform'",
    "-H 'x-version: $Version'",
    "-H 'x-sha256: $Sha'",
    "--data-binary '@${RemoteTemp}/${FileName}'"
  ) -join " ")
  $json = Invoke-Remote $cmd
  $parsed = $json | ConvertFrom-Json
  if (-not $parsed.id) { throw "Upload for $Platform did not return an id: $json" }
  Write-Host "Uploaded $Platform release id=$($parsed.id)"
  return [string]$parsed.id
}

$ids = @()
if (-not ($NoPublish -and $SkipFeedCheck)) {
  Write-Host "== Uploading releases ==" -ForegroundColor Cyan
  $ids += [pscustomobject]@{ Platform = "windows"; Id = (Upload-Release "windows" $x64Name $x64Sha) }
  $ids += [pscustomobject]@{ Platform = "windows-arm64"; Id = (Upload-Release "windows-arm64" $armName $armSha) }
}

if (-not $NoPublish) {
  Write-Host "== Publishing releases (rollout $Rollout, mandatory=$([bool]$Mandatory)) ==" -ForegroundColor Cyan
  foreach ($entry in $ids) {
    $payload = @{
      action = "publishRelease"
      id = $entry.Id
      notes = $Notes
      email = ""
      rollout = $Rollout
      mandatory = [bool]$Mandatory
    } | ConvertTo-Json -Compress
    $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($payload))
    $cmd = "echo '$b64' | base64 -d | curl -fsS --unix-socket /run/lmp-ops/admin.sock -X POST $opsBase/ops -H 'Host: 127.0.0.1:13114' -H 'Origin: $opsBase' -H 'x-lmp-ops: 1' -H 'Content-Type: application/json' --data-binary @-"
    $result = Invoke-Remote $cmd
    $parsed = $result | ConvertFrom-Json
    if (-not $parsed.ok) { throw "Publish failed for $($entry.Platform): $result" }
    Write-Host "Published $($entry.Platform) ($($entry.Id))"
  }
}

if (-not $SkipFeedCheck) {
  Write-Host "== Verifying update feed ==" -ForegroundColor Cyan
  foreach ($feed in @("windows", "windows-arm64")) {
    $uri = "https://api.letmeplay.cn:8446/updates/$feed/latest.yml"
    $body = (Invoke-WebRequest -Uri $uri -UseBasicParsing -TimeoutSec 20).Content
    $publishedVersion = $null
    try {
      $publishedVersion = ($body | ConvertFrom-Json).version
    } catch {
      $match = [regex]::Match($body, '(?m)^version:\s*(\S+)\s*$')
      if ($match.Success) { $publishedVersion = $match.Groups[1].Value.Trim('"', "'") }
    }
    if ($publishedVersion -ne $Version) {
      throw "Feed $uri does not report version $Version\n$body"
    }
    Write-Host "Feed $feed -> $Version"
  }
}

# Keep only the most recent installers so repeated local builds do not fill the drive.
if (-not $SkipBuild) {
  Write-Host "== Pruning old installers (keeping $KeepReleaseVersions versions) ==" -ForegroundColor Cyan
  $versions = Get-ChildItem $releaseDir -File -Filter 'LMP-Setup-*.exe' |
    Where-Object { $_.Name -match 'LMP-Setup-(\d+\.\d+\.\d+)' } |
    ForEach-Object { $Matches[1] } |
    Sort-Object -Unique
  $stale = @($versions | Select-Object -SkipLast $KeepReleaseVersions)
  foreach ($old in $stale) {
    Get-ChildItem $releaseDir -File -Filter "*$old*" | Remove-Item -Force -ErrorAction SilentlyContinue
    Write-Host "Pruned old installers for $old"
  }
}

Write-Host "Release $Version complete." -ForegroundColor Green
