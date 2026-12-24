!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "欢迎使用 Wilco"
  !define MUI_WELCOMEPAGE_TEXT "说出想法，随时改口，最后再决定交给助手做什么。$\r$\n$\r$\n试试这样说$\r$\n「明天上午九点半在三楼开会。」$\r$\n「把九点半改成九点。」$\r$\n「好，就这样。」$\r$\n$\r$\n首次打开时，请准备好文本模型的 API Key。推荐的本地语音模型约需下载 2.40 GB，也可以从文件夹导入。$\r$\n$\r$\n安装后可用麦克风练习。执行任务前，请先在本机安装并登录 Codex。"
  !insertmacro MUI_PAGE_WELCOME
!macroend

!macro removeSpeechFile DIR NAME
  ClearErrors
  Delete "${DIR}\${NAME}"
  Delete "${DIR}\${NAME}.partial"
  IfFileExists "${DIR}\${NAME}" 0 +2
    Abort "语音模型正在使用，请退出 Wilco 后重试卸载。"
  IfFileExists "${DIR}\${NAME}.partial" 0 +2
    Abort "语音下载未结束，请退出 Wilco 后重试卸载。"
!macroend

!macro removeSpeechModels BASE
  ; Never follow junctions into a user's external model collection.
  StrCpy $R1 0
  !insertmacro checkProfilePath "${BASE}"
  !insertmacro checkProfilePath "${BASE}\profile"
  !insertmacro checkProfilePath "${BASE}\profile\models"
  ${If} $R1 == 0
    !insertmacro removeSpeechFile "${BASE}\profile\models" "Fun-ASR-Nano-2512-Q8_0.gguf"
    !insertmacro removeSpeechFile "${BASE}\profile\models" "Qwen3-ASR-0.6B-Q8_0.gguf"
    !insertmacro removeSpeechFile "${BASE}\profile\models" "qwen-talker-0.6b-base-Q8_0.gguf"
    !insertmacro removeSpeechFile "${BASE}\profile\models" "qwen-talker-1.7b-base-Q4_K_M.gguf"
    !insertmacro removeSpeechFile "${BASE}\profile\models" "qwen-tokenizer-12hz-Q8_0.gguf"
    RMDir "${BASE}\profile\models"
  ${EndIf}
!macroend

!macro checkProfilePath DIR
  System::Call 'kernel32::GetFileAttributesW(w "${DIR}") i .r0'
  IntOp $0 $0 & 0x400
  IntOp $R1 $R1 | $0
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    Push $0
    Push $R1
    !insertmacro removeSpeechModels "$APPDATA\Wilco"
    !insertmacro removeSpeechModels "$APPDATA\Veyra"
    !insertmacro removeSpeechModels "$APPDATA\voice-work-agent"
    !insertmacro removeSpeechModels "$APPDATA\Talk"
    Pop $R1
    Pop $0
    ClearErrors
  ${EndIf}
!macroend
