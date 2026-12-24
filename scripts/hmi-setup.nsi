Unicode True
ManifestLongPathAware true
ManifestDPIAware true
RequestExecutionLevel user
CRCCheck force
SetCompressor /SOLID lzma
SetCompressorDictSize 16
!include "MUI2.nsh"
!include "x64.nsh"
!include "WinVer.nsh"
!include "FileFunc.nsh"

!define LABEL "HMI Studio ${VERSION}"
!define INSTALLLOCAL "$LOCALAPPDATA"
!define INSTALLPARENT "${INSTALLLOCAL}\Programs"
!define INSTALLROOT "${INSTALLPARENT}\HMI Studio"
!define TARGET "${INSTALLROOT}\Current"
!define UPDATEKEY "Software\HMIStudio\UpdateLauncher"
!define UNKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\HMIStudio.Current"
!define OLDKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\HMIStudio.Test.$Previous"
!define MENUGROUP "HMI Studio"
!define INDEXEXT "Software\Classes\.hmistudio"
!define INDEXTYPE "Software\Classes\HMIStudio.ProjectIndex"
Name "${LABEL}"
OutFile "${OUTPUT}"
InstallDir "${TARGET}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "HMI Studio"
VIAddVersionKey "FileDescription" "HMI Studio 安装程序"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "HMI Studio"

!define MUI_ICON "${STAGE}\HMIStudio.ico"
!define MUI_UNICON "${STAGE}\HMIStudio.ico"
!define MUI_WELCOMEPAGE_TITLE "安装 ${LABEL}"
!define MUI_WELCOMEPAGE_TEXT "在当前用户下安装工作台、项目管理模块和示例项目。$\r$\n$\r$\n安装包内含 Node.js 和 Python 的官方安装程序。电脑上已有合适版本时直接使用，缺少时自动装到各自的默认目录。安装 Node.js 时 Windows 会请求管理员确认。$\r$\n$\r$\n更新时复用当前安装位置，保留其他历史版本和工程文件。$\r$\n安装根目录$\r$\n${INSTALLROOT}"
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipUpdateWelcome
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE CheckRuntime
!insertmacro MUI_PAGE_WELCOME
!define MUI_PAGE_CUSTOMFUNCTION_SHOW ShowUpdateProgress
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TEXT "请从桌面打开 ${LABEL}。首次启动会验证应用库，并自动加入示例项目「智能包装线」，可直接打开和修改。$\r$\n$\r$\n开始菜单中另有「试用产线仿真」和使用说明。"
!define MUI_PAGE_CUSTOMFUNCTION_SHOW ShowUpdateFinish
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Var ExtractOnly
Var IsUpdate
Var UpdateStage
Var Previous
Var InventoryHash
Var InstallMutex
Var Preserved
Var UpdateFailure

; Older clients use /S /HMIUPDATE plus SW_HIDE. Only extraction should stay invisible.
Function SkipUpdateWelcome
  ${If} $IsUpdate == "1"
    Abort
  ${EndIf}
FunctionEnd

Function ShowUpdateProgress
  ${If} $IsUpdate == "1"
    SendMessage $HWNDPARENT ${WM_SETTEXT} 0 "STR:正在更新 ${LABEL}"
    !insertmacro MUI_HEADER_TEXT "正在更新 ${LABEL}" "请等待安装完成，再从开始菜单打开 HMI Studio。"
    ShowWindow $HWNDPARENT ${SW_SHOWNORMAL}
    ShowWindow $HWNDPARENT ${SW_SHOW}
    BringToFront
  ${EndIf}
FunctionEnd

Function CloseUpdateFinish
  GetFunctionAddress $0 CloseUpdateFinish
  nsDialogs::KillTimer $0
  GetDlgItem $0 $HWNDPARENT 1
  SendMessage $0 ${BM_CLICK} 0 0
FunctionEnd

