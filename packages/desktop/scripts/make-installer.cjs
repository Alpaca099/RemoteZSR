const fs = require("node:fs");
const path = require("node:path");

const scriptDir = __dirname;
const backup =
  "\"$SYSDIR\\WindowsPowerShell\\v1.0\\powershell.exe\" -NoProfile -NonInteractive -Command \"$$ErrorActionPreference=''SilentlyContinue''; $$root=[Environment]::GetEnvironmentVariable(''LMP_ROOT''); $$dest=$$root + ''.previous-'' + [guid]::NewGuid(); try { Copy-Item -LiteralPath $$root -Destination $$dest -Recurse -Force -ErrorAction Stop } catch { if (Test-Path -LiteralPath $$dest) { Remove-Item -LiteralPath $$dest -Recurse -Force -ErrorAction SilentlyContinue } }\"";
const include = `
!macro customInit
  System::Call 'kernel32::SetEnvironmentVariableW(w "LMP_ROOT", w "$INSTDIR")'
  nsExec::ExecToStack '"$SYSDIR\\taskkill.exe" /F /IM LMP.exe /T'
  Pop $0
  Pop $1
  \${If} \${FileExists} "$INSTDIR\\LMP.exe"
    nsExec::ExecToStack '${backup}'
    Pop $0
    Pop $1
  \${EndIf}
!macroend

!macro customInstall
  SetOutPath "$INSTDIR"
  File /oname=transaction.ps1 "${path.join(scriptDir, "transaction.ps1")}"
  File /oname=startup.ps1 "${path.join(scriptDir, "startup.ps1")}"
  File /oname=recovery.ps1 "${path.join(scriptDir, "recovery.ps1")}"
  CreateShortCut "$newStartMenuLink" "$SYSDIR\\WindowsPowerShell\\v1.0\\powershell.exe" '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "$INSTDIR\\startup.ps1"' "$INSTDIR\\LMP.exe"
  CreateShortCut "$newDesktopLink" "$SYSDIR\\WindowsPowerShell\\v1.0\\powershell.exe" '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "$INSTDIR\\startup.ps1"' "$INSTDIR\\LMP.exe"
  CreateShortCut "$SMPROGRAMS\\Let Me Play\\LMP Repair.lnk" "$SYSDIR\\WindowsPowerShell\\v1.0\\powershell.exe" '-NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\\recovery.ps1" -Repair' "$INSTDIR\\LMP.exe"
!macroend
`;

fs.writeFileSync(path.join(scriptDir, "lmp-installer.nsh"), include);
