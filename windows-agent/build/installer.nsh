!macro customInstall
  IfFileExists "$INSTDIR\resources\vdd\install-vdd.ps1" 0 +2
    nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "$INSTDIR\resources\vdd\install-vdd.ps1"'
!macroend

!macro customUnInstall
  IfFileExists "$INSTDIR\resources\vdd\uninstall-vdd.ps1" 0 +2
    nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "$INSTDIR\resources\vdd\uninstall-vdd.ps1"'
!macroend