Function ShowUpdateFinish
  ${If} $Preserved == "1"
    ${NSD_SetText} $mui.FinishPage.Text "已保留无法安全迁移的旧版文件。请从开始菜单的 HMI Studio 打开新版，并核对版本号。"
  ${EndIf}
  ${If} $IsUpdate == "1"
    SendMessage $HWNDPARENT ${WM_SETTEXT} 0 "STR:${LABEL} 更新完成"
    ${NSD_SetText} $mui.FinishPage.Title "已更新到 HMI Studio ${VERSION}"
    ${If} $Preserved == "1"
      ${NSD_SetText} $mui.FinishPage.Text "已保留无法安全迁移的旧版文件。请从开始菜单的 HMI Studio 打开新版。$\r$\n$\r$\n此窗口将在 8 秒后关闭。"
    ${Else}
      ${NSD_SetText} $mui.FinishPage.Text "请从开始菜单的 HMI Studio 打开新版。$\r$\n$\r$\n此窗口将在 8 秒后关闭。"
    ${EndIf}
    GetFunctionAddress $0 CloseUpdateFinish
    nsDialogs::CreateTimer $0 8000
  ${EndIf}
FunctionEnd

!macro ShowStep TEXT
  SetDetailsPrint both
  DetailPrint "${TEXT}"
  SetDetailsPrint listonly
!macroend

; Release the staging folder so it can be moved. Nothing is written to the new working directory, and the
; details list must not show it as an output folder.
!macro LeaveStage
  SetDetailsPrint none
  SetOutPath "$TEMP"
  SetDetailsPrint listonly
!macroend

!macro InstallFailure CODE TEXT
  StrCpy $UpdateFailure "${CODE}"
  MessageBox MB_OK|MB_ICONEXCLAMATION|MB_SETFOREGROUND "${LABEL} · 错误 ${CODE}$\r$\n$\r$\n${TEXT}" /SD IDOK
  SetErrorLevel ${CODE}
  Abort "${TEXT}"
!macroend
Function .onInit
  SetShellVarContext current
  SetRegView 64
  ${IfNot} ${IsNativeAMD64}
  ${OrIfNot} ${AtLeastWin10}
    MessageBox MB_ICONSTOP "请在 Windows 10 或 11 x64 上运行此版本。" /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
  StrCpy $INSTDIR "${TARGET}"
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/HMIUPDATE" $1
  ${IfNot} ${Errors}
  ${AndIf} $1 == ""
    StrCpy $IsUpdate "1"
    SetSilent normal
  ${ElseIf} ${Silent}
    ClearErrors
    ${GetOptions} $0 "/EXTRACTONLY" $1
    ${If} ${Errors}
    ${OrIf} $1 != ""
      SetErrorLevel 3
      Abort
    ${EndIf}
    StrCpy $INSTDIR "$EXEDIR\HMIStudio-${VERSION}"
    StrCpy $ExtractOnly "1"
  ${EndIf}
  ${If} $ExtractOnly == "1"
    Call CheckDestination
  ${Else}
    System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\HMIStudio.Setup.Current") p.r0 ?e'
    Pop $1
    StrCpy $InstallMutex $0
    ${If} $0 == 0
    ${OrIf} $1 == 183
      MessageBox MB_ICONEXCLAMATION "已有安装程序正在运行，请稍后再试。" /SD IDOK
      SetErrorLevel 10
      Abort
    ${EndIf}
  ${EndIf}
FunctionEnd

Function CheckDestination
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR") i.r0'
  ${If} $0 != -1
    MessageBox MB_ICONEXCLAMATION "同版本目录已存在。请先卸载旧版或另选空目录解包，现有文件不会被覆盖。$\r$\n$INSTDIR" /SD IDOK
    SetErrorLevel 4
    Abort
  ${EndIf}
FunctionEnd

!macro CheckPlainUpdateDirectory PATH
  System::Call 'kernel32::GetFileAttributesW(w "${PATH}") i.r0'
  IntOp $1 $0 & 0x410
  ${If} $1 != 16
    SetErrors
    Return
  ${EndIf}
!macroend

Function CheckUpdateParents
  ClearErrors
  !insertmacro CheckPlainUpdateDirectory "${INSTALLLOCAL}"
  !insertmacro CheckPlainUpdateDirectory "${INSTALLPARENT}"
  !insertmacro CheckPlainUpdateDirectory "${INSTALLROOT}"
FunctionEnd

