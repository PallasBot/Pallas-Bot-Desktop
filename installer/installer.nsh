!include LogicLib.nsh

!ifndef BUILD_UNINSTALLER
  !ifndef ONE_CLICK
    ; Keep the native directory and finish pages (including tab order and DPI scaling).
    !define MUI_DIRECTORYPAGE_TEXT_TOP "$(PallasDirectoryText)"
    !define MUI_PAGE_CUSTOMFUNCTION_LEAVE PallasVerifyInstallDir

    Function PallasVerifyInstallDir
      ; Always reject directories containing a Pallas-Bot backend or Git repository.
      ${If} ${FileExists} "$INSTDIR\pyproject.toml"
      ${OrIf} ${FileExists} "$INSTDIR\bot.py"
      ${OrIf} ${FileExists} "$INSTDIR\pallas\*.*"
      ${OrIf} ${FileExists} "$INSTDIR\config\pallas.toml"
      ${OrIf} ${FileExists} "$INSTDIR\.git\*.*"
        MessageBox MB_ICONSTOP|MB_OK "$(PallasDirUnsafeText)" /SD IDOK
        Abort
      ${EndIf}

      ; Allow a new directory or an existing standalone desktop installation.
      ${IfNot} ${FileExists} "$INSTDIR\*.*"
        Return
      ${EndIf}
      ${If} ${FileExists} "$INSTDIR\resources\desktop-installed"
        Return
      ${EndIf}

      ; Reject any other non-empty directory because uninstall/upgrade removes $INSTDIR.
      Push $0
      Push $1
      FindFirst $0 $1 "$INSTDIR\*.*"
      ${DoWhile} $1 != ""
        ${If} $1 != "."
        ${AndIf} $1 != ".."
          FindClose $0
          Pop $1
          Pop $0
          MessageBox MB_ICONSTOP|MB_OK "$(PallasDirUnsafeText)" /SD IDOK
          Abort
        ${EndIf}
        FindNext $0 $1
      ${Loop}
      FindClose $0
      Pop $1
      Pop $0
    FunctionEnd

    !macro customInit
      ${If} ${Silent}
        Call PallasVerifyInstallDir
      ${EndIf}
    !macroend

    !macro customFinishPage
      !define MUI_FINISHPAGE_TEXT "$(PallasFinishText)"
      !ifndef HIDE_RUN_AFTER_FINISH
        Function PallasStartApp
          ${If} ${isUpdated}
            StrCpy $1 "--updated"
          ${Else}
            StrCpy $1 ""
          ${EndIf}
          ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
        FunctionEnd
        !define MUI_FINISHPAGE_RUN
        !define MUI_FINISHPAGE_RUN_TEXT "$(PallasLaunchText)"
        !define MUI_FINISHPAGE_RUN_FUNCTION "PallasStartApp"
      !endif
      !insertmacro MUI_PAGE_FINISH
    !macroend
  !endif
!endif

!macro PallasEnglishFallback language
  !ifdef LANG_${language}
    LangString PallasDirectoryText ${LANG_${language}} "Choose a separate folder for the desktop app. Do not install into an existing Pallas-Bot backend or non-empty folder."
    LangString PallasDirUnsafeText ${LANG_${language}} "The selected folder already contains other files or a Pallas-Bot backend. Installing here may delete those files during upgrade or uninstall. Please choose a separate empty folder."
    LangString PallasFinishText ${LANG_${language}} "The desktop app is installed.$\r$\n$\r$\nIf local Bot setup is needed, the app will guide you after opening. This installer does not install or change the database."
    LangString PallasLaunchText ${LANG_${language}} "Open Pallas-Bot"
  !endif
!macroend

!macro customHeader
  !ifndef BUILD_UNINSTALLER
    !ifndef ONE_CLICK
      !ifdef LANG_SIMPCHINESE
        LangString PallasDirectoryText ${LANG_SIMPCHINESE} "选择桌面应用的独立安装目录（请勿安装到已有 Pallas-Bot 后端或非空目录，Bot 数据会单独保存）。"
        LangString PallasDirUnsafeText ${LANG_SIMPCHINESE} "所选目录已有其他文件或 Pallas-Bot 后端，不能将桌面应用安装于此（升级或卸载时可能清空该目录）。请选择一个单独的空目录。"
        LangString PallasFinishText ${LANG_SIMPCHINESE} "桌面应用已安装。$\r$\n$\r$\n如需配置本地 Bot，打开应用后会有引导。安装器不会安装或修改数据库。"
        LangString PallasLaunchText ${LANG_SIMPCHINESE} "打开 Pallas-Bot"
      !endif
      ; Keep standard translations in MUI; the project-specific notes fall back to English.
      !insertmacro PallasEnglishFallback ENGLISH
      !insertmacro PallasEnglishFallback GERMAN
      !insertmacro PallasEnglishFallback FRENCH
      !insertmacro PallasEnglishFallback SPANISHINTERNATIONAL
      !insertmacro PallasEnglishFallback TRADCHINESE
      !insertmacro PallasEnglishFallback JAPANESE
      !insertmacro PallasEnglishFallback KOREAN
      !insertmacro PallasEnglishFallback ITALIAN
      !insertmacro PallasEnglishFallback DUTCH
      !insertmacro PallasEnglishFallback DANISH
      !insertmacro PallasEnglishFallback SWEDISH
      !insertmacro PallasEnglishFallback NORWEGIAN
      !insertmacro PallasEnglishFallback FINNISH
      !insertmacro PallasEnglishFallback RUSSIAN
      !insertmacro PallasEnglishFallback PORTUGUESE
      !insertmacro PallasEnglishFallback PORTUGUESEBR
      !insertmacro PallasEnglishFallback POLISH
      !insertmacro PallasEnglishFallback UKRAINIAN
      !insertmacro PallasEnglishFallback CZECH
      !insertmacro PallasEnglishFallback SLOVAK
      !insertmacro PallasEnglishFallback HUNGARIAN
      !insertmacro PallasEnglishFallback ARABIC
      !insertmacro PallasEnglishFallback TURKISH
      !insertmacro PallasEnglishFallback THAI
      !insertmacro PallasEnglishFallback VIETNAMESE
    !endif
  !endif
!macroend

!macro customInstall
  ; This marker classifies NSIS installations, not the portable executable.
  ClearErrors
  FileOpen $0 "$INSTDIR\resources\desktop-installed" w
  ${If} ${Errors}
    MessageBox MB_ICONSTOP|MB_OK "无法记录 Pallas-Bot 桌面应用安装状态。" /SD IDOK
    Abort
  ${EndIf}
  FileWrite $0 "$installMode"
  FileClose $0
  ; Pass --updated directly to the executable even when a shortcut exists.
  ${If} ${Silent}
    StrCpy $launchLink "$appExe"
  ${EndIf}
!macroend

!macro customUnInstall
  DetailPrint "保留 Pallas-Bot 后端数据与配置，不会自动删除。"
!macroend
