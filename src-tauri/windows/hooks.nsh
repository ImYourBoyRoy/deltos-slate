; Deltos Slate stores all application-owned state under its Tauri
; identifier. Purge both Windows application-data roots after NSIS removes
; the installed files. This keeps uninstall behavior deterministic instead of
; depending on the optional default NSIS data checkbox.
;
; Also register Default Programs Capabilities so Windows Settings can list the
; app and deep-link with ms-settings:defaultapps?registeredAppUser/Machine=…
; FileAssociations ProgIds match NSIS APP_ASSOCIATE ("Markdown document").
; Silent default changes are blocked by Windows; Settings confirmation is required.

; The app was called "Markdown Desktop" up to 1.2.0. Replace that version, but
; keep its settings and recovered drafts: its uninstaller deletes its data
; folder, so the folder is copied first and nothing is removed unless that
; worked. If the new app already has data of its own, both are left as they are:
; the old folder may hold newer drafts. A running old version is left alone, because removing it would close
; it with unsaved edits. This runs before our own files and file types are
; written, so the old uninstaller cannot take them away.
!macro NSIS_HOOK_PREINSTALL
  ReadRegStr $1 SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\Markdown Desktop" "UninstallString"
  ${If} $1 != ""
    StrCpy $2 $1 1
    ${If} $2 == '"'
      StrCpy $1 $1 -1 1
    ${EndIf}
    nsis_tauri_utils::FindProcess "markdown-desktop.exe"
    Pop $2
    ${If} $2 != 0
    ${AndIf} ${FileExists} "$1"
      StrCpy $3 "ok"
      ReadEnvStr $0 "APPDATA"
      ${If} $0 != ""
      ${AndIf} ${FileExists} "$0\com.markdownnative.desktop\*.*"
        ${If} ${FileExists} "$0\com.deltos.slate\*.*"
          StrCpy $3 "both"
        ${Else}
          ClearErrors
          CreateDirectory "$0\com.deltos.slate"
          CopyFiles /SILENT "$0\com.markdownnative.desktop\*.*" "$0\com.deltos.slate"
          ${If} ${Errors}
            RMDir /r "$0\com.deltos.slate"
            StrCpy $3 "failed"
          ${EndIf}
        ${EndIf}
      ${EndIf}
      ${If} $3 == "ok"
        ${GetParent} "$1" $2
        ExecWait '"$1" /S _?=$2'
        Delete "$1"
        RMDir "$2"
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "Software\RegisteredApplications" "${PRODUCTNAME}" "Software\${PRODUCTNAME}\Capabilities"
  WriteRegStr SHCTX "Software\${PRODUCTNAME}\Capabilities" "ApplicationName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "Software\${PRODUCTNAME}\Capabilities" "ApplicationDescription" "Read and write Markdown documents that keep their images."
  WriteRegStr SHCTX "Software\${PRODUCTNAME}\Capabilities" "ApplicationIcon" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr SHCTX "Software\${PRODUCTNAME}\Capabilities\FileAssociations" ".slate" "Slate document"
  WriteRegStr SHCTX "Software\${PRODUCTNAME}\Capabilities\FileAssociations" ".textpack" "TextPack document"
  WriteRegStr SHCTX "Software\${PRODUCTNAME}\Capabilities\FileAssociations" ".md" "Markdown document"
  WriteRegStr SHCTX "Software\${PRODUCTNAME}\Capabilities\FileAssociations" ".markdown" "Markdown document"
  WriteRegStr SHCTX "Software\${PRODUCTNAME}\Capabilities\FileAssociations" ".mdown" "Markdown document"
  WriteRegStr SHCTX "Software\${PRODUCTNAME}\Capabilities\FileAssociations" ".mkdown" "Markdown document"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegValue SHCTX "Software\RegisteredApplications" "${PRODUCTNAME}"
  DeleteRegKey SHCTX "Software\${PRODUCTNAME}\Capabilities"
  DeleteRegKey /ifempty SHCTX "Software\${PRODUCTNAME}"

  ; Read the launching user's environment explicitly. This remains correct for
  ; current-user installs even when Windows has changed the shell context while
  ; the uninstaller is removing its own files.
  ReadEnvStr $0 "APPDATA"
  ${If} $0 != ""
    RMDir /r "$0\com.deltos.slate"
  ${EndIf}
  ReadEnvStr $0 "LOCALAPPDATA"
  ${If} $0 != ""
    RMDir /r "$0\com.deltos.slate"
  ${EndIf}
!macroend
