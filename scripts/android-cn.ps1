param(
  [ValidateSet("env", "emulator", "build-emu", "build-arm64", "install-emu", "dev")]
  [string]$Mode = "env",
  [string]$AvdName = "LMP_Pixel_API35"
)

$ErrorActionPreference = "Stop"

$ToolsRoot = "D:\forfun\tools"
$NodeDir = Join-Path $ToolsRoot "node-v22.20.0-win-x64"
$JdkDir = Join-Path $ToolsRoot "jdk-17"
$SdkDir = Join-Path $ToolsRoot "android-sdk"
$GradleHome = Join-Path $ToolsRoot "gradle-home"
$AvdHome = Join-Path $ToolsRoot "android-avd"
$RepoRoot = Split-Path -Parent $PSScriptRoot

$env:JAVA_HOME = $JdkDir
$env:ANDROID_HOME = $SdkDir
$env:ANDROID_SDK_ROOT = $SdkDir
$env:ANDROID_USER_HOME = $AvdHome
$env:ANDROID_AVD_HOME = Join-Path $AvdHome "avd"
$env:GRADLE_USER_HOME = $GradleHome
$env:LMP_CN_ANDROID = "1"

$pathParts = @(
  $NodeDir,
  (Join-Path $JdkDir "bin"),
  (Join-Path $SdkDir "platform-tools"),
  (Join-Path $SdkDir "cmdline-tools\latest\bin"),
  (Join-Path $SdkDir "emulator")
) | Where-Object { Test-Path $_ }
$env:PATH = ($pathParts -join ";") + ";" + $env:PATH

function Ensure-AdbReverse {
  $adb = Join-Path $SdkDir "platform-tools\adb.exe"
  if (-not (Test-Path $adb)) { return }
  $devices = & $adb devices | Select-String "\tdevice$"
  if ($devices) {
    & $adb reverse tcp:6788 tcp:6788 | Out-Null
    & $adb reverse tcp:8081 tcp:8081 | Out-Null
    & $adb reverse tcp:18766 tcp:18766 | Out-Null
    Write-Host "[LMP Android] Mapped adb reverse: 6788 (Daemon), 8081 (Metro), 18766 (Mobile Bridge)" -ForegroundColor Green
  }
}

switch ($Mode) {
  "env" {
    Write-Host "JAVA_HOME       = $env:JAVA_HOME"
    Write-Host "ANDROID_HOME    = $env:ANDROID_HOME"
    Write-Host "GRADLE_USER_HOME= $env:GRADLE_USER_HOME"
    Write-Host "ANDROID_AVD_HOME= $env:ANDROID_AVD_HOME"
    & java -version
    & adb version
  }
  "emulator" {
    $emu = Join-Path $SdkDir "emulator\emulator.exe"
    Write-Host "[LMP Android] Launching Android Emulator '$AvdName'..." -ForegroundColor Cyan
    Start-Process -FilePath $emu -ArgumentList @("-avd", $AvdName, "-gpu", "auto", "-no-boot-anim")
    Write-Host "[LMP Android] Waiting for emulator boot..." -ForegroundColor Yellow
    & adb wait-for-device
    Ensure-AdbReverse
  }
  "build-emu" {
    Set-Location $RepoRoot
    & node scripts/build-apk.mjs x86_64
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  }
  "build-arm64" {
    Set-Location $RepoRoot
    & node scripts/build-apk.mjs arm64
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  }
  "install-emu" {
    $apk = Join-Path $RepoRoot "artifacts\lmp-android-x86_64.apk"
    if (-not (Test-Path $apk)) {
      throw "APK not found at $apk. Run .\scripts\android-cn.ps1 -Mode build-emu first."
    }
    Ensure-AdbReverse
    & adb install -r $apk
    & adb shell monkey -p com.letmeplay.app -c android.intent.category.LAUNCHER 1
  }
  "dev" {
    Ensure-AdbReverse
    Set-Location (Join-Path $RepoRoot "packages\app")
    $env:APP_VARIANT = "development"
    & npx.cmd expo run:android --variant debug
  }
}
