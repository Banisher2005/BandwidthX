; BandwidthX NSIS hooks.
; Per-machine installer registering the LocalSystem BandwidthX Enforcement Service.
; Desktop UI runs asInvoker by default and upgrades control operations via UAC on demand.

!macro NSIS_HOOK_PREINSTALL
  ; Gracefully stop and remove any existing BandwidthX service registration (including upgrades
  ; from older versions) and ensure the service executable lock is released before extraction.
  ExecWait '"$SYSDIR\sc.exe" stop BandwidthX' $0
  Sleep 2500
  ExecWait '"$SYSDIR\sc.exe" delete BandwidthX' $0
  Sleep 1500
  ExecWait '"$SYSDIR\taskkill.exe" /F /IM bandwidthx-service.exe' $0
  Sleep 500
!macroend

!macro NSIS_HOOK_POSTINSTALL
  IfFileExists "$INSTDIR\resources\bandwidthx-service.exe" 0 bw_service_binary_missing
  DetailPrint "Registering BandwidthX Windows enforcement service..."
  ExecWait '"$INSTDIR\resources\bandwidthx-service.exe" --install' $0
  IntCmp $0 0 bw_service_install_ok bw_service_install_failed bw_service_install_failed

bw_service_install_failed:
  MessageBox MB_ICONSTOP|MB_OK "BandwidthX could not register its Windows service (exit code $0). The application cannot enforce network policies until the service is installed." /SD IDOK
  Abort

bw_service_install_ok:
  DetailPrint "Starting BandwidthX Windows enforcement service..."
  ExecWait '"$INSTDIR\resources\bandwidthx-service.exe" --start' $0
  IntCmp $0 0 bw_service_start_ok bw_service_start_failed bw_service_start_failed

bw_service_start_failed:
  DetailPrint "Service could not be started immediately (exit code $0). The service will start automatically on reboot or when BandwidthX is launched."
  Goto bw_service_install_done

bw_service_start_ok:
  Goto bw_service_install_done

bw_service_binary_missing:
  MessageBox MB_ICONSTOP|MB_OK "The BandwidthX service binary is missing from the installer. Installation cannot continue." /SD IDOK
  Abort

bw_service_install_done:
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Stop and remove the privileged service before NSIS deletes its executable.
  ExecWait '"$SYSDIR\sc.exe" stop BandwidthX' $0
  Sleep 1200
  ExecWait '"$SYSDIR\sc.exe" delete BandwidthX' $0
  Sleep 1200
!macroend