Function BeginUpdate
  !insertmacro ShowStep "正在准备安装目录…"
  ClearErrors
  CreateDirectory "${INSTALLROOT}"
  ${If} ${Errors}
    !insertmacro InstallFailure 10 "无法创建安装根目录，请检查写入权限和磁盘空间。"
  ${EndIf}
  Call CheckUpdateParents
  ${If} ${Errors}
    !insertmacro InstallFailure 18 "安装根目录不是普通文件夹。请检查目录链接。"
  ${EndIf}
  System::Call 'ole32::CoCreateGuid(g .r0) i.r1'
  ${If} $1 != 0
  ${OrIf} $0 == ""
    !insertmacro InstallFailure 10 "无法为本次更新分配临时目录编号。"
  ${EndIf}
  StrCpy $0 $0 18 1
  StrCpy $INSTDIR "${INSTALLROOT}\.hmi-update-$0"
  System::Call 'kernel32::CreateDirectoryW(w "$INSTDIR", p 0) i.r0'
  ${If} $0 == 0
    !insertmacro InstallFailure 10 "无法创建本次更新的临时目录，请检查目录权限。"
  ${EndIf}
  StrCpy $UpdateStage "$INSTDIR"
FunctionEnd

Function CheckRollbackPath
  ClearErrors
  System::Call 'kernel32::GetFileAttributesW(w r9) i.r0 ?e'
  Pop $1
  ${If} $0 == -1
    ${If} $1 != 2
    ${AndIf} $1 != 3
      SetErrors
    ${EndIf}
  ${Else}
    IntOp $0 $0 & 0x400
    ${If} $0 != 0
      SetErrors
    ${EndIf}
  ${EndIf}
FunctionEnd

Function CleanupUpdateFiles
  Call CheckUpdateParents
  IfErrors 0 +2
    Return
  !include "${ROLLBACK}"
FunctionEnd

Function CleanupUpdate
  ${If} $UpdateStage != ""
    !insertmacro LeaveStage
    Call CleanupUpdateFiles
    StrCpy $UpdateStage ""
  ${EndIf}
FunctionEnd

Function .onInstFailed
  ${If} $UpdateStage != ""
    Call CleanupUpdate
    SetErrorLevel 10
  ${EndIf}
  ${If} $UpdateFailure != ""
    SetErrorLevel $UpdateFailure
  ${EndIf}
FunctionEnd

; Exit codes 20 to 23 tell which official installer this computer needs. The answer is left in $0.
Function FindRuntimes
  nsExec::ExecToStack /TIMEOUT=90000 '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NonInteractive -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\resolve-hmi-runtime.ps1" -Components'
  Pop $0
  Pop $1
FunctionEnd

; Run before any program file is written, so a refusal leaves the computer and an older version as they were.
Function InstallRuntimes
  !insertmacro ShowStep "正在检查电脑上的 Node.js 和 Python…"
  InitPluginsDir
  SetDetailsPrint none
  SetOutPath "$PLUGINSDIR"
  File "${STAGE}\scripts\resolve-hmi-runtime.ps1"
  SetDetailsPrint listonly
  Call FindRuntimes
  ${If} $0 == 20
    DetailPrint "已有可用的 Node.js 和 Python，直接使用。"
    Return
  ${EndIf}
  StrCpy $4 $0
  ${If} $4 != 21
  ${AndIf} $4 != 22
  ${AndIf} $4 != 23
    !insertmacro InstallFailure 6 "未能检查 Node.js 和 Python，请确认 Windows PowerShell 可以正常运行。"
  ${EndIf}
  ${If} $4 != 22
    !insertmacro ShowStep "正在安装 Node.js ${NODEVERSION}，请在 Windows 弹出的窗口中确认…"
    SetDetailsPrint none
    File "${PREREQUISITES}\${NODESETUP}"
    SetDetailsPrint listonly
    ClearErrors
    ExecWait '"$WINDIR\Sysnative\msiexec.exe" /i "$PLUGINSDIR\${NODESETUP}" /passive /norestart' $5
    ${If} ${Errors}
      StrCpy $5 "-1"
    ${EndIf}
    ${If} $5 != 0
    ${AndIf} $5 != 3010
      !insertmacro InstallFailure 6 "Node.js 没有装上（返回值 $5）。它需要管理员确认，请重新运行安装程序并在弹窗中选择「是」，或请管理员先安装 Node.js 22 以上的 x64 版本。"
    ${EndIf}
  ${EndIf}
  ${If} $4 != 21
    !insertmacro ShowStep "正在安装 Python ${PYTHONVERSION}…"
    SetDetailsPrint none
    File "${PREREQUISITES}\${PYTHONSETUP}"
    SetDetailsPrint listonly
    ClearErrors
    ; Per user, default folder, PATH untouched. The shared py launcher would need an administrator.
    ExecWait '"$PLUGINSDIR\${PYTHONSETUP}" /passive InstallAllUsers=0 Include_launcher=0 InstallLauncherAllUsers=0 Include_test=0' $5
    ${If} ${Errors}
      StrCpy $5 "-1"
    ${EndIf}
    ${If} $5 != 0
    ${AndIf} $5 != 3010
      !insertmacro InstallFailure 6 "Python 没有装上（返回值 $5）。请重新运行安装程序，或先自行安装标准版 Python 3.14 x64。"
    ${EndIf}
  ${EndIf}
  Call FindRuntimes
  ${If} $0 != 20
    !insertmacro InstallFailure 6 "Node.js 和 Python 安装后仍无法运行。请检查安全软件的拦截记录，重启电脑后再试。"
  ${EndIf}
