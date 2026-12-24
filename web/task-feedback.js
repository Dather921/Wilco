import {t, errorText} from './i18n.js';
import './renderer-health.js';
import {renderRichText} from './rich-text.js';
import {AudioPlayer} from './audio-player.js';
import {resolveDevice} from './audio-devices.js';
import {ApprovalCapture} from './approval-capture.js';
const host=window.taskFeedback,$=id=>document.getElementById(id);let context,player,setup,speaking,lastUpdate,diagnostics=false;
const approvalCapture=new ApprovalCapture(text=>{const el=$('approval-status');el.hidden=false;el.textContent=text;});
const asked=new Set();let approvalTimer;
function voiceApproval(questionId){
 const task=lastUpdate?.tasks.find(t=>t.questionId===questionId&&t.kind==='approval'&&t.status==='waiting');
 if(!task||lastUpdate.suppressed||lastUpdate.mode!=='expanded'||lastUpdate.selectedId!==task.id||document.hidden)return;
 asked.add(questionId);while(asked.size>256)asked.delete(asked.values().next().value);
 void approvalCapture.start(task);
}
async function audioPlayer(){if(setup)return setup;setup=(async()=>{const settings=await fetch('/api/settings').then(r=>r.json());context=new AudioContext();player=new AudioPlayer(context,event=>{if(event.stage==='progress')void host?.audioState({responseId:event.responseId,state:'progress',samples:event.endedSamples});if(diagnostics)void host?.audioMetric?.({...event,responseId:event.responseId||speaking?.id});if(['complete','error'].includes(event.stage)){if(speaking?.id===event.responseId){const done=speaking;speaking=null;if(lastUpdate)render(lastUpdate);if(done.approval&&done.questionId&&!asked.has(done.questionId)){clearTimeout(approvalTimer);approvalTimer=setTimeout(()=>voiceApproval(done.questionId),400);}}void host?.audioState({responseId:event.responseId,state:event.stage==='complete'?'complete':'failed'});}});const devices=await navigator.mediaDevices.enumerateDevices(),sink=resolveDevice(devices,'audiooutput',settings.speakerId,settings.speakerLabel);if(sink!=='default'&&context.setSinkId)await context.setSinkId(sink);await context.resume();})();try{await setup;}catch(error){setup=null;throw error;}}
host?.onAudio(async event=>{try{diagnostics=event.diagnostics===true;await audioPlayer();if(event.type==='editor_audio_start'){speaking={id:event.responseId,title:event.taskTitle,text:event.speechText,questionId:event.questionId,approval:event.approval===true};if(lastUpdate)render(lastUpdate);}if(event.type==='editor_audio')player.receive(event);else if(event.type==='editor_audio_end')player.finish(event.responseId);else if(event.type==='editor_audio_cancel'){player.cancel(event.responseId);speaking=null;if(lastUpdate)render(lastUpdate);}}catch(error){if(diagnostics)void host?.audioMetric?.({responseId:event.responseId,stage:'error',reason:error.message,stack:error.stack});void host?.audioState({responseId:event.responseId,state:'failed'});}});
async function control(action,text){const id=lastUpdate?.selectedId;if(!id)return;try{$('error').textContent='';const task=lastUpdate.tasks.find(t=>t.id===id);approvalCapture.stop();await window.taskPanel.control(id,action,{value:text,questionId:task?.questionId});}catch(error){$('error').textContent=errorText(error.message);}}
function render(value){
 if(approvalCapture.questionId&&(value.suppressed||value.mode!=='expanded'||!value.tasks.some(t=>t.id===value.selectedId&&t.questionId===approvalCapture.questionId&&t.status==='waiting')))approvalCapture.stop();
 const previous=lastUpdate,nav=$('tasks'),detail=$('detail'),navLeft=nav.scrollLeft,detailTop=detail.scrollTop;lastUpdate=value;
 document.documentElement.dataset.mode=value.mode||'expanded';renderDock(value);const questions=value.tasks.filter(t=>t.status==='waiting').length;$('state').textContent=(value.activeCount?value.activeCount+t(' 项进行中'):t('任务记录'))+(questions?' · '+questions+t(' 项需要回答'):'')+(speaking?t(' · 正在播报'):'');nav.replaceChildren();
 for(const task of value.tasks){const row=document.createElement('button');row.className='task';row.title=task.title;row.setAttribute('aria-selected',String(task.id===value.selectedId));row.onclick=()=>void selectTask(task.id);for(const [className,text]of [['title',task.title],['phase',t(task.phase)]]){const el=document.createElement('div');el.className=className;el.textContent=text;row.append(el);}nav.append(row);}
 const task=value.tasks.find(t=>t.id===value.selectedId)||value.tasks[0];$('task-title').textContent=task?.title||t('暂无任务记录');$('phase').textContent=t(task?.phase)||'';
 $('approval-status').hidden=!(task?.kind==='approval'&&task.status==='waiting');
 const message=task?.question||task?.result||task?.note||task?.requirements||value.feedback?.text||'';
 const missingCodex=task?.status==='failed'&&/spawn codex(?:\.exe)? ENOENT/i.test(message);
 renderRichText($('message'),missingCodex?t('上次执行时未找到 Codex。请点“继续此任务”重新查找并启动。'):message===task?.title?'':message);
 if(task?.kind==='approval'&&task.status==='waiting'){const message=$('message');message.replaceChildren();const summary=document.createElement('p');summary.textContent=speaking?.questionId===task.questionId?speaking.text:t('此任务需要批准一项操作。是否批准？');const details=document.createElement('details');const label=document.createElement('summary');label.textContent=t('查看完整操作');const pre=document.createElement('pre');pre.textContent=task.question;details.append(label,pre);message.append(summary,details);}
 $('actions').replaceChildren();const add=(label,action)=>{const b=document.createElement('button');b.textContent=label;b.onclick=()=>void control(action);$('actions').append(b);};
 if(task?.kind==='approval'&&task.status==='waiting'){add(t('批准'),'approve');add(t('拒绝'),'deny');const mic=document.createElement('button');mic.textContent=t('语音回答');mic.onclick=()=>voiceApproval(task.questionId);$('actions').append(mic);const stop=document.createElement('button');stop.textContent=t('停止聆听');stop.onclick=()=>{approvalCapture.stop();$('approval-status').textContent=t('已停止聆听');};$('actions').append(stop);}
 if(task?.agentBackend==='codex'&&task.threadId)add(t('在 Codex 中打开'),'open_agent');
 if(task?.desktopControlled){const note=document.createElement('p');note.textContent=t('Codex桌面正在原聊天中接续；权限、审批及暂停取消请在Codex中处理。');$('actions').append(note);}
 if(task){if(['paused','blocked','failed','queued'].includes(task.status))add(t('继续此任务'),'resume');if(!task.desktopControlled&&['running','queued','waiting'].includes(task.status))add(t('暂停'),'pause');if(!task.desktopControlled&&['running','queued','waiting','paused','blocked'].includes(task.status))add(t('取消任务'),'cancel');}
 $('reply').hidden=!(task?.status==='waiting'&&task.question&&task.kind!=='approval');nav.scrollLeft=navLeft;if(previous?.selectedId!==value.selectedId||previous?.mode!==value.mode)nav.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});detail.scrollTop=previous?.selectedId===value.selectedId?detailTop:0;
}
host?.onUpdate(render);
document.addEventListener('wilco-language',()=>{if(lastUpdate)render(lastUpdate);});
$('reply').onsubmit=event=>{event.preventDefault();void control('answer',$('answer').value);$('answer').value='';};
let readingId;const pinReading=()=>{const id=lastUpdate?.selectedId;if(id&&readingId!==id){readingId=id;void window.taskPanel?.select(id);}};$('detail').addEventListener('wheel',pinReading,{passive:true});$('detail').addEventListener('pointerdown',pinReading);
function renderDock(value){
 const active=new Set(value.activeIds||value.tasks.filter(t=>['queued','starting','running','waiting','pausing'].includes(t.status)).map(t=>t.id));
 const tasks=value.tasks.filter(t=>active.has(t.id)),count=tasks.length;
 const latest=new Map();for(const task of value.tasks)if(!latest.has(task.taskId||task.id))latest.set(task.taskId||task.id,task);for(const task of tasks)latest.set(task.taskId||task.id,task);
 const records=[...latest.values()].sort((a,b)=>Number(active.has(b.id))-Number(active.has(a.id)));
 $('bubble').hidden=false;$('idle-mark').hidden=count>0;$('task-number').hidden=!count;$('task-number').textContent=count;
 $('bubble').setAttribute('aria-label',count?count+t(' 项任务进行中，查看任务情况'):t('Wilco · 查看任务'));
 $('bubble').title=count?count+t(' 项任务进行中'):'Wilco';
 $('peek-count').textContent=count?count+t(' 项任务进行中'):t('任务记录');
 const list=$('peek-list'),top=list.scrollTop;list.replaceChildren();
 for(const task of records){const button=document.createElement('button');button.className='peek-task';button.dataset.id=task.id;
 const title=document.createElement('strong');title.textContent=task.title;const phase=document.createElement('span');phase.textContent=t(task.phase);
 button.title=t('查看任务详情');button.append(title,phase);button.onclick=()=>void selectTask(task.id);list.append(button);}
 if(!records.length){const empty=document.createElement('p');empty.className='peek-empty';empty.textContent=t('暂无任务记录');list.append(empty);}
 list.scrollTop=top;
}
async function selectTask(id){try{$('peek-error').textContent='';await window.taskPanel.select(id);}catch(error){(lastUpdate?.mode==='peek'?$('peek-error'):$('error')).textContent=errorText(error.message);}}
async function openDockTask(){try{await host?.layout('peek');}catch(error){$('error').textContent=errorText(error.message);}}
let hoverTimer,leaveTimer;
$('compact-strip').addEventListener('mouseenter',()=>{clearTimeout(leaveTimer);if(lastUpdate?.mode==='compact'&&!drag&&!dockClickTimer)hoverTimer=setTimeout(()=>void host?.layout('peek'),250);});
document.documentElement.addEventListener('mouseenter',()=>clearTimeout(leaveTimer));
document.documentElement.addEventListener('mouseleave',()=>{clearTimeout(hoverTimer);if(lastUpdate?.mode==='peek')leaveTimer=setTimeout(()=>void host?.layout('compact'),350);});
function collapse(){
 clearTimeout(hoverTimer);
 clearTimeout(leaveTimer);
 clearTimeout(approvalTimer);
 clearDockClick();
 approvalCapture.stop();
 void host?.layout('compact');
}
$('peek-close').onclick=collapse;
$('dismiss').onclick=collapse;
$('peek-home').onclick=()=>void host?.home();
let drag,suppressDockClick=false,dockClickTimer,lastDockUp=0;
const bubble=$('compact-strip');
function clearDockClick(){clearTimeout(dockClickTimer);dockClickTimer=null;lastDockUp=0;}
bubble.onpointerdown=e=>{clearTimeout(hoverTimer);clearTimeout(leaveTimer);if(e.button!==0)return;drag={x:e.screenX,y:e.screenY,total:0,button:e.target.closest('button')};bubble.setPointerCapture(e.pointerId);};
bubble.onpointermove=e=>{if(!drag)return;const dx=e.screenX-drag.x,dy=e.screenY-drag.y;drag.total+=Math.abs(dx)+Math.abs(dy);drag.x=e.screenX;drag.y=e.screenY;if(drag.total>=5){clearDockClick();void host?.move(dx,dy);}};
bubble.onpointerup=()=>{
 if(drag&&drag.total<5&&drag.button){const now=performance.now();
  if(dockClickTimer&&now-lastDockUp<=550){clearDockClick();clearTimeout(hoverTimer);clearTimeout(leaveTimer);void host?.home();}
  else {clearDockClick();lastDockUp=now;dockClickTimer=setTimeout(()=>{dockClickTimer=null;lastDockUp=0;void openDockTask();},550);}
 }else clearDockClick();
 suppressDockClick=true;drag=null;
};
bubble.onpointercancel=()=>{clearDockClick();drag=null;};
bubble.onclick=e=>{if(suppressDockClick&&e.detail!==0){suppressDockClick=false;return;}if(e.detail===0&&e.target.closest('button'))void openDockTask();};
const taskTabs=$('tasks');
taskTabs.addEventListener('wheel',event=>{
 if(!event.deltaY||event.deltaX||event.ctrlKey||taskTabs.scrollWidth<=taskTabs.clientWidth)return;
 const step=event.deltaMode===1?24:event.deltaMode===2?taskTabs.clientWidth:1;
 taskTabs.scrollLeft+=event.deltaY*step;
 event.preventDefault();
},{passive:false});
window.addEventListener('keydown',event=>{
 if(event.key==='Escape'&&!event.isComposing)collapse();
});
window.addEventListener('beforeunload',()=>{
 clearDockClick();
 clearTimeout(hoverTimer);
 clearTimeout(leaveTimer);
 clearTimeout(approvalTimer);
 approvalCapture.stop();
 player?.dispose();
 void context?.close();
});

document.addEventListener('visibilitychange',()=>{if(document.hidden){clearTimeout(approvalTimer);approvalCapture.stop();}});
