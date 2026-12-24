const fs=require('node:fs/promises'),path=require('node:path'),{spawn}=require('node:child_process');
const {registeredCodexDirectory}=require('../src/codex-install.cjs');
// Canonical local-thread link documented by Codex. Never creates a new thread.
function codexThreadLink(threadId){
  if(typeof threadId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(threadId))throw Error('Codex线程编号无效');
  return 'codex://threads/'+threadId;
}
async function desktopExecutable(directory){
  // The registered package manifest is authoritative. Current Codex packages
  // launch ChatGPT.exe; Codex.exe may be a different, obsolete app shell.
  try{
    const manifest=await fs.readFile(path.join(directory,'AppxManifest.xml'),'utf8');
    const applications=manifest.match(/<Application\b[^>]*>/gu)||[];
    for(const entry of applications){
      if(!/\bId=["']App["']/u.test(entry))continue;
      const relative=/\bExecutable=["']([^"']+)["']/u.exec(entry)?.[1];
      if(!relative)continue;const file=path.resolve(directory,relative);
      if(!file.startsWith(path.resolve(directory)+path.sep))throw Error('Invalid desktop manifest path');
      await fs.access(file);return file;
    }
  }catch{}
  return null;
}
async function findCodexDesktop(){
  const registered=await registeredCodexDirectory();
  return registered ? desktopExecutable(registered) : null;
}
async function openCodexApp(shell,{findDesktop=findCodexDesktop,spawnProcess=spawn}={}){
  try{
    const executable=await findDesktop();
    if(executable)await new Promise((resolve,reject)=>{const child=spawnProcess(executable,[],{windowsHide:true,detached:true,stdio:'ignore'});child.once('error',reject);child.once('spawn',()=>{child.unref();resolve();});});
    else await shell.openExternal('codex://');
    return {requested:true,application:'codex',message:'已请求打开Codex应用。'};
  }catch{throw Error('无法打开Codex应用，请确认已安装桌面版；没有创建工作任务。');}
}
async function openAgentThread({threadId,backend},shell,{findDesktop=findCodexDesktop,spawnProcess=spawn}={}){
  if(backend!=='codex')throw Error('当前Agent没有原生任务窗口');
  const url=codexThreadLink(threadId);
  try{
    const executable=await findDesktop();
    if(executable)await new Promise((resolve,reject)=>{const child=spawnProcess(executable,[url],{windowsHide:true,detached:true,stdio:'ignore'});child.once('error',reject);child.once('spawn',()=>{child.unref();resolve();});});
    else await shell.openExternal(url);
    return {requested:true,url,message:'已请求在Codex打开此任务；若未显示，可在任务详情重试。'};
  }
  catch{throw Error('无法打开Codex任务，请确认已安装Codex Desktop并注册codex链接；原任务仍会继续。');}
}
module.exports={codexThreadLink,findCodexDesktop,desktopExecutable,openAgentThread,openCodexApp};
