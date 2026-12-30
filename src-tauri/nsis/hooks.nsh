; 安装前迁移：旧版默认使用 currentUser 模式安装到 %LOCALAPPDATA%\AnhePlayer（HKCU），
; 切换为 perMachine（Program Files）后，安装前静默卸载旧 HKCU 安装，
; 不传 /DELETEAPPDATA 以保留用户数据，避免控制面板出现双份条目与旧快捷方式残留。
Var OldHkcuUninstallString
Var OldHkcuInstallDir
Var OldHkcuMainBinary
Var OldHkcuUninstallExit
; 只查询文件占用，不要求 Restart Manager 关闭进程：占用者也可能是正在扫描 EXE 的系统服务。
!macro DefineAnheWaitForAppFile prefix
Function ${prefix}AnheWaitForAppFile
  Exch $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  retry:
    StrCpy $5 0
  check:
    IfFileExists "$0" 0 ready
    ; 同一 Restart Manager 会话可能仍列出已释放句柄的进程，每次复查都重新登记文件。
    System::Call 'Rstrtmgr::RmStartSession(*i -1.r1, i 0, w) i.r2'
    ${If} $2 != 0
      StrCpy $4 "RmStartSession=$2"
      Goto report
    ${EndIf}
    System::Call 'Rstrtmgr::RmRegisterResources(i r1, i 1, *ws, i 0, p 0, i 0, p 0) i.r2' "$0"
    ${If} $2 != 0
      System::Call 'Rstrtmgr::RmEndSession(i r1)'
      StrCpy $4 "RmRegisterResources=$2"
      Goto report
    ${EndIf}
    System::Call 'Rstrtmgr::RmGetList(i r1, *i 0, *i 0, p 0, *i 0.r3) i.r2'
    System::Call 'Rstrtmgr::RmEndSession(i r1)'
    ${If} $2 == 0
      Goto ready
    ${EndIf}
    ; ERROR_MORE_DATA 表示至少有一个占用者；最多等 4 秒，让已在退出的播放器或短暂占用自行释放。
    ${If} $2 == 234
    ${AndIf} $5 < 8
      ${If} $5 == 0
        DetailPrint "正在等待 ${PRODUCTNAME} 程序文件释放…"
      ${EndIf}
      IntOp $5 $5 + 1
      Sleep 500
      Goto check
    ${EndIf}
    StrCpy $4 "RmGetList=$2, RebootReasons=$3"
  report:
    DetailPrint "无法确认程序文件已释放：$0 ($4)"
    IfSilent silent
    ${If} $PassiveMode != 1
      MessageBox MB_ICONEXCLAMATION|MB_RETRYCANCEL "${PRODUCTNAME} 的程序文件仍被占用，或 Windows 无法检查占用状态。$\r$\n$\r$\n请从系统托盘右键 ${PRODUCTNAME} 选择「退出」，关闭正在使用该文件的程序后点「重试」。$\r$\n$\r$\n$0 ($4)" IDRETRY retry
    ${EndIf}
    Goto failed
  silent:
    System::Call 'kernel32::AttachConsole(i -1) i.r2'
    ${If} $2 != 0
      System::Call 'kernel32::GetStdHandle(i -11) p.r2'
      ${If} $2 != 0
      ${AndIf} $2 != -1
        FileWrite $2 "${PRODUCTNAME}: Unable to confirm the executable is free ($4).$\r$\n"
      ${EndIf}
    ${EndIf}
  failed:
    SetErrors
    Goto restore
  ready:
    ClearErrors
  restore:
    Pop $5
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Pop $0
FunctionEnd
!macroend
!macro AnheEnsureAppFileAvailable prefix executablePath
  Push "${executablePath}"
  Call ${prefix}AnheWaitForAppFile
  ${If} ${Errors}
    Abort "${PRODUCTNAME} 的程序文件未确认释放，操作已停止。请退出播放器后重试。"
  ${EndIf}
!macroend
!macro NSIS_HOOK_PREINSTALL
  ReadRegStr $OldHkcuUninstallString HKCU "${UNINSTKEY}" "UninstallString"
  ReadRegStr $OldHkcuInstallDir HKCU "${MANUPRODUCTKEY}" ""
  ${If} $OldHkcuUninstallString != ""
  ${AndIf} $OldHkcuInstallDir != ""
    ${If} ${FileExists} "$OldHkcuInstallDir\uninstall.exe"
      ReadRegStr $OldHkcuMainBinary HKCU "${UNINSTKEY}" "MainBinaryName"
      ${If} $OldHkcuMainBinary == ""
        StrCpy $OldHkcuMainBinary "${MAINBINARYNAME}.exe"
      ${EndIf}
      ; 确保旧安装目录中的程序已退出，避免卸载或清理快捷方式失败
      !insertmacro AnheEnsureAppFileAvailable "" "$OldHkcuInstallDir\$OldHkcuMainBinary"
      ; 原地静默卸载旧版，保留 %APPDATA%/%LOCALAPPDATA% 中的用户配置与本地曲库
      ExecWait '$\"$OldHkcuInstallDir\uninstall.exe$\" /S _?=$OldHkcuInstallDir' $OldHkcuUninstallExit
      ${If} $OldHkcuUninstallExit = 0
        Delete "$OldHkcuInstallDir\uninstall.exe"
        RMDir "$OldHkcuInstallDir"
        DeleteRegValue HKCU "${MANUPRODUCTKEY}" ""
        DeleteRegKey /ifempty HKCU "${MANUPRODUCTKEY}"
        DeleteRegKey /ifempty HKCU "${MANUKEY}"
      ${EndIf}
    ${Else}
      ; 若旧安装目录已被手动删除而注册表仍残留，清理失效项避免控制面板出现双份条目
      DeleteRegKey HKCU "${UNINSTKEY}"
      DeleteRegValue HKCU "${MANUPRODUCTKEY}" ""
      DeleteRegKey /ifempty HKCU "${MANUPRODUCTKEY}"
      DeleteRegKey /ifempty HKCU "${MANUKEY}"
    ${EndIf}
    SetOutPath $INSTDIR
  ${EndIf}
!macroend
