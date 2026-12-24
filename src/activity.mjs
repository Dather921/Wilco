const labels={desktop_observe:'观察目标',desktop_wait:'等待界面就绪',desktop_verify:'核验结果',desktop_action:'操作桌面',read_file:'读取文件',write_file:'写入文件',run_command:'执行命令',web_fetch:'读取网页'};
export function safeTarget(value){return String(value||'').replace(/(?:https?:\/\/)[^\s]+/g,'网页').replace(/(?:[A-Za-z]:[\\/]|\\\\)[^\n]*/g,s=>s.split(/[\\/]/).filter(Boolean).at(-1)||'文件').replace(/[\r\n\t]/g,' ').slice(0,70);}
export function activityFor(task,kind,body={}){
 const previous=task.activity?.version===task.version?task.activity:null;
 const base={taskId:task.id,version:task.version,title:safeTarget(task.title),target:previous?.target||'',phase:previous?.phase||'正在定位目标',verification:previous?.verification||null};
 if(kind==='control')return {...base,phase:body.action==='pause'?'正在暂停':body.action==='cancel'?'正在取消':body.action==='revise'?'正在接续新要求':'准备继续执行',terminal:false};
 if(kind==='started'||kind==='executor_loading')return {...base,phase:'正在准备执行',terminal:false};
 if(kind==='adapter_queue_status')return {...base,phase:body.phase||'等待Codex桌面接续',terminal:false};
 if(kind==='adapter_turn')return {...base,phase:'Codex正在处理',terminal:false};
 if(kind==='adapter_native_item')return {...base,phase:body.stage==='completed'?'Codex正在整理下一步':({commandExecution:'Codex正在执行命令',fileChange:'Codex正在修改文件',webSearch:'Codex正在检索',mcpToolCall:'Codex正在调用工具'})[body.item?.type]||'Codex正在处理',terminal:false};
 if(kind==='stopped'&&task.status==='queued'&&task.desired==='run')return {...base,phase:'正在接续新要求',terminal:false};
 if(kind==='tool_start'){
  let a=body.arguments||{};try{if(typeof a==='string')a=JSON.parse(a);}catch{a={};}
  const action={type:'正在输入',key:'正在发送快捷键',control_set_value:'正在修改控件',control_focus:'正在定位输入位置',focus_window:'正在切换目标窗口',control_invoke:'正在调用控件',click:'正在点击',scroll:'正在滚动'}[a.action];
  return {...base,target:a.path?safeTarget(a.path):a.url?'网页':a.window&&a.window!==previous?.window?'正在定位目标':base.target,phase:action||labels[body.name]||'执行工具',callId:body.callId};
 }
 if(kind==='tool_end'){
  const r=body.result||{},c=r.controls?.find(c=>c.focused),label=r.targetLabel||c?.name||r.title||r.process;
  return {...base,target:label?safeTarget(label):base.target,window:r.window||base.window,phase:r.error?(r.dispatchStatus==='unknown'?'操作结果未知 · 正在核查':'操作未完成'):r.verification?.status==='passed'?'指定条件已核验':body.name==='desktop_action'?'操作已返回 · 结果待核验':body.name==='desktop_verify'?'结果待核验':labels[body.name]||'整理下一步',verification:r.verification||base.verification};
 }
 if(kind==='model_request')return {...base,phase:'正在规划下一步'};
 if(kind==='question')return {...base,phase:'等待你的回答'};
 if(['result','failed','stopped','step_limit','recovered','desktop_interference'].includes(kind))return {...base,phase:kind==='result'?'结果已返回 · 待核对':kind==='failed'?'执行遇到问题':kind==='desktop_interference'?'检测到用户接管 · 已暂停':task.status==='cancelled'?'已取消':'已暂停',terminal:kind!=='desktop_interference'};
 return previous;
}
