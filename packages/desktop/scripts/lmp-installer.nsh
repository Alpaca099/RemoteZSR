
!macro customInit
  System::Call 'kernel32::SetEnvironmentVariableW(w "LMP_ROOT", w "$INSTDIR")'
  ${If} ${FileExists} "$INSTDIR\LMP.exe"
    nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$$root=[Environment]::GetEnvironmentVariable('LMP_ROOT'); Copy-Item -LiteralPath $$root -Destination ($$root + '.previous-' + [guid]::NewGuid()) -Recurse -Force"'
    Pop $0
    Pop $1
    StrCmp $0 0 lmp_backup_ok
    MessageBox MB_OK|MB_ICONSTOP "Could not preserve the current LMP installation. Existing files were left in place."
    Abort
    lmp_backup_ok:
  ${EndIf}
!macroend

!macro customInstall
  SetOutPath "$INSTDIR"
  File /oname=transaction.ps1 "D:\LMP\Workspace231\repo-files\packages\desktop\scripts\transaction.ps1"
  File /oname=startup.ps1 "D:\LMP\Workspace231\repo-files\packages\desktop\scripts\startup.ps1"
  File /oname=recovery.ps1 "D:\LMP\Workspace231\repo-files\packages\desktop\scripts\recovery.ps1"
  CreateShortCut "$newStartMenuLink" "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "$INSTDIR\startup.ps1"' "$INSTDIR\LMP.exe"
  CreateShortCut "$newDesktopLink" "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "$INSTDIR\startup.ps1"' "$INSTDIR\LMP.exe"
  CreateShortCut "$SMPROGRAMS\Let Me Play\LMP Repair.lnk" "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" '-NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\recovery.ps1" -Repair' "$INSTDIR\LMP.exe"
!macroend
