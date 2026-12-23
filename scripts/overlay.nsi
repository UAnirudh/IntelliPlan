Unicode true
RequestExecutionLevel user
SetCompressor zlib
AllowSkipFiles off
!include "MUI2.nsh"
!include "x64.nsh"
!define PRODUCT "IntelliPlan Overlay Beta"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\IntelliPlanOverlayBeta"
Name "${PRODUCT}"
OutFile "PlaniBeta.exe"
InstallDir "$LOCALAPPDATA\Programs\IntelliPlan Overlay Beta"

!define MUI_ICON "payload\resources\favicon.ico"
!define MUI_UNICON "payload\resources\favicon.ico"
!define MUI_WELCOMEPAGE_TITLE "Set up IntelliPlan"
!define MUI_WELCOMEPAGE_TEXT "Install the private study bar for this Windows account.$\r$\n$\r$\nQuit any running copy from the system tray before updating. After setup, sign in with your beta account."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\IntelliPlan.exe"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "IntelliPlan requires 64-bit Windows." /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

Section "Install"
  SetOutPath "$INSTDIR"
  SetOverwrite on
  File "payload\IntelliPlan.exe"
  File /r /x IntelliPlan.exe "payload\*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\IntelliPlan Overlay Beta.lnk" "$INSTDIR\IntelliPlan.exe" "" "$INSTDIR\resources\favicon.ico"
  WriteRegStr HKCU "${KEY}" "DisplayName" "${PRODUCT}"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\resources\favicon.ico"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
SectionEnd

Section "Uninstall"
  Delete "$SMPROGRAMS\IntelliPlan Overlay Beta.lnk"
  DeleteRegKey HKCU "${KEY}"
  !include "cleanup.nsh"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
