; 安装前迁移：旧版默认使用 currentUser 模式安装到 %LOCALAPPDATA%\AnhePlayer（HKCU），
; 切换为 perMachine（Program Files）后，安装前静默卸载旧 HKCU 安装，
; 不传 /DELETEAPPDATA 以保留用户数据，避免控制面板出现双份条目与旧快捷方式残留。
Var OldHkcuUninstallString
Var OldHkcuInstallDir
Var OldHkcuMainBinary
Var OldHkcuUninstallExit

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
      !insertmacro CheckIfAppIsRunning "$OldHkcuInstallDir\$OldHkcuMainBinary" "${PRODUCTNAME}"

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
