# Our part of the setup window. electron-builder adds this file to its own installer script.
# Pages: welcome, folder, desktop shortcut, progress, open CRMatcher.
# Updates run without a window (see src/updates.js), so they never show these pages.

# Only for the current Windows user: skips the "for everyone" page, so no administrator question
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

# Uninstalling also removes the start with Windows (see src/main.js). An update keeps it.
!macro customUnInstall
  ${IfNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCT_NAME}"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${PRODUCT_NAME}"
  ${EndIf}
!macroend

!ifndef BUILD_UNINSTALLER

!include nsDialogs.nsh
!include LogicLib.nsh

!define MUI_FINISHPAGE_RUN_TEXT "Open ${PRODUCT_NAME}"

Var shortcutBox
Var wantShortcut # "0" when someone unticked the box

!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "Install ${PRODUCT_NAME}"
  !define MUI_WELCOMEPAGE_TEXT "${PRODUCT_NAME} shows who is reviewing each open pull request of your GitHub project.$\r$\n$\r$\nNext, you choose where to install it and whether you want a shortcut on your desktop. After that, it updates itself.$\r$\n$\r$\nClick Next to continue."
  !insertmacro MUI_PAGE_WELCOME
!macroend

!macro customPageAfterChangeDir
  Page custom optionsPage optionsPageLeave

  # Updating and uninstalling delete everything in the app's folder. So it never goes straight
  # into a folder that holds other files: then it gets its own folder inside that one.
  Function useOwnFolder
    ${Do}
      ${If} ${FileExists} "$INSTDIR\${UNINSTALL_FILENAME}"
        ${Break} # The app is already installed here
      ${EndIf}
      ${GetFileName} "$INSTDIR" $0
      ${If} $0 == "${APP_FILENAME}"
        ${DirState} "$INSTDIR" $1
        ${If} $1 != 1 # Not there yet, or empty
          ${Break}
        ${EndIf}
      ${EndIf}
      ${If} $INSTDIR == ""
        ${Break}
      ${EndIf}
      StrCpy $2 $INSTDIR 1 -1
      ${If} $2 == "\"
        StrCpy $INSTDIR "$INSTDIR${APP_FILENAME}"
      ${Else}
        StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
      ${EndIf}
    ${Loop}
  FunctionEnd

  Function optionsPage
    ${If} ${isUpdated}
      Abort
    ${EndIf}
    Call useOwnFolder
    ${If} $wantShortcut == ""
      StrCpy $wantShortcut "1"
      # Installing again: start with what is there now
      ${If} ${FileExists} "$INSTDIR\${UNINSTALL_FILENAME}"
      ${AndIfNot} ${FileExists} "$DESKTOP\${SHORTCUT_NAME}.lnk"
        StrCpy $wantShortcut "0"
      ${EndIf}
    ${EndIf}

    !insertmacro MUI_HEADER_TEXT "Ready to install" "Check the folder and choose whether you want a shortcut."
    nsDialogs::Create 1018
    Pop $0
    ${NSD_CreateLabel} 0 0 100% 12u "${PRODUCT_NAME} will be installed in this folder:"
    Pop $0
    ${NSD_CreateText} 0 14u 100% 13u "$INSTDIR"
    Pop $0
    SendMessage $0 ${EM_SETREADONLY} 1 0
    ${NSD_CreateCheckbox} 0 42u 100% 12u "Add a shortcut to the &desktop"
    Pop $shortcutBox
    ${If} $wantShortcut == "1"
      ${NSD_Check} $shortcutBox
    ${EndIf}
    GetDlgItem $0 $HWNDPARENT 1
    SendMessage $0 ${WM_SETTEXT} 0 "STR:$(^InstallBtn)"
    nsDialogs::Show
  FunctionEnd

  Function optionsPageLeave
    ${NSD_GetState} $shortcutBox $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $wantShortcut "1"
    ${Else}
      StrCpy $wantShortcut "0"
    ${EndIf}

    # Can we write there? (Asking for the error flag also clears it, so remember the answer.)
    ${DirState} "$INSTDIR" $1
    StrCpy $3 "no"
    ClearErrors
    CreateDirectory "$INSTDIR"
    ${IfNot} ${Errors}
      GetTempFileName $2 "$INSTDIR"
      ${IfNot} ${Errors}
        StrCpy $3 "yes"
      ${EndIf}
    ${EndIf}
    ${If} $3 == "no"
      MessageBox MB_OK|MB_ICONEXCLAMATION "${PRODUCT_NAME} can't be installed in this folder, because you don't have permission to write there:$\r$\n$\r$\n$INSTDIR$\r$\n$\r$\nClick Back and choose another folder."
      Abort
    ${EndIf}
    Delete $2
    ${If} $1 == -1
      RMDir "$INSTDIR" # Only removes it while it is empty
    ${EndIf}
  FunctionEnd
!macroend

!macro customInstall
  # An update keeps the desktop as it is
  ${IfNot} ${isUpdated}
  ${AndIf} $wantShortcut == "0"
    WinShell::UninstShortcut "$newDesktopLink"
    Delete "$newDesktopLink"
  ${EndIf}
!macroend

!endif
