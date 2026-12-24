// Run the packaged main process with real offscreen BrowserWindows. Replace
// visibility, shortcuts and tray presentation so the user's desktop stays put.
const electron=require('electron'),Module=require('node:module'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {app}=electron,source=path.resolve(__dirname,'../..'),root=process.env.VWA_EDITOR_TEST_ROOT||source;
if(root!==source)Object.defineProperty(app,'isPackaged',{value:true});
const directory=path.join(source,'artifacts','library-lifecycle-'+Date.now());fs.mkdirSync(directory,{recursive:true});
app.setPath('userData',path.join(directory,'profile'));process.env.VWA_CONFIG_DIR=path.join(directory,'config');fs.mkdirSync(process.env.VWA_CONFIG_DIR,{recursive:true});
fs.writeFileSync(path.join(process.env.VWA_CONFIG_DIR,'app-settings.json'),JSON.stringify({workspace:directory,uiLanguage:'zh-CN',setupComplete:true,keywordEnabled:false,speakerIsolation:false}));
process.argv.push('--workspace');const windows=[],menus=[];
class QuietWindow extends electron.BrowserWindow{
 constructor(options){super({...options,show:false,webPreferences:{...options.webPreferences,offscreen:true}});this.fixtureVisible=false;this.fixtureWidth=options.width;windows.push(this);}
 show(){this.fixtureVisible=true;}showInactive(){this.fixtureVisible=true;}hide(){this.fixtureVisible=false;}isVisible(){return this.fixtureVisible;}focus(){}
}
let trayTitle;
class QuietTray{setToolTip(title){trayTitle=title;}setContextMenu(menu){menus.push(menu);}on(){}destroy(){}}
const report={passed:false,scope:'Packaged production main and preload with real offscreen windows; visibility/tray/shortcuts substituted. No user activation, microphone or tasks.'};
const facade={...electron,BrowserWindow:QuietWindow,Tray:QuietTray,globalShortcut:{register:()=>true,unregisterAll(){}},Notification:{isSupported:()=>false},dialog:{...electron.dialog,showErrorBox:(_title,message)=>{report.startupError=message;}}};
const load=Module._load;Module._load=function(id,...args){return id==='electron'?facade:load.call(this,id,...args);};
require(path.join(root,'desktop/main.cjs'));
const wait=async predicate=>{const until=Date.now()+30000;while(!await predicate()){if(Date.now()>until)throw Error('Lifecycle deadline');await new Promise(r=>setTimeout(r,50));}};
app.whenReady().then(async()=>{
 await wait(()=>windows.some(win=>win.fixtureWidth===1280&&win.webContents.getURL().startsWith('http'))&&menus.length>=2);
 assert.ok(menus[0].items.some(item=>['退出','Quit'].includes(item.label)));
 const main=windows.find(win=>win.fixtureWidth===1280),js=code=>main.webContents.executeJavaScript(code);
 await wait(()=>js("Boolean(document.querySelector('.app-navigation'))"));
 if(root!==source){assert.equal(await js("typeof window.desktopHost.devClearRecords"),'undefined');assert.equal(await js("Boolean(document.querySelector('#dev-clear-records'))"),false);report.developmentPurgeAbsent=true;}
 assert.equal(await js("Boolean(document.getElementById('onboarding')||document.getElementById('history-guide'))"),false);
 await js("document.getElementById('navigation-settings').click()");
 await wait(()=>js("document.querySelector('#settings-dialog').open"));
 const {productName}=require(path.join(root,'package.json'));
 assert.equal(trayTitle,productName);
 assert.equal(await js("document.title"),productName);
 assert.equal(await js("document.querySelector('.setup-wordmark').textContent.trim()"),productName);
 report.productName=productName;
 assert.equal(await js("typeof window.desktopHost.speechDiagnostics"),'undefined');
 assert.equal(await js("document.querySelectorAll('input[name=asr]').length"),2);
 assert.equal(await js("document.querySelectorAll('input[name=tts]').length"),3);
 assert.equal(await js("document.body.innerText.includes('SSH')"),false);
 assert.ok(!windows.some(win=>win.fixtureWidth===136));
 assert.equal(await js("document.getElementById('codex-approval').value"),'auto-review');
 for(const [language,heading,quit] of [['en','Tasks','Quit'],['zh-CN','任务','退出']]){
   await js("var select=document.querySelector('#ui-language');select.value='"+language+"';select.dispatchEvent(new Event('change'));true");
   await wait(()=>js("document.documentElement.lang==='"+language+"'&&!document.querySelector('#ui-language').disabled"));
   assert.equal(await js("document.querySelector('#library-title').textContent"),heading);
   assert.ok(menus.at(-1).items.some(entry=>entry.label===quit));
 }
 await js("document.querySelector('#close-settings').click()");
 report.publicSetup=true;
 assert.equal(main.isVisible(),true);
 await js("window.desktopHost.windowControl('close')");assert.equal(main.isDestroyed(),false);assert.equal(main.isVisible(),false);
 const menu=menus.at(-1);assert.ok(menu.items.some(item=>item.label==='任务'));assert.ok(menu.items.some(item=>item.label==='录入记录'));assert.ok(menu.items.some(item=>item.label==='设置'));
 menu.items.find(item=>item.label==='录入记录').click();await wait(()=>js("document.body.dataset.page==='recordings'"));assert.equal(main.isVisible(),true);
 await js("window.desktopHost.windowControl('close')");
 menu.items.find(item=>item.label==='设置').click();await wait(()=>js("document.querySelector('#settings-dialog').open"));
 assert.equal(await js("typeof window.desktopHost.showTaskHistory"),'function');assert.equal(await js("Boolean(document.querySelector('#show-task-history'))"),true);
 await js("document.querySelector('#settings-dialog').close();document.querySelector('#show-task-history').click()");await wait(()=>windows.some(w=>w.webContents.getURL().endsWith('/task-feedback.html')&&w.isVisible()));
 const floating=windows.find(w=>w.webContents.getURL().endsWith('/task-feedback.html'));await floating.webContents.executeJavaScript("window.taskFeedback.hide()");assert.equal(floating.isVisible(),false);
 menu.items.find(item=>item.label==='悬浮窗模式').click();await wait(()=>floating.isVisible());assert.equal(main.isVisible(),false);report.homeAndTrayReopenTaskPanel=true;
 assert.equal(report.startupError,undefined);report.closeHidesWithoutWidget=true;report.trayNavigation=true;report.passed=true;
}).catch(error=>{report.error=error.stack;}).finally(()=>{fs.writeFileSync(path.join(directory,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({directory,...report}));// This fixture checks hide/tray behavior, not asynchronous process shutdown.
app.exit(report.passed?0:1);});