FunctionEnd

Function CheckAndCommitUpdate
  !insertmacro ShowStep "正在检查 Python、Node.js 和工作台组件…"
  !insertmacro LeaveStage
  nsExec::ExecToStack /TIMEOUT=90000 '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NonInteractive -NoProfile -ExecutionPolicy Bypass -File "$UpdateStage\scripts\check-hmi-update.ps1"'
  Pop $2
  Pop $1
  ; A manual first install can request missing application libraries on first launch.
  ${If} $2 == 11
  ${AndIf} $IsUpdate != "1"
    ReadRegStr $0 HKCU "${UNKEY}" "InstallLocation"
    ${If} $0 == ""
      StrCpy $2 0
    ${EndIf}
  ${EndIf}
  ${If} $2 != 0
    Call CleanupUpdate
    ${If} $2 == 11
      MessageBox MB_OK|MB_SETFOREGROUND|MB_ICONEXCLAMATION "${LABEL} 未安装。当前 Python 缺少新版所需的专用库，旧版仍可运行。$\r$\n$\r$\n请核对发行包后手动安装 ${LABEL}，在首次启动时按提示确认获取专用库，或使用标准 CPython 3.14 x64。"
      SetErrorLevel 9
    ${Else}
      MessageBox MB_OK|MB_SETFOREGROUND|MB_ICONEXCLAMATION "${LABEL} 未通过运行环境或组件自检，旧版仍可运行。请检查 Node.js、Python 和 WebView2，或核对发行包后手动安装 ${LABEL}。"
      SetErrorLevel 6
    ${EndIf}
    Abort
  ${EndIf}
  Call CheckUpdateParents
  ${If} ${Errors}
    Call CleanupUpdate
    !insertmacro InstallFailure 18 "安装目录自检未通过。请检查目录链接。"
  ${EndIf}
  ClearErrors
  !insertmacro ShowStep "正在准备程序文件和卸载工具…"
  WriteUninstaller "$UpdateStage\Uninstall.exe"
  ${If} ${Errors}
    Call CleanupUpdate
    !insertmacro InstallFailure 10 "写入卸载程序失败，请检查目录权限和磁盘空间。"
  ${EndIf}
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "${SETUPTOOLS}\hmi-install.py"
  File "${SETUPTOOLS}\hmi-legacy-files.json.gz"
  File "${SETUPTOOLS}\commit-hmi-setup.ps1"
  StrCpy $3 "manual"
  ${If} $IsUpdate == "1"
    StrCpy $3 "update"
  ${EndIf}
  !insertmacro ShowStep "正在核对旧版文件并安装 ${LABEL}…"
  ; The helper keeps a verified rollback set while replacing owned files. Do not time it out mid-commit.
  nsExec::ExecToStack '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NonInteractive -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\commit-hmi-setup.ps1" -Stage "$UpdateStage" -Mode "$3" -StartMenu "$SMPROGRAMS"'
  Pop $2
  Pop $1
  ReadINIStr $0 "$PLUGINSDIR\install.ini" "Install" "Slot"
  ReadINIStr $Previous "$PLUGINSDIR\install.ini" "Install" "Previous"
  ReadINIStr $Preserved "$PLUGINSDIR\install.ini" "Install" "Preserved"
  ReadINIStr $InventoryHash "$PLUGINSDIR\install.ini" "Install" "Hash"
  ${If} $2 != 0
  ${OrIf} $0 == ""
  ${OrIf} $InventoryHash == ""
    Call CleanupUpdate
    ${If} $2 == 4
      !insertmacro InstallFailure 4 "目标目录已存在，无法确认归属。请保留目录并核实安装登记。"
    ${ElseIf} $2 == 14
      !insertmacro InstallFailure 14 "程序文件正被占用或拒绝访问。请退出其他 HMI Studio 窗口和 MCP 服务，检查写入权限后重试。"
    ${ElseIf} $2 == 15
      !insertmacro InstallFailure 15 "磁盘空间不足，请释放当前用户所在磁盘的空间后重试。"
    ${ElseIf} $2 == 16
      !insertmacro InstallFailure 16 "无法核实当前安装登记或程序清单。已停止覆盖，请核对已安装应用和原目录。"
    ${ElseIf} $2 == 17
      !insertmacro InstallFailure 17 "原目录存在同名改动或版本较新。已停止覆盖，请保留并核实原文件。"
    ${ElseIf} $2 == 18
      !insertmacro InstallFailure 18 "新版文件不完整或安装路径不安全。请核实安装位置与安装包。"
    ${ElseIf} $2 == 19
      !insertmacro InstallFailure 19 "无法从暂存目录运行迁移程序。请检查 Python、Windows PowerShell 和临时目录权限。"
    ${Else}
      !insertmacro InstallFailure 10 "程序文件提交失败（返回值 $2）。请检查程序目录的权限和可用空间。"
    ${EndIf}
  ${EndIf}
  StrCpy $UpdateStage ""
  StrCpy $INSTDIR "${INSTALLROOT}\$0"
  SetOutPath "$INSTDIR"
