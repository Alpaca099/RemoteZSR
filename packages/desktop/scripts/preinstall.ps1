param([string]$Root, [string]$TemporaryDirectory)
$ErrorActionPreference = 'Stop'
foreach ($path in $Root, $TemporaryDirectory) {
  $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($path))
  if ($drive.AvailableFreeSpace -lt 3GB) { exit 23 }
}
if (Test-Path -LiteralPath (Join-Path $Root 'LMP.exe')) {
  $backup = "$Root.previous-$([guid]::NewGuid())"
  Copy-Item -LiteralPath $Root -Destination $backup -Recurse -Force
}
