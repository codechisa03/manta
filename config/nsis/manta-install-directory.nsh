; Assisted installer pages: folder choice on a manual install, unattended on an update.
; electron-builder's own page (allowToChangeInstallationDirectory) accepts any folder whose path
; contains "manta", and updates/uninstalls RMDir /r the install folder. So a folder that holds
; anything other than an Manta install gets an "Manta" subfolder instead.

!ifndef BUILD_UNINSTALLER
  ; MAX_PATH less the longest packaged file (179 characters in v1.4.321).
  !define MANTA_MAX_INSTALL_DIR_LENGTH 79
  Var /GLOBAL mantaTargetDir
  Var /GLOBAL mantaTargetDirProblem
  Var /GLOBAL mantaIsMantaDir
  Var /GLOBAL mantaTrustedDir
  Var /GLOBAL mantaPreviousInstallDir
!endif

; Per-user only, as before: updates run unelevated. The one-click installer ignored /allusers, and
; the wizard would otherwise act on it before it looks at $isForceCurrentInstall.
!macro customInstallMode
  !define /redef isForAllUsers `"0" == "1"`
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro MANTA_INIT_INSTALL_DIRECTORY
  ; A leftover per-machine registration must not turn a silent update into a UAC prompt.
  ${ifNot} ${UAC_IsInnerInstance}
    StrCpy $hasPerMachineInstallation "0"
    !insertmacro setInstallModePerUser
  ${endIf}
  ReadRegStr $mantaPreviousInstallDir HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  StrCpy $mantaTrustedDir $mantaPreviousInstallDir
  Push $R0
  !insertmacro GetDParameter $R0
  ${if} $R0 == ""
    ; The registered or default folder: reinstalling over a damaged install must stay in place.
    StrCpy $mantaTrustedDir $INSTDIR
  ${elseIfNot} ${isUpdated}
    StrCpy $mantaTargetDir $INSTDIR
    Call mantaResolveTargetDir
    StrCpy $INSTDIR $mantaTargetDir
    ${if} ${Silent}
      Call mantaProbeTargetDir
      ${if} $mantaTargetDirProblem != ""
        SetErrorLevel 2
        Quit
      ${endIf}
    ${endIf}
  ${endIf}
  Pop $R0
  ClearErrors
!macroend

!macro MANTA_INSTALL_DIRECTORY_FUNCTIONS
  ; $mantaIsMantaDir = "1" if $mantaTargetDir is missing, empty, or holds only an Manta install.
  ; Sync the names with windows-update-install-directory.ts.
  Function mantaInspectTargetDir
    Push $0
    Push $1
    Push $2
    StrCpy $mantaIsMantaDir "1"
    ${if} ${FileExists} $mantaTargetDir
      FindFirst $0 $1 "$mantaTargetDir\*.*"
      ; Every readable folder lists ".", so nothing at all means its contents are unknown.
      ${if} $1 == ""
        StrCpy $mantaIsMantaDir "0"
      ${endIf}
      ${Do}
        ${if} $1 == ""
          ${ExitDo}
        ${endIf}
        ${if} $1 != "."
        ${andIf} $1 != ".."
          StrCpy $2 $1 "" -4
          ${if} ${FileExists} "$mantaTargetDir\$1\*.*"
            ${if} $1 != "locales"
            ${andIf} $1 != "resources"
              StrCpy $mantaIsMantaDir "0"
            ${endIf}
          ${elseIf} $2 != ".dll"
          ${andIf} $2 != ".pak"
          ${andIf} $1 != "${APP_EXECUTABLE_FILENAME}"
          ${andIf} $1 != "${UNINSTALL_FILENAME}"
          ${andIf} $1 != "icudtl.dat"
          ${andIf} $1 != "LICENSE.electron.txt"
          ${andIf} $1 != "LICENSES.chromium.html"
          ${andIf} $1 != "snapshot_blob.bin"
          ${andIf} $1 != "v8_context_snapshot.bin"
          ${andIf} $1 != "vk_swiftshader_icd.json"
            StrCpy $mantaIsMantaDir "0"
          ${endIf}
          ; Without its uninstaller this is not an install, only similar files.
          ${ifNot} ${FileExists} "$mantaTargetDir\${UNINSTALL_FILENAME}"
            StrCpy $mantaIsMantaDir "0"
          ${endIf}
        ${endIf}
        FindNext $0 $1
      ${Loop}
      FindClose $0
    ${endIf}
    ClearErrors
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  ; Rewrites $mantaTargetDir to a folder that is safe to delete recursively later.
  Function mantaResolveTargetDir
    Push $0
    Push $1
    ${Do}
      StrCpy $0 $mantaTargetDir 1 -1
      ${if} $0 != "\"
        ${ExitDo}
      ${endIf}
      StrCpy $mantaTargetDir $mantaTargetDir -1
    ${Loop}
    StrLen $0 $mantaTargetDir
    ${if} $0 <= 2
      StrCpy $mantaTargetDir "$mantaTargetDir\${PRODUCT_FILENAME}"
    ${endIf}
    ${Do}
      ${if} $mantaTargetDir == $mantaTrustedDir
        ${ExitDo}
      ${endIf}
      Call mantaInspectTargetDir
      ${if} $mantaIsMantaDir == "1"
        ${ExitDo}
      ${endIf}
      StrCpy $mantaTargetDir "$mantaTargetDir\${PRODUCT_FILENAME}"
    ${Loop}
    ClearErrors
    Pop $1
    Pop $0
  FunctionEnd

  ; Sets $mantaTargetDirProblem, "" if usable: the old install is removed before the new files are
  ; extracted, so finding a problem later would leave no Manta at all.
  Function mantaProbeTargetDir
    Push $0
    Push $1
    StrCpy $mantaTargetDirProblem ""
    StrLen $0 $mantaTargetDir
    ${if} $0 > ${MANTA_MAX_INSTALL_DIR_LENGTH}
      StrCpy $mantaTargetDirProblem "This folder's path is too long for ${PRODUCT_NAME}."
    ${endIf}
    ; A ";" would split the PATH entry of the manta command.
    StrCpy $0 0
    ${Do}
      StrCpy $1 $mantaTargetDir 1 $0
      ${if} $1 == ";"
        StrCpy $mantaTargetDirProblem "${PRODUCT_NAME} cannot use a folder with a semicolon in its path."
      ${endIf}
      IntOp $0 $0 + 1
    ${LoopUntil} $1 == ""
    ${if} $mantaTargetDirProblem == ""
      StrCpy $1 "0"
      ${if} ${FileExists} $mantaTargetDir
        StrCpy $1 "1"
      ${endIf}
      ClearErrors
      CreateDirectory $mantaTargetDir
      GetTempFileName $0 $mantaTargetDir
      ${if} ${Errors}
      ${orIf} $0 == ""
        StrCpy $mantaTargetDirProblem "${PRODUCT_NAME} cannot write to this folder."
      ${else}
        Delete $0
      ${endIf}
      ${if} $1 == "0"
        RMDir $mantaTargetDir
      ${else}
        ; Updates delete and recreate the install folder, so its parent must allow new folders too.
        ClearErrors
        CreateDirectory "$mantaTargetDir.manta-probe"
        ${if} ${Errors}
          StrCpy $mantaTargetDirProblem "${PRODUCT_NAME} cannot write to this folder."
        ${endIf}
        RMDir "$mantaTargetDir.manta-probe"
      ${endIf}
    ${endIf}
    ClearErrors
    Pop $1
    Pop $0
  FunctionEnd
