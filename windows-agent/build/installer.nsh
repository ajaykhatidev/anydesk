!macro customInstall
  ${If} ${FileExists} "$INSTDIR\resources\vdd\install-vdd.ps1"
    ${If} ${FileExists} "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
      nsExec::ExecToLog '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "$INSTDIR\resources\vdd\install-vdd.ps1"'
    ${Else}
      nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "$INSTDIR\resources\vdd\install-vdd.ps1"'
    ${EndIf}
  ${EndIf}
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    SetShellVarContext all
    ${If} ${FileExists} "$APPDATA\AnyDeskAgent\vdd-uninstall\uninstall-vdd.ps1"
      ${If} ${FileExists} "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
        nsExec::ExecToLog '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "$APPDATA\AnyDeskAgent\vdd-uninstall\uninstall-vdd.ps1"'
      ${Else}
        nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "$APPDATA\AnyDeskAgent\vdd-uninstall\uninstall-vdd.ps1"'
      ${EndIf}
      RMDir /r "$APPDATA\AnyDeskAgent\vdd-uninstall"
    ${EndIf}
  ${EndIf}
!macroend
