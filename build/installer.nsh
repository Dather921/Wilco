!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "欢迎使用 Wilco"
  !define MUI_WELCOMEPAGE_TEXT "说出想法，随时改口，最后再决定交给助手做什么。$\r$\n$\r$\n试试这样说$\r$\n「明天上午九点半在三楼开会。」$\r$\n「把九点半改成九点。」$\r$\n「好，就这样。」$\r$\n$\r$\n首次打开时，请准备好文本模型的 API Key。推荐的本地语音模型约需下载 2.40 GB，也可以从文件夹导入。$\r$\n$\r$\n安装后可用麦克风练习。执行任务前，请先在本机安装并登录 Codex。"
  !insertmacro MUI_PAGE_WELCOME
!macroend
