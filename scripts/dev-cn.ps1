param(
    [switch]$CloudLogin
)

$ErrorActionPreference = "Stop"

if ($CloudLogin) {
    $env:LMP_DEV_ACCOUNT = "1"
}

# Auto-refresh Machine + User PATH so recently installed CLIs (e.g. agy.exe) are always found
$machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
$portableNode = "D:\forfun\tools\node-v22.20.0-win-x64"
if (Test-Path $portableNode) {
    $env:PATH = "$portableNode;$userPath;$machinePath"
} else {
    $env:PATH = "$userPath;$machinePath"
}

# Inherit Windows system proxy if enabled (needed for overseas official CLIs & relay)
try {
    $ie = Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings" -ErrorAction SilentlyContinue
    if ($ie.ProxyEnable -eq 1 -and $ie.ProxyServer) {
        $proxy = if ($ie.ProxyServer -match "^https?://") { $ie.ProxyServer } else { "http://$($ie.ProxyServer)" }
        if (-not $env:HTTP_PROXY) { $env:HTTP_PROXY = $proxy }
        if (-not $env:HTTPS_PROXY) { $env:HTTPS_PROXY = $proxy }
        if (-not $env:NO_PROXY) { $env:NO_PROXY = "127.0.0.1,localhost,::1" }
    }
} catch {}

if (-not $env:PASEO_SKIP_REACT_DEVTOOLS) {
    $env:PASEO_SKIP_REACT_DEVTOOLS = "1"
}

$desktopDir = Resolve-Path (Join-Path $PSScriptRoot "..\packages\desktop")
Set-Location $desktopDir
powershell -ExecutionPolicy Bypass -File (Join-Path $desktopDir "scripts\dev.ps1")
