; The product name wraps to three lines in NSIS's fixed finish-page title area.
!define MUI_FINISHPAGE_TITLE_3LINES

; Launch the installed executable directly from the finish page. The default
; electron-builder handler uses ShellExecuteAsUser on a shortcut, which failed
; on the target Windows 11 system.
!macro customInstall
  StrCpy $launchLink "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  ; Electron's sandbox needs read access to the installation tree on Windows.
  ; Per-user folders under LocalAppData can lack the ALL APPLICATION PACKAGES
  ; ACE, which makes Chromium terminate before the game window is created.
  nsExec::ExecToLog `"$SYSDIR\icacls.exe" "$INSTDIR" /grant "*S-1-15-2-1:(OI)(CI)(RX)" /T /Q`
  Pop $0
  ${if} $0 != 0
    MessageBox MB_OK|MB_ICONSTOP "No se pudieron configurar los permisos de lectura necesarios para iniciar Wukong. Codigo: $0"
    Abort
  ${endIf}
!macroend

; Keep the finish-page checkbox, but use NSIS Exec directly instead of routing
; through Windows' .lnk/ShellExecute handler.
; Detect only an actual Wukong.exe process. The electron-builder PowerShell
; default treats every process whose executable path starts with $INSTDIR as
; the game, which can produce a false "cannot be closed" dialog.
!macro WUKONG_FIND_GAME_PROCESS _RETURN
  !ifdef INSTALL_MODE_PER_ALL_USERS
    nsExec::Exec `"$CmdPath" /C tasklist /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"${APP_EXECUTABLE_FILENAME}\""`
  !else
    nsExec::Exec `"$CmdPath" /C tasklist /FI "USERNAME eq %USERNAME%" /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"${APP_EXECUTABLE_FILENAME}\""`
  !endif
  Pop ${_RETURN}
!macroend

; If the exact game process is running, close its process tree before updating.
!macro customCheckAppRunning
  !insertmacro WUKONG_FIND_GAME_PROCESS $R0
  ${if} $R0 == 0
    nsExec::ExecToLog `"$SYSDIR\taskkill.exe" /F /T /IM "${APP_EXECUTABLE_FILENAME}"`
    Pop $0
    Sleep 1000
    !insertmacro WUKONG_FIND_GAME_PROCESS $R0
    ${if} $R0 == 0
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(appCannotBeClosed)"
      Quit
    ${endIf}
  ${endIf}
!macroend

!macro customFinishPage
  !ifndef HIDE_RUN_AFTER_FINISH
    Function StartApp
      Exec '"$launchLink" $1'
    FunctionEnd
    !define MUI_FINISHPAGE_RUN
    !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !endif
  !insertmacro MUI_PAGE_FINISH
!macroend
