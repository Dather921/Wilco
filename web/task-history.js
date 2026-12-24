import {t, language, errorText, bindLabels} from './i18n.js';
import {renderRichText,inlineTokens} from './rich-text.js';

const labels={idle:'未开始',capturing:'录入中',draining:'正在完成',finalized:'已结束',interrupted:'录入中断',queued:'排队中',starting:'正在启动',running:'执行中',waiting:'等待回答',pausing:'正在停止',paused:'已暂停',cancelled:'已取消',cancelling:'正在取消',review:'已返回结果',completed:'已返回结果',succeeded:'已核对',failed:'执行失败',blocked:'需要检查'};
const stamp=value=>value?new Date(value).toLocaleString(language,{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):t('时间未知');
const el=(tag,text,className)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node;};
export function mountTaskHistory({api,openEditor,openTask,onMode=()=>{}}){
  const rail=el('nav',undefined,'app-navigation');rail.setAttribute('aria-label',t('主导航'));rail.id='app-navigation';
  const tasksButton=el('button',t('任务')),recordsButton=el('button',t('录入记录')),settingsButton=el('button',t('设置'));
  const icons={tasks:'<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V2h6v2M9 10h6m-6 5h6"/>',records:'<path d="M4 10v4m4-8v12m4-15v18m4-15v12m4-8v4"/>',settings:'<path d="M9.321 5.533L10.188 5.239L10.437 3.137L13.563 3.137L13.812 5.239L14.679 5.533L15.500 5.938L17.162 4.628L19.372 6.838L18.062 8.500L18.467 9.321L18.761 10.188L20.863 10.437L20.863 13.563L18.761 13.812L18.467 14.679L18.062 15.500L19.372 17.162L17.162 19.372L15.500 18.062L14.679 18.467L13.812 18.761L13.563 20.863L10.437 20.863L10.188 18.761L9.321 18.467L8.500 18.062L6.838 19.372L4.628 17.162L5.938 15.500L5.533 14.679L5.239 13.812L3.137 13.563L3.137 10.437L5.239 10.188L5.533 9.321L5.938 8.500L4.628 6.838L6.838 4.628L8.500 5.938Z"/><circle cx="12" cy="12" r="3"/>',toggle:'<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/>'};
  const decorate=(node,key,label)=>{node.textContent='';node.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+icons[key]+'</svg>';node.append(el('span',label,'navigation-label'));node.title=label;node.setAttribute('aria-label',label);};
  decorate(tasksButton,'tasks',t('任务'));decorate(recordsButton,'records',t('录入记录'));decorate(settingsButton,'settings',t('设置'));
  const toggle=el('button');toggle.id='navigation-toggle';decorate(toggle,'toggle',t('展开导航'));toggle.setAttribute('aria-expanded','false');toggle.setAttribute('aria-controls','app-navigation');
  toggle.onclick=()=>{const expanded=document.body.classList.toggle('navigation-expanded');toggle.setAttribute('aria-expanded',String(expanded));toggle.title=expanded?t('收起导航'):t('展开导航');toggle.setAttribute('aria-label',toggle.title);toggle.querySelector('.navigation-label').textContent=toggle.title;};
  tasksButton.id='task-history-btn';recordsButton.id='history-recordings';settingsButton.id='navigation-settings';rail.append(toggle,tasksButton,recordsButton,settingsButton);document.querySelector('.layout').before(rail);
  const root=el('section');root.id='task-history';
  root.innerHTML=`<header class="history-heading"><h1 id="library-title">任务</h1><button id="history-record">开始录入</button></header>
<div class="history-tools"><input id="history-search" type="search" aria-label="搜索任务或录入" placeholder="搜索任务或结果"><select id="history-status" aria-label="任务状态"><option value="all">全部任务</option><option value="attention">待处理</option><option value="active">进行中</option><option value="done">已结束</option></select><label class="record-date" hidden>从<input id="records-from" type="date"></label><label class="record-date" hidden>至<input id="records-to" type="date"></label><span id="history-count" class="sr-only" role="status"></span></div>
<p id="history-error" role="alert" hidden></p><div class="history-content"><aside class="history-list-panel"><div id="history-list" aria-label="记录列表"></div><div class="history-pages"><button id="history-previous" hidden>上一页</button><button id="history-more" hidden>下一页</button></div></aside><article id="history-detail"><p class="history-placeholder">选择任务，查看进展和结果。</p></article></div>`;
  bindLabels(root);
  document.querySelector('.layout').before(root);const $=id=>root.querySelector('#'+id);
  let mode='tasks',selected=null,offset=0,next=null,listEpoch=0,detailEpoch=0,timer,refreshing=false,signature='',currentDetail=null,executionChoice=null;
  const states={tasks:{selected:null,q:'',status:'all',offset:0,scroll:0},recordings:{selected:null,q:'',offset:0,from:'',to:'',scroll:0}};
  const drafts=new Map();
  const error=text=>{$('history-error').hidden=!text;$('history-error').textContent=text||'';};
  const safe=fn=>async(...args)=>{try{await fn(...args);}catch(cause){error(errorText(cause.message));}};
  function button(parent,text,fn,className){const node=el('button',text,className);node.type='button';node.onclick=safe(async()=>{node.disabled=true;try{await fn();}finally{if(node.isConnected)node.disabled=false;}});parent.append(node);return node;}
  function section(parent,title,text,rich=false){const box=el('section'),heading=el('h3',title),body=el('div');if(rich)renderRichText(body,text);else body.textContent=text;box.append(heading,body);box.className=title===t('等待你处理')?'task-attention':[t('结果'),t('这条执行的结果'),t('之前返回的结果')].includes(title)?'task-result':'detail-section';parent.append(box);return box;}
  function remember(){if(!states[mode])return;Object.assign(states[mode],{selected,q:$('history-search').value,status:$('history-status').value,offset,from:$('records-from').value,to:$('records-to').value,scroll:$('history-list').parentElement.scrollTop});}
  function navigate(page,id,writeHash=true){
    remember();const previousPage=mode;mode=page;document.body.classList.toggle('history-mode',true);document.body.dataset.page=page;root.hidden=false;
    for(const dialog of [document.getElementById('task-dialog')])if(dialog?.open)dialog.close();
    tasksButton.setAttribute('aria-current',page==='tasks'?'page':'false');recordsButton.setAttribute('aria-current',page==='recordings'?'page':'false');
    document.querySelector('.brand small').textContent=t('语音工作助手');onMode(true);
    root.dataset.view='list';detailEpoch++;listEpoch++;signature='';executionChoice=null;currentDetail=null;delete $('history-detail').dataset.record;if(previousPage!==page){$('history-list').replaceChildren();delete $('history-list').dataset.signature;}
    if(states[page]){const state=states[page];selected=id||state.selected;offset=id?0:state.offset;
      $('history-search').value=id?'':state.q;$('history-status').value=id?'all':state.status||'all';$('records-from').value=state.from||'';$('records-to').value=state.to||'';
      $('library-title').textContent=page==='tasks'?t('任务'):t('录入记录');
      $('history-search').placeholder=page==='tasks'?t('搜索任务或结果'):t('搜索文稿或原话');$('history-status').hidden=true;
      for(const date of root.querySelectorAll('.record-date'))date.hidden=page!=='recordings';
      $('history-list').parentElement.scrollTop=state.scroll;
      $('history-detail').replaceChildren(el('p',page==='tasks'?t('选择任务，查看进展和结果。'):t('选择录入，查看文稿、原话和相关任务。'),'history-placeholder'));
      void refresh();
    }
    if(writeHash)history.replaceState(null,'','#'+page+(id?'/'+encodeURIComponent(id):''));
  }
  function route(){const [page,id]=location.hash.slice(1).split('/');navigate(['tasks','recordings'].includes(page)?page:'tasks',id?decodeURIComponent(id):undefined,false);}
  function select(id){$('history-detail').parentElement.scrollTop=0;selected=id;executionChoice=null;signature='';history.replaceState(null,'','#'+mode+'/'+encodeURIComponent(id));void detail();renderSelection();}
  function renderSelection(){for(const node of $('history-list').children)node.setAttribute('aria-pressed',String(node.dataset.historyId===selected));}
  async function refresh(){
    const page=mode,request=++listEpoch;
    const query=new URLSearchParams({q:$('history-search').value,status:$('history-status').value,offset:String(offset),from:$('records-from').value,to:$('records-to').value});
    try{const data=await api('/api/library/'+page+'?'+query);if(request!==listEpoch||page!==mode)return;error('');next=data.next;
      $('history-count').textContent=data.total+(page==='tasks'?t(' 项任务'):t(' 次录入'));$('history-more').hidden=next===null;$('history-previous').hidden=offset===0;
      const list=$('history-list'),key=JSON.stringify(data.items);if(list.dataset.signature!==key){const scroll=list.parentElement.scrollTop;list.dataset.signature=key;list.replaceChildren();
        if(!data.items.length){const empty=el('div',undefined,'library-empty');empty.innerHTML='<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="11" y="8" width="26" height="32" rx="5"/><path d="M18 19h12m-12 8h8"/></svg>';empty.append(el('h2',$('history-search').value?t('没有匹配的记录'):page==='tasks'?t('暂无任务'):t('暂无录入记录')));list.append(empty);}
        for(const item of data.items){const node=el('button',undefined,'history-item');node.dataset.historyId=item.id;
          node.append(el('strong',item.title),el('span',t(labels[item.status])||item.status,'history-state '+item.status),el('time',stamp(item.started||item.createdAt),'history-time'));
          node.onclick=()=>select(item.id);list.append(node);}
        list.parentElement.scrollTop=scroll;
      }
      root.classList.toggle('library-is-empty',!data.items.length&&!selected&&!$('history-search').value&&!$('records-from').value&&!$('records-to').value);
      if(!selected)root.dataset.view='list';
      renderSelection();if(selected)await detail();
    }catch(cause){if(request===listEpoch)error(errorText(cause.message));}
  }
  async function detail(){
    if(!selected)return;const id=selected,page=mode,request=++detailEpoch,query=executionChoice?'?execution='+encodeURIComponent(executionChoice):'';
    try{const data=await api('/api/library/'+page+'/'+encodeURIComponent(id)+query);if(request!==detailEpoch||page!==mode||id!==selected)return;
      const key=JSON.stringify(data);if(key===signature)return;signature=key;currentDetail=data;if(page==='tasks'&&data.record.id!==selected){selected=data.record.id;history.replaceState(null,'','#tasks/'+encodeURIComponent(selected));renderSelection();}
      const article=$('history-detail'),scroll=article.parentElement.scrollTop,focused=article.contains(document.activeElement)?document.activeElement.id:null,selection=document.activeElement?.selectionStart;
      for(const field of article.querySelectorAll('textarea'))drafts.set(field.dataset.draft,field.value);
      article.replaceChildren();article.dataset.record=selected;root.dataset.view='detail';button(article,t('← 返回列表'),()=>{selected=null;signature='';root.dataset.view='list';history.replaceState(null,'','#'+page);article.replaceChildren(el('p',t('选择一条记录查看详情。'),'history-placeholder'));delete article.dataset.record;renderSelection();},'detail-back');
      if(page==='recordings')renderRecording(article,data);else renderTask(article,data);
      article.parentElement.scrollTop=scroll;if(focused){const field=document.getElementById(focused);field?.focus({preventScroll:true});if(field?.setSelectionRange&&Number.isInteger(selection))field.setSelectionRange(selection,selection);}
    }catch(cause){if(request===detailEpoch)error(errorText(cause.message));}
  }
  function field(parent,id,key,placeholder){const node=el('textarea');node.id=id;node.dataset.draft=key;node.placeholder=placeholder;node.setAttribute('aria-label',placeholder);node.value=drafts.get(key)||'';node.oninput=()=>drafts.set(key,node.value);parent.append(node);return node;}
  function renderTask(article,{record,execution,activeSession}){
    article.append(el('small',(t(labels[record.status])||record.status)+' · '+stamp(record.createdAt),'history-meta'),el('h2',record.title));
    article.dataset.status=record.status;
    if(execution){
      const codexMode=execution.adapterState?.mode||execution.configSnapshot?.codexMode;
      article.append(el('p',t('执行器：')+(execution.agentBackend==='codex'?`Codex（${codexMode==='managed'?t('Wilco托管工具'):t('原生工具')}）`:'Pi'),'history-meta'));
      if(execution.plan?.length){const plan=el('section'),active=['running','waiting','queued','starting'].includes(execution.status);plan.append(el('h3',active?t('当前计划'):t('计划记录')));for(const item of execution.plan)plan.append(el('p',(({completed:'✓ ',inProgress:active?t('正在进行 · '):t('结束时未更新 · '),pending:t('尚未标记完成 · ')})[item.status]||'')+item.step));article.append(plan);}
    }
    if(record.pending)section(article,t('等待你处理'),record.pending.question||t('请补充任务需要的信息'));
    section(article,executionChoice?t('这条执行的结果'):t('结果'),(executionChoice?execution?.result:record.result)||record.note||t(record.phase?.label)||(record.status==='queued'?t('任务正在排队。'):t('尚未返回结果。')),true);if(!executionChoice&&record.previousResult)section(article,t('之前返回的结果'),record.previousResult,true);
    const actions=el('div',undefined,'task-inline-actions');article.append(actions);
    if(execution?.agentBackend==='codex'&&execution.adapterState?.threadId)button(actions,t('在 Codex 中打开'),()=>api('/api/library/tasks/'+record.id+'/open?execution='+execution.id,{target:'codex'}),'open-codex-button');
    const desktopControlled=['submitting','queued','running'].includes(execution?.adapterState?.desktopQueue?.status);
    if(desktopControlled)section(article,t('Codex桌面接续'),t('正在原聊天中继续，Wilco同步结果。权限和审批沿用该聊天的桌面设置；暂停、取消或修改请在Codex中处理。'));
    if(execution&&record.sessionId===activeSession){
      const control=async(action,text)=>{await api('/api/tasks/'+execution.id+'/control',{action,text,version:execution.version});signature='';await refresh();};
      if(execution.pending){const pending=execution.pending;
        if(pending.kind==='approval'){button(actions,t('允许本次操作'),()=>answer(true));button(actions,t('拒绝'),()=>answer(false));}
        else {const input=field(actions,'library-answer',execution.id+':'+pending.id,t('回答这个问题'));button(actions,t('提交回答'),()=>answer(false,input.value));}
        async function answer(allowed,value=''){await api('/api/tasks/'+execution.id+'/answer',{questionId:pending.id,value,allowed});drafts.delete(execution.id+':'+pending.id);signature='';await refresh();}
      }
      if(!desktopControlled&&['running','queued','waiting','starting','pausing'].includes(execution.status))button(actions,t('暂停'),()=>control('pause'));
      if(['paused','failed'].includes(execution.status))button(actions,t('继续'),()=>control('resume'));
      if(!desktopControlled&&['running','queued','waiting','starting','paused','pausing'].includes(execution.status))button(actions,t('取消任务'),()=>control('cancel'));
      if(execution.status==='review')button(actions,t('标记已核对'),()=>control('accept'));
      if(!desktopControlled&&!['cancelled','succeeded'].includes(execution.status)){const more=el('details'),summary=el('summary',t('补充或修改要求'));more.append(summary);const input=field(more,'library-revision',execution.id+':revise',t('补充要求，沿用这项任务'));button(more,t('提交补充'),async()=>{if(!input.value.trim())throw Error(t('请填写补充要求'));await control('revise',input.value);drafts.delete(execution.id+':revise');});actions.append(more);}
    }else if(execution){section(article,t('在其他上下文中'),t('当前为只读查看，不影响正在录入或执行的任务。进入所属上下文处理会停止当前上下文的录入和任务运行。'));
      button(actions,t('进入所属上下文处理'),async()=>{if(!confirm(t('进入这项任务的上下文？当前上下文的录入和任务运行将停止，已有记录会保留。')))return;
        await openTask(record);navigate('tasks',record.id);});}
    if(record.sessionId===activeSession&&!['running','queued','waiting','starting','pausing','cancelling'].includes(record.status))button(actions,t('删除记录'),async()=>{if(!confirm(t('从Wilco列表删除这项任务记录？项目文件和Codex聊天会保留。')))return;await api('/api/library/tasks/'+record.id+'/remove',{confirmed:true});navigate('tasks');},'remove-task-record');
    if(record.sources?.length){const sources=el('section');sources.append(el('h3',t('来源录入')));for(const source of record.sources)button(sources,t('查看来源文稿与原话'),()=>navigate('recordings',source.documentId));article.append(sources);}
    const requirements=el('details');requirements.append(el('summary',t('任务要求与执行记录')));
    for(const item of record.executions||[]){const row=el('section');row.append(el('p',stamp(item.createdAt)+' · '+(t(labels[item.status])||item.status)),el('p',item.request));
      if(item.executionId)button(row,t('查看这条执行'),()=>{executionChoice=item.executionId;signature='';void detail();});requirements.append(row);}article.append(requirements);
    if(execution){
      const files=el('section');files.id='library-files';files.append(el('h3',t('文件')));article.append(files);
      void api('/api/library/tasks/'+record.id+'/artifacts?execution='+execution.id).then(data=>{if(!files.isConnected)return;
        if(!data.artifacts.length)files.hidden=true;
        for(const a of data.artifacts){const row=el('div',undefined,'library-file');row.append(el('span',a.path));button(row,t('复制路径'),()=>(window.desktopHost?.copyText?.(a.location||a.path)??navigator.clipboard.writeText(a.location||a.path)));
          const base='/api/library/tasks/'+record.id+'/artifacts/'+a.id,query='?execution='+execution.id;
          const link=el('a',t('下载'));link.href=base+query;link.download=a.name;row.append(link);button(row,t('定位'),()=>api(base+'/reveal'+query,{}));if(window.desktopHost?.copyText&&a.operation==='已写入并核验')button(row,t('保存到桌面'),async()=>{
            await api(base+'/desktop'+query,{});
            row.querySelector('.desktop-saved')?.remove();
            row.append(el('span',t('已保存到桌面'),'desktop-saved'));
          });files.append(row);}
      }).catch(cause=>{if(files.isConnected)files.append(el('p',errorText(cause.message)));});
    }
    const heading=el('header',undefined,'task-detail-heading');
    for(const node of [...article.children])if(node.tagName==='H2'||node.matches('small.history-meta')||node.matches('p.history-meta')&&node.textContent.startsWith(t('执行器')))heading.append(node);
    article.prepend(heading);const back=article.querySelector('.detail-back');if(back)article.prepend(back);
    const result=article.querySelector('.task-result'),attention=article.querySelector('.task-attention');
    if(attention){heading.after(attention);attention.after(actions);actions.after(result);}else{heading.after(actions);actions.after(result);}
    const request=section(article,t('任务要求'),record.request||record.executions?.[0]?.request||record.title);request.classList.add('task-requirements');result?.after(request);const revision=actions.querySelector('details');if(revision)request.after(revision);
  }
  function renderRecording(article,data){
    const header=el('header',undefined,'task-detail-heading');header.append(el('small',(t(labels[data.status])||data.status)+(data.started?' · '+stamp(data.started):''),'history-meta'),el('h2',data.text?t('录入文稿'):t('未形成文稿')));article.append(header);
    if(data.text)section(article,t('文稿'),data.text).classList.add('recording-document');
    const actions=el('div',undefined,'task-inline-actions');article.append(actions);
    if(data.text){button(actions,t('复制文稿'),()=>(window.desktopHost?.copyText?.(data.text)??navigator.clipboard.writeText(data.text)));button(actions,t('从这份文稿继续'),async()=>{await api('/api/library/recordings/'+data.id+'/continue',{});await openEditor();});}
    else button(actions,t('重新开始录入'),openEditor);
    if(data.continuedFrom)button(actions,t('查看原始文稿'),()=>navigate('recordings',data.continuedFrom));
    if(data.segments.length||data.feedback?.length){const raw=el('details');raw.open=true;raw.append(el('summary',t('原话与处理')));
      if(data.legacy)raw.append(el('p',t('旧版本未完整保存原话，以下仅展示已有内容。'),'history-meta'));
      const names={append:t('正文'),edit:t('修改'),answer:t('对话回答'),dispatch:t('任务'),actions:t('混合处理'),question:t('需要补充'),noop:t('控制或问候'),wait:t('等待续句'),received:t('原始转写')};
      for(const segment of data.segments){const row=el('section');row.append(el('small',names[segment.outcome]||segment.outcome||t('原话')),el('p',segment.text));raw.append(row);}
      for(const feedback of data.feedback||[])section(raw,t('助手反馈'),feedback.text);article.append(raw);
    }
    if(data.tasks.length){const tasks=el('section');tasks.append(el('h3',t('关联任务 · ')+data.tasks.length));for(const task of data.tasks)button(tasks,task.title+' · '+(t(labels[task.status])||task.status),()=>navigate('tasks',task.id));article.append(tasks);}
  }
  tasksButton.onclick=()=>navigate('tasks');recordsButton.onclick=()=>navigate('recordings');settingsButton.onclick=()=>document.dispatchEvent(new Event('talk-settings-open'));
  $('history-record').onclick=safe(openEditor);
  if(window.desktopHost?.showTaskHistory){const show=button($('history-record').parentElement,t('悬浮窗模式'),()=>window.desktopHost.showTaskHistory(),'quiet');show.id='show-task-history';$('history-record').before(show);}
  document.addEventListener('wilco-language',()=>{
    rail.setAttribute('aria-label',t('主导航'));
    decorate(tasksButton,'tasks',t('任务'));
    decorate(recordsButton,'records',t('录入记录'));
    decorate(settingsButton,'settings',t('设置'));
    decorate(toggle,'toggle',document.body.classList.contains('navigation-expanded')?t('收起导航'):t('展开导航'));
    if($('show-task-history'))$('show-task-history').textContent=t('悬浮窗模式');
    document.querySelector('.brand small').textContent=t('语音工作助手');
    $('library-title').textContent=mode==='tasks'?t('任务'):t('录入记录');
    $('history-search').placeholder=mode==='tasks'?t('搜索任务或结果'):t('搜索文稿或原话');
    if(!selected)$('history-detail').replaceChildren(el('p',mode==='tasks'?t('选择任务，查看进展和结果。'):t('选择录入，查看文稿、原话和相关任务。'),'history-placeholder'));
    delete $('history-list').dataset.signature;
    signature='';
    void refresh();
  });
  window.addEventListener('hashchange',route);window.desktopHost?.onTaskHistory?.(request=>{if(request?.page==='settings')document.dispatchEvent(new Event('talk-settings-open'));else navigate(request?.page==='recordings'?'recordings':'tasks',request?.id);});
  // Other contexts do not emit their full data to the active chat's SSE stream.
  const poll=setInterval(()=>{if(!document.hidden&&!refreshing){refreshing=true;refresh().finally(()=>{refreshing=false;});}},2500);
  window.addEventListener('beforeunload',()=>clearInterval(poll));route();
  return {show:id=>navigate('tasks',id),refresh:()=>{clearTimeout(timer);timer=setTimeout(()=>void refresh(),200);}};
}