FunctionEnd

Function CheckRuntime
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "${STAGE}\scripts\resolve-hmi-runtime.ps1"
  ClearErrors
  nsExec::ExecToStack '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\resolve-hmi-runtime.ps1" -Prerequisites -Interactive'
  Pop $0
  Pop $1
  ${If} $0 != 0
    ${If} $0 != 10
      MessageBox MB_ICONSTOP "未能检查运行环境，请确认 Windows PowerShell 可以正常运行。"
    ${EndIf}
    SetErrorLevel 5
    Quit
  ${EndIf}
FunctionEnd

Section "HMI Studio"
  ${If} $ExtractOnly == "1"
    Call CheckDestination
    SetOutPath "$EXEDIR\prerequisites"
    File "${PREREQUISITES}\${NODESETUP}"
    File "${PREREQUISITES}\${PYTHONSETUP}"
  ${Else}
    Call InstallRuntimes
    Call BeginUpdate
  ${EndIf}
  SetOverwrite off
  SetOutPath "$INSTDIR"
  !insertmacro ShowStep "正在解压 ${LABEL}…"
  SetDetailsPrint none
  !include "${FILES}"
  SetDetailsPrint listonly
  SetOutPath "$INSTDIR"
  ${If} $ExtractOnly == "1"
    SetErrorLevel 0
    Return
  ${EndIf}
  Call CheckAndCommitUpdate
  !insertmacro ShowStep "正在登记新版并更新开始菜单和桌面快捷方式…"
  ClearErrors
  WriteRegStr HKCU "${UNKEY}" "InventorySHA256" "$InventoryHash"
  WriteRegStr HKCU "${UNKEY}" "DisplayName" "${LABEL}"
  WriteRegStr HKCU "${UNKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNKEY}" "DisplayIcon" "$INSTDIR\HMIStudio.ico"
  WriteRegStr HKCU "${UNKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${UNKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNKEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${UNKEY}" "EstimatedSize" ${KBYTES}
  ${If} ${Errors}
    !insertmacro InstallFailure 20 "新版文件已写入，但无法登记应用。请检查当前用户的卸载项写入权限。"
  ${EndIf}
  ${If} $Previous != ""
    ReadRegStr $0 HKCU "${OLDKEY}" "InstallLocation"
    ${If} $0 == "${INSTALLROOT}\$Previous"
      DeleteRegKey HKCU "${OLDKEY}"
      StrCpy $1 "$SMPROGRAMS\HMI Studio $Previous"
      System::Call 'kernel32::GetFileAttributesW(w r1) i.r0'
      IntOp $0 $0 & 0x410
      ${If} $0 == 16
        ReadINIStr $0 "$PLUGINSDIR\install.ini" "Install" "Main"
        ${If} $0 == "1"
          Delete "$1\HMI Studio.lnk"
        ${EndIf}
        ReadINIStr $0 "$PLUGINSDIR\install.ini" "Install" "Example"
        ${If} $0 == "1"
          Delete "$1\试用产线仿真.lnk"
        ${EndIf}
        ReadINIStr $0 "$PLUGINSDIR\install.ini" "Install" "Complete"
        ${If} $0 == "1"
          Delete "$1\完整示例项目.lnk"
        ${EndIf}
        ReadINIStr $0 "$PLUGINSDIR\install.ini" "Install" "Guide"
        ${If} $0 == "1"
          Delete "$1\使用说明.lnk"
        ${EndIf}
        RMDir "$1"
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ClearErrors
  CreateDirectory "$SMPROGRAMS\${MENUGROUP}"
  CreateShortcut "$SMPROGRAMS\${MENUGROUP}\HMI Studio.lnk" "$INSTDIR\HMIStudio.exe" "" "$INSTDIR\HMIStudio.ico"
  CreateShortcut "$SMPROGRAMS\${MENUGROUP}\试用产线仿真.lnk" "$INSTDIR\HMIStudio.exe" "--line-example" "$INSTDIR\HMIStudio.ico"
  ; 0.4.11 opened the sample in a separate window. It is part of the workbench now.
  Delete "$SMPROGRAMS\${MENUGROUP}\完整示例项目.lnk"
  CreateShortcut "$SMPROGRAMS\${MENUGROUP}\使用说明.lnk" "$WINDIR\notepad.exe" '"$INSTDIR\使用说明.md"'
  ${If} ${Errors}
    !insertmacro InstallFailure 7 "新版文件已安装，开始菜单快捷方式写入失败。"
  ${EndIf}
  ; Double-clicking a project index opens it in the workbench. A failure here must not undo the installation.
  WriteRegStr HKCU "${INDEXTYPE}" "" "画面工坊项目索引"
  WriteRegStr HKCU "${INDEXTYPE}\DefaultIcon" "" "$INSTDIR\HMIStudio.ico"
  WriteRegStr HKCU "${INDEXTYPE}\shell\open\command" "" '"$INSTDIR\HMIStudio.exe" "%1"'
  WriteRegStr HKCU "${INDEXEXT}" "" "HMIStudio.ProjectIndex"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  ; Reuse the shared desktop link only if it is absent or still points to our previous install.
  StrCpy $2 "0"
  ${If} ${FileExists} "$DESKTOP\HMI Studio.lnk"
    StrCpy $2 "1"
    ReadRegStr $0 HKCU "${UPDATEKEY}" "Location"
    ${If} $0 != ""
      GetFullPathName $1 "$0\.."
      ${If} $1 == "${INSTALLROOT}"
        nsExec::ExecToStack /TIMEOUT=10000 '"$INSTDIR\HMIStudio.exe" --matches-shortcut "$DESKTOP\HMI Studio.lnk" "$0\HMIStudio.exe" "$0\启动.cmd"'
        Pop $2
        Pop $1
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ClearErrors
  ${If} $2 == "0"
    CreateShortcut "$DESKTOP\HMI Studio.lnk" "$INSTDIR\HMIStudio.exe" "" "$INSTDIR\HMIStudio.ico"
    ${IfNot} ${Errors}
      WriteRegStr HKCU "${UPDATEKEY}" "Location" "$INSTDIR"
    ${EndIf}
  ${Else}
    ${If} ${FileExists} "$DESKTOP\${LABEL}.lnk"
      !insertmacro InstallFailure 8 "同名桌面快捷方式已存在，请从开始菜单打开新版。"
    ${EndIf}
    CreateShortcut "$DESKTOP\${LABEL}.lnk" "$INSTDIR\HMIStudio.exe" "" "$INSTDIR\HMIStudio.ico"
  ${EndIf}
  ${If} ${Errors}
    !insertmacro InstallFailure 8 "桌面快捷方式写入失败，请从开始菜单打开新版。"
  ${EndIf}
  SetDetailsPrint both
  SetErrorLevel 0
