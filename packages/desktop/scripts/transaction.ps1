param([string]$Mode,[string]$Root,[string]$Stage)
$ErrorActionPreference = 'Stop'
function Test-LmpFiles($dir) {
  $items = (Get-Content -LiteralPath "$dir\lmp-files.json" -Raw -Encoding UTF8 | ConvertFrom-Json).PSObject.Properties
  foreach ($required in 'LMP.exe','snapshot_blob.bin','resources.pak','resources\app.asar','v8_context_snapshot.bin') {
    if (!$items[$required]) { throw "Manifest missing $required" }
  }
  foreach ($entry in $items) {
    $file = Join-Path $dir $entry.Name
    if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $entry.Value) { throw "Damaged $file" }
  }
}
if ($Mode -eq 'check') { Test-LmpFiles $Root; exit 0 }
if ($Mode -eq 'repair' -or $Mode -eq 'rollback') {
  if ($Mode -eq 'repair') {
    try { Test-LmpFiles $Root; Write-Output 'Installation files are intact'; exit 0 }
    catch { Write-Warning $_ }
  }
  $parent = Split-Path $Root
  $leaf = Split-Path $Root -Leaf
  $backups = Get-ChildItem -LiteralPath $parent -Directory |
    Where-Object { $_.Name -like "$leaf.previous-*" } |
    Sort-Object LastWriteTimeUtc -Descending
  foreach ($candidate in $backups) {
    try { Test-LmpFiles $candidate.FullName } catch { continue }
    if (Test-Path -LiteralPath $Root) {
      $failed = "$Root.failed-$([guid]::NewGuid())"
      [IO.Directory]::Move($Root, $failed)
    }
    try { [IO.Directory]::Move($candidate.FullName, $Root) }
    catch {
      if (Test-Path -LiteralPath $failed) { [IO.Directory]::Move($failed, $Root) }
      throw
    }
    Write-Output 'Previous verified version restored'
    exit 0
  }
  throw 'No verified backup was found. Reinstall LMP.'
}
if ($Mode -eq 'prepare') {
  foreach ($path in $Root,$env:TEMP,$env:LOCALAPPDATA) {
    if ([IO.DriveInfo]::new([IO.Path]::GetPathRoot($path)).AvailableFreeSpace -lt 3GB) { throw "Free 3 GB on $path" }
  }
  if (Test-Path -LiteralPath $Stage) { throw "Staging path in use $Stage" }
  if ((Test-Path -LiteralPath $Root) -and (Get-ChildItem -Force -LiteralPath $Root) -and !(Test-Path -LiteralPath "$Root\LMP.exe")) { throw 'Select an empty directory or an existing LMP install' }
  [IO.Directory]::CreateDirectory($Stage) | Out-Null
  exit 0
}
if ($Mode -ne 'commit') { throw 'Unknown action' }
Test-LmpFiles $Stage
$parent = Split-Path $Root
$leaf = Split-Path $Root -Leaf
Get-ChildItem -LiteralPath $parent -Directory |
  Where-Object {
    $_.Name -like "$leaf.previous-*" -and
    $_.LastWriteTimeUtc -lt [datetime]::UtcNow.AddDays(-14)
  } | ForEach-Object {
    try { Test-LmpFiles $_.FullName; Remove-Item -LiteralPath $_.FullName -Recurse -Force }
    catch { }
  }
$backup = "$Root.previous-$([guid]::NewGuid())"
$existing = Test-Path -LiteralPath $Root
if ($existing) { [IO.Directory]::Move($Root,$backup) }
try { [IO.Directory]::Move($Stage,$Root) }
catch {
  if ($existing) { [IO.Directory]::Move($backup,$Root) }
  throw
}