!macroend

!macro customPageAfterChangeDir
  !insertmacro MANTA_INSTALL_DIRECTORY_FUNCTIONS

  Function mantaDirectoryLeave
    StrCpy $mantaTargetDir $INSTDIR
    Call mantaResolveTargetDir
    Call mantaProbeTargetDir
    ${if} $mantaTargetDirProblem != ""
      MessageBox MB_OK|MB_ICONEXCLAMATION "$mantaTargetDirProblem Choose another one.$\r$\n$\r$\n$mantaTargetDir"
      Abort
    ${endIf}
    ; On a move the old uninstaller closes a running Manta without asking, so ask here.
    ${if} $mantaPreviousInstallDir != ""
    ${andIf} $mantaPreviousInstallDir != $mantaTargetDir
      StrCpy $0 "$mantaPreviousInstallDir\${APP_EXECUTABLE_FILENAME}"
      ; Same busy-file probe as manta-process-check.nsh: 32 is ERROR_SHARING_VIOLATION.
      System::Call "kernel32::CreateFileW(w r0, i 0x10002, i 0, p 0, i 3, i 0x80, p 0) p .r1 ?e"
      Pop $2
      ${if} $1 <> -1
        System::Call "kernel32::CloseHandle(p r1)"
      ${elseIf} $2 == 32
        ${if} ${Cmd} `MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" IDCANCEL`
          Abort
        ${endIf}
      ${endIf}
    ${endIf}
  FunctionEnd

  ; The skipped install-mode page precedes this one, so Back would lead nowhere.
  Function mantaDirectoryShow
    GetDlgItem $0 $HWNDPARENT 3
    ShowWindow $0 ${SW_HIDE}
  FunctionEnd

  ; $INSTDIR set in a directory page's leave function is overwritten, so apply it here.
  Function mantaInstFilesPre
    ${ifNot} ${isUpdated}
      StrCpy $INSTDIR $mantaTargetDir
    ${endIf}
  FunctionEnd

  ; One-click did this too: Windows names the running install when asked to shut down.
  Function mantaInstFilesShow
    System::Call 'user32::ShutdownBlockReasonCreate(p $HWNDPARENT, w "$(installing)")'
  FunctionEnd

  !insertmacro skipPageIfUpdated
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW mantaDirectoryShow
  !define MUI_PAGE_CUSTOMFUNCTION_LEAVE mantaDirectoryLeave
  !insertmacro MUI_PAGE_DIRECTORY
  !define MUI_PAGE_CUSTOMFUNCTION_PRE mantaInstFilesPre
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW mantaInstFilesShow
!macroend

!macro customFinishPage
  Function mantaStartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endIf}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  ; An update relaunches Manta by itself instead of waiting for a click on Finish.
  Function mantaFinishPre
    ${if} ${isUpdated}
      HideWindow
      Call mantaStartApp
      !insertmacro quitSuccess
    ${endIf}
  FunctionEnd

  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION mantaStartApp
  !define MUI_PAGE_CUSTOMFUNCTION_PRE mantaFinishPre
  !insertmacro MUI_PAGE_FINISH
!macroend

; After a move, point the `manta` command's PATH entry at the new folder.
!macro MANTA_FOLLOW_MOVED_INSTALL
  ${if} $mantaPreviousInstallDir != ""
  ${andIf} $mantaPreviousInstallDir != $INSTDIR
    !insertmacro MANTA_REPLACE_USER_PATH_ENTRY "$mantaPreviousInstallDir\resources\bin" "$INSTDIR\resources\bin"
  ${endIf}
!macroend
