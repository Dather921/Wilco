const labels={ready:'可用',partial:'部分来源可用',stale:'已过期，需重新核实',unavailable:'读取不可用'};
const sourceLabels={'start-menu':'当前用户开始菜单','uninstall-user':'当前用户软件登记','uninstall-machine':'系统软件登记','uninstall-machine-32':'系统 32 位软件登记'};
export function machineStatus(snapshot,now=Date.now()) {
  if(!snapshot)return '正在读取';
  if(snapshot.expiresAt&&Date.parse(snapshot.expiresAt)<=now&&snapshot.status!=='unavailable')return labels.stale;
  return labels[snapshot.status]||'状态未知';
}
export function mountMachineContext({api,settingsPanel,configPanel}) {
  const element=(tag,text,className)=>{const e=document.createElement(tag);if(text)e.textContent=text;if(className)e.className=className;return e;};
  const panel=element('section',null,'machine-settings-content');panel.id='machine-context-panel';settingsPanel.append(panel);
  const head=element('div',null,'machine-heading'),title=element('h2','这台电脑'),badge=element('span',null,'badge');
  const refresh=element('button','刷新');refresh.id='machine-refresh';head.append(title,badge,refresh);
  const system=element('p',null,'machine-system'),updated=element('p',null,'settings-note'),error=element('p',null,'machine-error');error.setAttribute('role','status');error.hidden=true;
  const searchRow=element('form',null,'machine-search'),search=element('input'),find=element('button','查询');search.type='search';search.placeholder='搜索应用名称';search.setAttribute('aria-label','搜索登记应用');search.maxLength=240;find.type='submit';searchRow.append(search,find);
  const count=element('small',null,'settings-note'),apps=element('div',null,'machine-apps');
  const sources=element('details',null,'machine-sources'),sourceTitle=element('summary','采集来源'),sourceList=element('ul'),note=element('p','登记信息可能遗漏便携软件；应用存在、可以启动和任务已完成需要分别核实。','settings-note');sources.open=true;sources.append(sourceTitle,sourceList,note);
  panel.append(head,system,updated,error,searchRow,count,apps,sources);
  const supplied=element('details',null,'machine-supplied'),suppliedTitle=element('summary','本轮机器上下文'),suppliedText=element('pre');supplied.id='machine-supplied';supplied.open=true;supplied.append(suppliedTitle,suppliedText);configPanel.append(supplied);
  let current=null,request=0,loading=false,failure='';
  function render(){
    badge.textContent=loading?'读取中…':failure?'读取失败':machineStatus(current);refresh.disabled=find.disabled=loading;
    const s=current?.system||{};system.textContent=[s.name||s.platform,s.displayVersion,s.build?'Build '+s.build:s.release,s.architecture,s.uiLanguage,s.timeZone].filter(Boolean).join(' · ');
    updated.textContent=current?.observedAt?'更新于 '+new Date(current.observedAt).toLocaleString('zh-CN'):'尚无采集记录';
    error.hidden=!failure&&!current?.appsError;error.textContent=failure||current?.appsError||'';
    count.textContent=current?`${current.totalMatches??0} 条匹配登记${current.truncated?' · 仅显示前 '+current.apps.length+' 条':''}`:'';
    apps.replaceChildren(...(current?.apps||[]).map(a=>{const row=element('div',null,'machine-app-row');row.append(element('span',a.name),element('small',a.version||''));return row;}));
    if(current&&!current.apps?.length)apps.append(element('p',current.status==='unavailable'?'暂时无法读取应用登记。':'未找到匹配登记；不代表软件未安装。','settings-note'));
    sourceList.replaceChildren(...(current?.sources||[]).map(s=>element('li',`${sourceLabels[s.id]||s.id}：${s.status==='ready'?s.count+' 条'+(s.truncated?'（已截断）':''):'读取失败'}`)));
  }
  async function load(force=false){const id=++request;loading=true;failure='';render();try{const value=await api('/api/machine-context?query='+encodeURIComponent(search.value.trim())+(force?'&refresh=1':''));if(id!==request)return;current=value;}catch(e){if(id!==request)return;failure='读取失败，已有信息仅作线索。'+e.message;}finally{if(id===request){loading=false;render();}}}
  refresh.onclick=()=>void load(true);searchRow.onsubmit=e=>{e.preventDefault();void load();};
  document.addEventListener('talk-machine-open',()=>void load());render();
  return {refresh:()=>load(),update(_task,detailTask){suppliedText.textContent=detailTask?.machineContext?JSON.stringify(detailTask.machineContext,null,2):'本轮没有机器上下文记录。';}};
}
