const {t, setLanguage, systemLanguage, errorText}=require('../web/i18n.js');
const startup=require('./startup-trace.cjs');startup.mark('main-entry');
const { app, BrowserWindow, ipcMain, dialog, shell, globalShortcut, session, Tray, Menu, nativeImage } = require('electron');
startup.mark('electron-imported');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const {InputMonitor}=require('./input-monitor.cjs');
const { DesktopDriver } = require('./driver.cjs');
const {KeywordManager}=require('./keywords.cjs');
const {EditorWindow}=require('./voice-editor.cjs');
const {connectSpeech}=require('./public-speech.cjs');
startup.mark('bootstrap-imported');
let launch;
try{launch=require('./public-profile.cjs').publicProfile(app);startup.mark('launch-configured',{isolated:launch.isolated,seeded:launch.seeded===true,floatingFirst:launch.floatingFirst});}
catch(error){startup.mark('launch-config-error',{errorType:error.name});void app.whenReady().then(()=>{dialog.showErrorBox(t('Wilco 配置无法打开'),errorText(error.message));app.exit(1);});}
let localSpeaker;
let health,inputMonitor,window,backend,tray,keywords,editorWindow,speech;
let quitting=false,closed=false;
function openMain(){
  if(!window||window.isDestroyed())return;
  if(window.isMinimized())window.restore();
  window.show();
  window.focus();
}
const appId='com.talk.desktop';
if(process.platform==='win32')app.setAppUserModelId(appId);
// Wake capture must run even when the workspace has never been foregrounded.
app.commandLine.appendSwitch('autoplay-policy','no-user-gesture-required');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
if (launch&&!app.requestSingleInstanceLock()) app.quit();
else if(launch) {
  app.on('second-instance',openMain);
  app.whenReady().then(async () => {
    startup.mark('electron-ready');
    process.env.WILCO_UI_LANGUAGE=systemLanguage(app.getPreferredSystemLanguages()[0]||app.getLocale());
    setLanguage(process.env.WILCO_UI_LANGUAGE);
    Menu.setApplicationMenu(null);
    const demoFs=require('node:fs');
    // Register before the bundled models load. Windows identifies an unsigned
    // portable tray icon by its executable path, so keep the local path stable.
    const appIcon=app.isPackaged ? path.join(process.resourcesPath,'Wilco.ico') : path.join(__dirname,'assets/icon.ico');
    const brand=nativeImage.createFromBuffer(demoFs.readFileSync(path.join(__dirname,'assets/icon.png')));
    const windowIcon=brand.isEmpty() ? appIcon : brand;
    const icon=brand.isEmpty() ? appIcon : brand.resize({width:24,height:24,quality:'best'});
    tray = new Tray(icon);
    tray.setToolTip(t('Wilco · 正在启动'));
    tray.setContextMenu(Menu.buildFromTemplate([
      {label:t('正在启动 Wilco…'),enabled:false},
      {label:t('退出'),click:()=>app.quit()}
    ]));
    startup.mark('tray-ready',{file:demoFs.existsSync(appIcon),image:!brand.isEmpty()});
    startup.mark('settings-import-start');
    const settings = await import(pathToFileURL(path.join(__dirname, '../src/settings.mjs')).href);
    settings.protectEditorKey(require('electron').safeStorage);
    const initialSettings=settings.loadSettings();
    let onboarding=!initialSettings.setupComplete;
    let uiLanguage=initialSettings.uiLanguage;
    setLanguage(uiLanguage);
    let refreshMenu;
    const dataDir = path.join(settings.privateDir, 'data');
    const driver = new DesktopDriver({ electron:require('electron'),window:()=>window,dataDir,
      executable: app.isPackaged ? path.join(process.resourcesPath, 'driver/WindowsDriver.exe') : path.join(__dirname, '../native/bin/publish/WindowsDriver.exe') });
    startup.mark('server-import-start');
    const { createServer } = await import(pathToFileURL(path.join(__dirname, '../src/server.mjs')).href);
    startup.mark('server-import-end');startup.mark('backend-create-start');
    const {LocalSpeaker} = require('./local-speaker.cjs');
    localSpeaker = new LocalSpeaker(path.dirname(driver.executable));
    const keywordDir=app.isPackaged?path.join(process.resourcesPath,'driver/wake'):path.join(__dirname,'../native/bin/publish/wake');
    backend = await createServer({ dataDir,validateWake:phrase=>require('./keyword-lexicon.cjs').encodeKeyword(phrase,keywordDir), localSpeaker, openTaskPage:({id})=>{if(!window||window.isDestroyed())throw Error('Wilco主页尚未就绪');if(window.isMinimized())window.restore();window.show();window.focus();window.webContents.send('task-history-open',{page:'tasks',id});}, openCodexApp:()=>require('./open-agent.cjs').openCodexApp(shell), openAgentThread:request=>require('./open-agent.cjs').openAgentThread(request,shell), detailedTrace:require('../package.json').talkDiagnostics===true, desktop: driver, port: 0, onEditorStop:()=>editorWindow?.stopping(), onEditorSettled:()=>editorWindow?.settled(), onEditorFeedback:value=>editorWindow?.showFeedback(value), onTaskAudio:event=>{void editorWindow?.feedbackWindow.audio(event).catch(()=>backend?.backgroundSpeech?.acknowledge(event.responseId,'failed'));}, onStartupStage:stage=>startup.mark(stage), onSettingsChange:()=>{
        const updated=settings.loadSettings();
        if(updated.uiLanguage!==uiLanguage){
          uiLanguage=updated.uiLanguage;
          setLanguage(uiLanguage);
          refreshMenu?.();
        }
        keywords?.configure(updated);
        if(onboarding&&updated.setupComplete){
          onboarding=false;
          editorWindow?.feedbackWindow.activate();
        }
      }, revealFile: file => shell.showItemInFolder(file), saveArtifactToDesktop: async ({name,bytes})=>{
      if(!name||name!==path.basename(name)||/[<>:"/\|?*\x00-\x1f]/u.test(name)||/[ .]$/u.test(name))throw Error('文件名无法保存到桌面');
      const file=path.join(app.getPath('desktop'),name);
      try{await require('node:fs/promises').writeFile(file,bytes,{flag:'wx'});}
      catch(error){if(error.code==='EEXIST')throw Error('桌面已有同名文件，请先重命名或移开它');throw error;}
      return file;
    }, openWorkspace: dir => shell.openPath(dir) });
    startup.mark('backend-create-end');startup.mark('trace-profile',{detailed:backend.workbenchTraces.detailed});
    driver.onInterference=(id,reason)=>{try{const t=backend.engine.get(id);if(t.status==='running'){backend.engine.control(id,'pause');backend.engine.event(t,'desktop_interference',{message:reason});}}catch{}};
    inputMonitor=new InputMonitor(path.join(path.dirname(driver.executable),'InputMonitor.exe'),()=>backend.engine.resources.humanInput());driver.monitor=inputMonitor;
    await session.defaultSession.cookies.set({ url: backend.origin, name: 'vwa_session', value: backend.token, httpOnly: true, sameSite: 'strict', path: '/' });
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => callback(permission === 'media' && wc.getURL().startsWith(backend.origin + '/')));
    session.defaultSession.setPermissionCheckHandler((wc,permission)=>permission==='media'&&Boolean(wc?.getURL().startsWith(backend.origin+'/')));
    window = new BrowserWindow({ width: 1280, height: 840, minWidth: 980, minHeight: 640, title: 'Wilco', show:false, icon:windowIcon, backgroundColor: '#ffffff', frame: false,
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), additionalArguments:['--talk-local-speech','--talk-version='+require('../package.json').version], contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' } });
    if(process.platform==='win32'&&app.isPackaged){
      window.setAppDetails({appId,appIconPath:appIcon,appIconIndex:0,
        relaunchCommand:'"'+app.getPath('exe')+'"',relaunchDisplayName:'Wilco'});
    }
    if(!brand.isEmpty())window.setIcon(brand);
    speech=connectSpeech({electron:require('electron'),app,window,settings,
      canSwitch:()=>!editorWindow?.capturing&&!editorWindow?.settling&&!backend.speechBusy()&&!backend.engine.list().some(t=>['running','queued','waiting'].includes(t.status)),
      changed:()=>keywords?.configure(settings.loadSettings())});
    startup.mark('window-created');health=require('./runtime-health.cjs').runtimeHealth({window,app,ipcMain,dataDir,electron:require('electron'),probePath:path.join(path.dirname(driver.executable),'WindowProbe.exe'),onEvent:entry=>{if(entry.traceId)backend.workbenchTraces.event(entry.traceId,'ui','health.'+entry.kind,{...entry,observedAt:entry.time});}});
    window.once('ready-to-show',()=>startup.mark('first-window-frame'));
    window.webContents.once('dom-ready',()=>startup.mark('dom-ready'));
    window.webContents.once('did-finish-load',()=>startup.mark('document-loaded'));
    let startupReported=false;ipcMain.on('startup-ready',(event,metrics)=>{if(event.sender!==window.webContents||startupReported)return;startupReported=true;startup.mark('workspace-interactive',{rendererMs:Number(metrics?.rendererMs)||0,firstPaintMs:Number(metrics?.firstPaintMs)||0});});
    window.webContents.setWindowOpenHandler(({url}) => {try{const u=new URL(url);if(['https:','http:'].includes(u.protocol)&&!u.username&&!u.password)void shell.openExternal(u.href);}catch{}return {action:'deny'};});
    window.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(backend.origin + '/')) e.preventDefault(); });
    ipcMain.handle('local-speaker', async (event, action, samples) => {
      if (event.sender !== window.webContents) throw Error('请在主窗口设置声纹。');
      try {
        if (action === 'status') return localSpeaker.status();
        if (backend.speechBusy() || editorWindow?.capturing) throw Error('请先结束当前语音录入。');
        if (action === 'clear') return localSpeaker.clear();
        if (action !== 'enroll' || !(samples instanceof Uint8Array) || samples.length > 256000)
          throw Error('录音无效，请重试。');
        return await localSpeaker.enroll(Buffer.from(samples));
      } catch (error) {
        return {...localSpeaker.status(), error: error.message};
      }
    });
    ipcMain.handle('get-keyword-state',()=>keywords?.status||{state:'disabled'});
    ipcMain.handle('workspace-copy-text',(event,text)=>{
      if(event.sender!==window.webContents||typeof text!=='string'||text.length>100000)throw Error('无法复制这段内容');
      require('electron').clipboard.writeText(text);
    });
    ipcMain.handle('window-control', (event, action) => {
      if(event.sender!==window.webContents)return;
      if(action==='minimize')window.minimize();
      if(action==='maximize'){if(window.isMaximized())window.unmaximize();else window.maximize();}
      if(action==='close')window.close();
      return {maximized:window.isMaximized()};
    });
    for(const event of ['maximize','unmaximize'])window.on(event,()=>window.webContents.send('window-state',{maximized:window.isMaximized()}));
    ipcMain.on('keyword-audio',(event,key,audio)=>{if(event.sender===window.webContents){const range=keywords?.audio(key,audio);editorWindow?.feedPCM(audio,range);}});
    let captureState;
    ipcMain.on('keyword-capture',(event,state)=>{if(event.sender===window.webContents){captureState=state;keywords?.capture(state);if(state.ready===false&&editorWindow?.sharedActive)editorWindow.window?.webContents.send('editor-shared-error','唤醒采音暂不可用，请重新开始');}});
    window.on('close', e => { if (!quitting) { e.preventDefault(); if(onboarding)app.quit();else window.hide(); } });
    ipcMain.handle('choose-workspace', async () => {
      const r = await dialog.showOpenDialog(window, { properties: ['openDirectory', 'createDirectory'] }); return r.canceled ? null : r.filePaths[0];
    });
    keywords=new KeywordManager(path.join(keywordDir,'KeywordOnnx.exe'),state=>{window.webContents.send('keyword-state',state);editorWindow?.record('desktop','keyword.state',{status:state.state,code:state.error?'keyword_error':undefined});},async (action,detail)=>{
      if(onboarding){
        keywords.setVoice('idle');
        if(action==='start')window.webContents.send('lesson-wake','voice');
        return;
      }
      if (localSpeaker.status().enabled || localSpeaker.status().enrolling) {
        try {
          const accepted = await localSpeaker.checkWake(detail?.keyword, editorWindow?.ring || []);
          if (quitting || keywords.generation !== detail?.keyword?.generation) return;
          if (!accepted) {
            keywords.setVoice(editorWindow?.capturing ? 'connected' : 'idle');
            return;
          }
          if (action === 'revise' && !editorWindow?.capturing) action = 'start';
        } catch {
          keywords.setVoice('idle');
          keywords.emit({state:'error',error:'请在设置中重新登记声纹或关闭“只听我说”。'});
          return;
        }
      }
      if(!editorWindow||!speech.ready){
        keywords.setVoice('idle');
        if(!quitting)openMain();
        return;
      }
      if(action==='start')void editorWindow.wake(detail?.keyword).catch(e=>{keywords.setVoice('idle');dialog.showErrorBox(t('连续口述'),errorText(e.message));});
      else if(action==='stop')editorWindow.stop(detail?.keyword);
      else if(action==='revise'&&editorWindow.capturing)keywords.setVoice('connected');
      else keywords.setVoice('idle');
    },undefined,{family:'onnx',resourceDir:keywordDir});
    keywords.configure(settings.loadSettings());if(captureState)keywords.capture(captureState);
    editorWindow=new EditorWindow({health,onboarding,electron:require('electron'),backend,mainWindow:window,driver,
      speechConnection:{ensure:async()=>{
        if(!speech.ready)throw Error(speech.error||'请先在设置里准备好语音模型。');
        return {mode:'direct'};
      }},
      onCapture:state=>keywords?.setVoice(state),
    });
    void editorWindow.prepare().catch(error=>{if(!quitting)dialog.showErrorBox(t('连续口述'),errorText(error.message));});
    const showTaskHistory=async()=>{
      if(onboarding)return openMain();
      try{
        await editorWindow.feedbackWindow.openHistory();
        window.hide();
      }catch(error){dialog.showErrorBox(t('悬浮窗模式'),errorText(error.message));}
    };
    ipcMain.handle('task-history-show',event=>{if(event.sender!==window.webContents)throw Error('Unknown sender');return showTaskHistory();});
    const beginDictation=()=>{
      if(onboarding){
        openMain();
        window.webContents.send('lesson-wake','shortcut');
        return;
      }
      if(!speech.ready){
        openMain();
        window.webContents.send('task-history-open',{page:'settings'});
        return;
      }
      void editorWindow.open({startCapture:true}).catch(e=>dialog.showErrorBox(t('开始录入'),errorText(e.message)));
    };
    let shortcut;
    function registerShortcut(key){
      if(key===shortcut)return;
      if(typeof key!=='string'||!/^(?:Control\+(?:Alt\+)?(?:Shift\+)?|Alt\+(?:Shift\+)?)(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Space)$/.test(key))throw Error('请选择有效的组合键');
      if(!globalShortcut.register(key,beginDictation))throw Error('快捷键已被占用，请换一组按键。');
      if(shortcut)globalShortcut.unregister(shortcut);
      shortcut=key;
    }
    ipcMain.handle('record-shortcut',(event,key)=>{
      if(event.sender!==window.webContents)throw Error('Unknown sender');
      registerShortcut(key);
    });
    if(!onboarding){
      try{registerShortcut(settings.loadSettings().recordShortcut);}
      catch{startup.mark('shortcut-unavailable');}
    }
    startup.mark('document-load-start');
    await window.loadURL(backend.origin);
    window.show();startup.mark('window-show-requested');
    if(!onboarding&&!shortcut)window.webContents.send('lesson-wake','conflict');
    tray.setToolTip('Wilco');
    const pauseAll=()=>{const result=backend.engine.stopAll();if(result?.desktopStillRunning?.length)dialog.showErrorBox(t('Codex桌面工作仍在执行'),t('Wilco本地任务已请求暂停。由Codex桌面执行的工作，请在对应Codex聊天中暂停；Wilco没有停止这些桌面工作。'));};
    refreshMenu=()=>tray.setContextMenu(Menu.buildFromTemplate([
      { label: t('悬浮窗模式'), click: showTaskHistory },
      { label: t('任务'), click: () => {window.show();window.focus();window.webContents.send('task-history-open',{});} },
      { label: t('录入记录'), click: () => {window.show();window.focus();window.webContents.send('task-history-open',{page:'recordings'});} },
      { label: t('设置'), click: () => {window.show();window.focus();window.webContents.send('task-history-open',{page:'settings'});} },
      { label: t('开始录入'), click: beginDictation },
      { label: t('收起录入窗口'), click: () => editorWindow?.hide() },

      { label: t('暂停所有任务'), click: pauseAll },
      { label: t('退出'), click: () => app.quit() }
    ]));
    refreshMenu();
    tray.on('click',openMain);
    tray.on('double-click',openMain);
    if(process.env.TALK_STARTUP_TRACE)startup.mark('tray-active',{bounds:tray.getBounds?.()});
    globalShortcut.register('Control+Alt+Escape', () => { pauseAll(); window.webContents.send('emergency-stop'); window.show(); });
    backend.engine.on('event', e => {
      if(e.stale)return;
      if(e.kind==='control'){driver.frames.delete(e.taskId);if(['resume','revise'].includes(e.action))driver.failures.delete(e.taskId);}
      if(['result','failed','question','stopped','desktop_interference'].includes(e.kind)){driver.frames.delete(e.taskId);}
    });
    if (process.env.VWA_UI_CAPTURE) setTimeout(async () => {
      try{const surface=window;
      const image = await surface.webContents.capturePage();
      require('node:fs').writeFileSync(process.env.VWA_UI_CAPTURE, image.toPNG());startup.mark('screenshot-ready',{surface:surface===window?'workspace':'editor',visible:surface.isVisible(),workspaceVisible:window.isVisible(),microphoneStarted:editorWindow?.capturing===true});
      if(process.env.TALK_STARTUP_AUTO_QUIT==='1')void Promise.resolve(driver.environmentReady).then(()=>app.quit());
      }catch(error){console.warn('Preview capture: '+error.message);}
    }, 2500);
  }).catch(e => { startup.mark('startup-error',{errorType:e.name,code:e.code||null});dialog.showErrorBox(t('启动失败'), errorText(e.message)); app.exit(1); });
  app.on('before-quit', event => {
    if(closed)return;
    event.preventDefault();
    if(quitting)return;
    quitting=true;localSpeaker?.clear();health?.close();inputMonitor?.close();keywords?.stop();editorWindow?.dispose();globalShortcut.unregisterAll();
    Promise.resolve(backend?.close()).finally(()=>{closed=true;app.quit();});
  });
  app.on('window-all-closed', () => {});
}
