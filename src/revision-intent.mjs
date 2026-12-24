import {randomUUID} from 'node:crypto';
export function revisionPrefix(value,phrase='修改任务'){
  const text=String(value||'').trim();
  if(!phrase||!text.startsWith(phrase))return null;
  return text.slice(phrase.length).replace(/^[，,。:：\s]+/u,'').trim();
}
export class RevisionIntent {
  constructor(engine){this.engine=engine;this.choices=[];this.intent=null;}
  begin(taskId){
    this.intent=null;const all=this.engine.list().filter(t=>t.status!=='cancelled');
    const active=all.filter(t=>['running','queued','waiting','pausing','paused'].includes(t.status));
    const candidates=taskId?all.filter(t=>t.id===taskId):(active.length?active:all);
    if(taskId&&!candidates.length)throw Error('选中的任务不在当前聊天或已取消');
    this.choices=candidates.map(t=>({id:t.id,title:t.title,status:t.status,version:t.version}));
    if(!candidates.length)return {state:'empty',message:'本聊天没有可修改任务，请先创建任务。',candidates:[]};
    if(candidates.length!==1)return {state:'choose',message:'请选择要修改的任务',candidates:this.choices};
    return this.select(candidates[0].id);
  }
  select(id){
    const candidate=this.choices.find(t=>t.id===id);if(!candidate)throw Error('请从本次修改候选中选择任务');
    let task=this.engine.get(id);if(task.version!==candidate.version)throw Error('任务状态已变化，请重新选择修改目标');
    if(['running','queued','waiting'].includes(task.status))task=this.engine.control(id,'pause');
    this.intent={id:randomUUID(),taskId:id,version:task.version,title:task.title,utterances:new Map()};this.choices=[];
    return {state:'armed',taskId:id,version:task.version,title:task.title,message:'请说出修改要求，说完后停止采音'};
  }
  collect(id,text){
    if(!this.intent)throw Error('尚未确定要修改的任务');
    if(this.engine.get(this.intent.taskId).version!==this.intent.version)throw Error('目标任务版本已变化，请重新触发修改');
    if(typeof text!=='string'||text.length>16000)throw Error('修改要求过长');
    if(text.trim())this.intent.utterances.set(id,text.trim());
  }
  commit(){
    const intent=this.intent;if(!intent)return null;
    const text=[...intent.utterances.values()].join('\n').trim();
    if(!text)throw Error('没有听到修改内容，未应用修改，请重新说出要求');
    if(text.length>16000)throw Error('修改要求最多16000字符');
    if(this.engine.get(intent.taskId).version!==intent.version)throw Error('任务版本已变化，本次修改未应用，请重新选择');
    const task=this.engine.control(intent.taskId,'revise',text);this.intent=null;this.choices=[];
    return {state:'applied',taskId:task.id,version:task.version,title:task.title,text,sourceIds:[...intent.utterances.keys()],message:'新要求已应用到原任务，已发生的操作不会自动撤销。'};
  }
  cancel(){this.intent=null;this.choices=[];return {state:'cancelled',message:'修改已取消，原任务未自动恢复执行。'};}
  get active(){return Boolean(this.intent||this.choices.length);}
}
