; Opening the installer is the only click: it installs, adds the shortcuts and opens the app.
; Tauri's own /P (passive) and /S (silent) still work as Tauri documents them.

Var OneClick
!define MUI_CUSTOMFUNCTION_GUIINIT StartOneClick

; Tauri's template inserts this macro outside any function, once the variables below exist.
!macro NSIS_HOOK_PREFINISHPAGE
  Function StartOneClick
    ${If} $PassiveMode <> 1
      ; Passive mode closes a running app without asking, which would cut off chats mid-turn.
      !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
      StrCpy $OneClick 1
      StrCpy $PassiveMode 1
      ; Replace the same version in place. Uninstalling it first shows nothing for many seconds.
      ${If} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
        StrCpy $UpdateMode 1
      ${EndIf}
    ${EndIf}
  FunctionEnd
!macroend

!macro NSIS_HOOK_PREINSTALL
  ${If} $OneClick = 1
    StrCpy $UpdateMode 0 ; so the shortcuts are made as usual
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    ; Chats go on without the app, but not once it is removed.
    nsExec::Exec 'taskkill /F /IM clankergui-keeper.exe'
    Pop $0
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ${If} $OneClick = 1
    Call RunMainBinary
  ${EndIf}
!macroend
