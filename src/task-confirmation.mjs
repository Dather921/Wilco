import {randomUUID} from 'node:crypto';
const colors=['红色','蓝色','绿色'],numbers=['一','二','三'];
export function candidateOptions(operation){
 const choices=operation.options||[{label:'确认这个任务',goal:operation.goal}];
 if(!Array.isArray(choices)||!choices.length||choices.length>3)throw Error('候选数量须为1到3个');
 return choices.map((v,i)=>{if(!v||typeof v.goal!=='string'||!v.goal.trim()||v.goal.length>16000||typeof v.label!=='string'||!v.label.trim()||v.label.length>50)throw Error('候选名称或要求无效');return {id:'option-'+(i+1),number:i+1,color:colors[i],label:v.label.trim(),goal:v.goal.trim()};});
}
export function chooseCandidate(text,options){
 const value=String(text).trim().replace(/[。！!，,？?\s]+$/u,'');
 if(value.includes('确认选择')){const explicit=options.filter(v=>value.includes(v.color));return explicit.length===1?explicit[0]:options.length===1?options[0]:'ambiguous';}
 if(/^(确认执行|确认并执行|确认修改|确认选择|确认|就这个|选这个|好就这样)$/.test(value))return options.length===1?options[0]:'ambiguous';
 const matched=options.filter((v,i)=>[v.color,v.color.replace('色',''),`选${v.color}`,`选择${v.color}`,`选${v.color}的`,`选择${v.color}的`,`我选${v.color}`,`确认选择${v.color}`,`${v.color}那个`,String(i+1),numbers[i],`第${numbers[i]}个`,`第${i+1}个`,`选第${numbers[i]}个`,`选择第${numbers[i]}个`,v.label,`选择${v.label}`].includes(value));
 return matched.length===1?matched[0]:matched.length?'ambiguous':null;
}
export class TaskConfirmation {
 constructor({enabled,context,get,onProposal}){Object.assign(this,{enabled,context,get,onProposal});this.pending=null;this.applying=false;this.epoch=0;}
 require(operation){
  if(!this.enabled())return;
  if(this.applying){if(operation.operation===this.applying.operation&&operation.goal===this.applying.goal&&operation.taskId===this.applying.taskId&&operation.sourceId===this.confirmingSource){this.assertGrant();return;}throw Error('另一个确认请求正在提交，请等待或重新说明');}
  if(this.pending?.sourceId===operation.sourceId&&this.pending.goal===operation.goal&&this.pending.taskId===operation.taskId)throw Object.assign(Error('任务候选正在等待用户明确确认'),{code:'TASK_CONFIRMATION_REQUIRED'});
  const version=operation.taskId?this.get(operation.taskId).version:null;
  const candidate={id:randomUUID(),...operation,options:candidateOptions(operation),version,context:this.context()};
  this.pending=candidate;this.onProposal(candidate);
  throw Object.assign(Error('已展示任务候选，等待用户下一条消息明确确认。'),{code:'TASK_CONFIRMATION_REQUIRED'});
 }
 async input(text,sourceId,apply){
  if(this.applying)this.clear();
  const previous=this.pending;if(!previous)return null;
  if(/^(取消|取消修改|算了|不用了|取消任务候选|取消选择|取消本次|先不执行)[。！!\s]*$/.test(text)){this.clear();return {state:'cancelled'};}
  const choice=chooseCandidate(text,previous.options);
  if(choice==='ambiguous')return {state:'choose',message:'请说出颜色、编号或完整候选名称。'};
  if(!choice){this.pending=null;return null;}
  const p={...previous,goal:choice.goal,selected:choice};
  this.pending=null;
  if(p.sourceId===sourceId||p.context!==this.context()||p.taskId&&this.get(p.taskId).version!==p.version)throw Error('任务候选已过期，请重新说明并确认');
  const epoch=++this.epoch;this.applying=p;this.confirmingSource=sourceId;
  const guard=()=>{if(this.epoch!==epoch||this.applying!==p||p.context!==this.context()||p.taskId&&this.get(p.taskId).version!==p.version)throw Error('确认已过期或取消，旧请求未提交');};
  this.assertGrant=guard;
  try{guard();return {state:'applied',sourceId:p.sourceId,task:await apply(p,guard)};}
  finally{if(this.applying===p){this.applying=false;this.confirmingSource=null;this.assertGrant=null;}}
 }
 clear(){this.epoch++;this.pending=null;this.applying=false;this.confirmingSource=null;this.assertGrant=null;}
}