SectionEnd

Function un.CheckDirectory
  System::Call 'kernel32::GetFileAttributesW(w r9) i.r0'
  ${If} $0 != -1
    IntOp $0 $0 & 0x400
    ${If} $0 != 0
      MessageBox MB_ICONSTOP "发现目录链接，已停止卸载以保护其他文件。$\r$\n$9" /SD IDOK
      Abort
    ${EndIf}
  ${EndIf}
FunctionEnd

Section "Uninstall"
  SetShellVarContext current
  SetRegView 64
  ReadRegStr $0 HKCU "${UNKEY}" "InstallLocation"
  GetFullPathName $1 "$INSTDIR\.."
  ReadRegStr $2 HKCU "${UNKEY}" "DisplayVersion"
  ${If} $1 != "${INSTALLROOT}"
  ${OrIf} $2 != "${VERSION}"
  ${OrIf} $0 != $INSTDIR
    MessageBox MB_ICONSTOP "安装目录无法核对，已停止卸载。" /SD IDOK
    Abort
  ${EndIf}
  StrCpy $9 "${INSTALLPARENT}"
  Call un.CheckDirectory
  StrCpy $9 "${INSTALLROOT}"
  Call un.CheckDirectory
  StrCpy $9 "$SMPROGRAMS\${MENUGROUP}"
  Call un.CheckDirectory
  nsExec::ExecToStack /TIMEOUT=10000 '"$INSTDIR\HMIStudio.exe" --matches-shortcut "$DESKTOP\HMI Studio.lnk" "$INSTDIR\HMIStudio.exe" "$INSTDIR\启动.cmd"'
  Pop $R8
  Pop $0
  nsExec::ExecToStack /TIMEOUT=10000 '"$INSTDIR\HMIStudio.exe" --matches-shortcut "$DESKTOP\${LABEL}.lnk" "$INSTDIR\HMIStudio.exe" "$INSTDIR\启动.cmd"'
  Pop $R9
  Pop $0
  !include "${REMOVE}"
  Delete "$INSTDIR\HMIStudio.install.json"
  ReadRegStr $0 HKCU "${UPDATEKEY}" "Location"
  ${If} $0 == $INSTDIR
    ${If} $R8 == "0"
      Delete "$DESKTOP\HMI Studio.lnk"
    ${EndIf}
    DeleteRegKey HKCU "${UPDATEKEY}"
  ${EndIf}
  ${If} $R9 == "0"
    Delete "$DESKTOP\${LABEL}.lnk"
  ${EndIf}
  Delete "$SMPROGRAMS\${MENUGROUP}\HMI Studio.lnk"
  Delete "$SMPROGRAMS\${MENUGROUP}\试用产线仿真.lnk"
  Delete "$SMPROGRAMS\${MENUGROUP}\完整示例项目.lnk"
  Delete "$SMPROGRAMS\${MENUGROUP}\使用说明.lnk"
  RMDir "$SMPROGRAMS\${MENUGROUP}"
  ReadRegStr $0 HKCU "${INDEXTYPE}\shell\open\command" ""
  ${If} $0 == '"$INSTDIR\HMIStudio.exe" "%1"'
    DeleteRegKey HKCU "${INDEXTYPE}"
    ReadRegStr $0 HKCU "${INDEXEXT}" ""
    ${If} $0 == "HMIStudio.ProjectIndex"
      DeleteRegValue HKCU "${INDEXEXT}" ""
      DeleteRegKey /ifempty HKCU "${INDEXEXT}"
    ${EndIf}
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  ${EndIf}
  DeleteRegKey HKCU "${UNKEY}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  RMDir "${INSTALLROOT}"
SectionEnd
