import {mergeMessage} from './message-state.js';
export function mountTaskComposer({input,choose,cancel,selectTarget}){
 const container=input.closest('.composer'),panel=document.createElement('section');panel.id='task-composer';panel.className='task-composer';panel.hidden=true;panel.setAttribute('aria-label','语音任务整理');
 const head=document.createElement('div'),title=document.createElement('strong'),status=document.createElement('span'),close=document.createElement('button');head.className='task-composer-head';title.textContent='整理这次任务';status.setAttribute('role','status');close.type='button';close.className='quiet';close.textContent='×';close.setAttribute('aria-label','取消本次任务整理');close.onclick=cancel;head.append(title,status,close);
 const heard=document.createElement('p'),answer=document.createElement('div'),options=document.createElement('div'),hint=document.createElement('small');heard.className='composer-heard';answer.className='composer-answer';options.className='composer-candidates';hint.className='composer-hint';panel.append(head,heard,answer,options,hint);input.before(panel);
 let active=false,proposal=null,texts=new Map();
 const labels={listening:'正在聆听',processing:'正在整理',question:'请补充',choosing:'请选择',connecting:'正在连接',submitting:'正在提交',error:'需要重试'};
 function open(){if(!active){texts.clear();heard.textContent='';answer.textContent='';options.replaceChildren();proposal=null;hint.textContent='这里只整理任务，选定后才进入聊天。';}active=true;panel.hidden=false;container.classList.add('composing-task');input.placeholder='补充要求，或说出颜色、编号；Ctrl+Enter 发送';}
 function reset(){title.textContent='整理这次任务';active=false;proposal=null;texts.clear();panel.hidden=true;container.classList.remove('composing-task');input.placeholder='发消息…';}
 return {get active(){return active;},open,reset,
  event(e){
   if(e.type==='revision_state'){if(['armed','choose'].includes(e.state)){reset();open();title.textContent=e.title?'修改任务：'+e.title:'选择要修改的任务';status.textContent=e.state==='choose'?'请选择任务':'正在聆听';hint.textContent='说出修改要求，说“好就这样”生成候选，再确认应用。';if(e.state==='choose')for(const t of e.candidates||[]){const b=document.createElement('button');b.type='button';b.className='composer-target';b.textContent=t.title;b.onclick=()=>selectTarget?.(t.id);options.append(b);}}else if(e.state==='candidate'){open();title.textContent='确认任务修改';}return;}

   if(e.type==='composer_state'){
    if(['submitted','cancelled'].includes(e.state)){input.value='';reset();return;}
    if(e.reset)reset();open();status.textContent=labels[e.state]||'整理任务';if(e.message)hint.textContent=e.message;if(e.state==='submitting')for(const b of options.querySelectorAll('button'))b.disabled=true;return;
   }
   if(e.type==='task_proposal'){open();proposal=e.proposal;const proposalId=proposal.id;status.textContent='请选择';options.replaceChildren();answer.textContent='';for(const v of proposal.options||[{id:'option-1',number:1,color:'红色',label:'确认这个任务',goal:proposal.goal}]){const button=document.createElement('button');button.type='button';button.className='composer-candidate';button.dataset.color={红色:'red',蓝色:'blue',绿色:'green'}[v.color]||'red';button.dataset.option=v.id;const name=document.createElement('strong'),goal=document.createElement('p');name.textContent=`${v.number} · ${v.color} · ${v.label}`;goal.textContent=v.goal;button.append(name,goal);button.onclick=()=>choose(proposalId,v.id);options.append(button);}hint.textContent=proposal.options?.length>1?'说出颜色、编号或候选名称，也可继续补充。':'说“确认选择”或“好就这样”即可提交，也可继续补充。';return;}
   if(e.type==='task_proposal_cleared'){proposal=null;options.replaceChildren();return;}
   if(e.type==='transcript'&&e.channel==='composer'){open();const id=e.id||e.role,message=mergeMessage(texts.get(id),{...e,id}),text=message.text;texts.set(id,message);if(texts.size>100)texts.delete(texts.keys().next().value);if(e.role==='user'){heard.textContent=text;status.textContent='正在整理';}else{answer.textContent=text;status.textContent='请补充';}return;}
   if(e.type==='clarification'&&e.channel==='composer'){open();answer.textContent=e.question;status.textContent='请补充';}
  },error(message,disable=false){if(active){status.textContent='暂时无法继续';hint.textContent=message;if(disable)for(const b of options.querySelectorAll('button'))b.disabled=true;}},
 };
}
