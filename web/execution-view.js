const names={list_files:'查看目录',read_file:'读取文件',write_file:'写入文件',run_command:'执行命令',web_fetch:'读取网页',desktop_observe:'观察屏幕',desktop_action:'操作桌面',desktop_wait:'等待界面',desktop_verify:'核验指定条件',load_skill:'读取技能',ask_user:'询问信息'};
const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function mergeEvents(previous,page){return [...new Map([...previous,...page].map(e=>[e.seq,e])).values()].sort((a,b)=>a.seq-b.seq);}
export function executionView(events,result=''){
 const rows=mergeEvents([],events),items=[];let tools=null;
 for(const e of rows){
  if(['tool_start','tool_end'].includes(e.kind)){
   if(!tools){tools={kind:'tools',id:'tools-'+e.seq,calls:[]};items.push(tools);}
   let call=tools.calls.find(c=>e.callId&&c.id===e.callId);if(!call){call={id:e.callId||'event-'+e.seq,name:e.name,events:[]};tools.calls.push(call);}call.name||=e.name;call.events.push(e);
  }else if(e.kind==='assistant'&&e.message?.trim()){
   tools=null;items.push({kind:'text',id:'text-'+e.seq,message:e.message});
  }else if(['failed','question','cancelled','paused','desktop_interference'].includes(e.kind)){
   tools=null;items.push({kind:e.kind==='failed'?'error':'status',id:'event-'+e.seq,message:e.message||e.question||e.note||({paused:'执行已暂停',cancelled:'执行已取消',question:'等待补充信息',failed:'执行遇到问题'})[e.kind],event:e});
  }
 }
 const latestIndex=items.findLastIndex(i=>i.kind==='text');let latest=result?{message:result}:latestIndex>=0?items[latestIndex]:null;
 if(latestIndex>=0&&(!result||items[latestIndex].message.trim()===result.trim()))items.splice(latestIndex,1);
 return {latest,items};
}
const format=value=>typeof value==='string'?value:JSON.stringify(value,null,2);
function callHtml(call){
 const start=call.events.find(e=>e.kind==='tool_start'),end=call.events.find(e=>e.kind==='tool_end');let args=start?.arguments;
 try{args=JSON.parse(args);}catch{}
 const target=end?.result?.targetLabel||end?.result?.title||end?.result?.process||args?.path||args?.title||args?.window||'';const failed=Boolean(end?.error||end?.result?.error||end?.result?.isError||end?.result?.exitCode);
 const label=names[call.name]||call.name||'工具调用';
 const r=end?.result||{},v=r.verification;
 const verification=v?`${v.status==='passed'?'指定条件已核验':v.status==='unknown'?'核验结果未知':'业务结果待核验'} · ${v.scope}`:end?'未提供独立核验记录':'等待工具返回';
 const dispatch=r.dispatchStatus==='unknown'?'副作用未知 · 先检查实际结果，不重复提交':r.dispatchStatus==='returned'?'操作已返回':end?'工具已返回':'正在执行';

 return `<details class="execution-call" data-expand="${escape(call.id)}"><summary><span>${escape(label)}</span><span class="execution-target">${escape(target)}</span><small>${failed?'未完成':dispatch}</small></summary><p>${escape(args?.purpose||names[call.name]||'执行工具')}</p><p class="execution-verification">${escape(verification)}</p>${r.recovery?`<p>${escape(r.recovery)}</p>`:''}${failed?'<p class="execution-error">操作失败，请查看返回信息。</p>':''}<details><summary>参数与返回证据</summary>${args!==undefined?`<h4>输入</h4><pre>${escape(format(args))}</pre>`:''}${end?`<h4>返回</h4><pre>${escape(format(end.result??end.error??end))}</pre>`:''}</details>${end?.result?.screenshot?`<img src="/api/screenshots/${escape(end.result.screenshot)}" alt="操作后的屏幕截图">`:''}<details class="execution-raw"><summary>原始记录</summary><pre>${escape(JSON.stringify(call.events,null,2))}</pre></details></details>`;
}
export function executionHtml(view){return view.items.map(item=>{
 if(item.kind==='text')return `<details class="execution-text" data-expand="${item.id}"><summary>此前说明 <span>${escape(item.message.split('\n')[0].slice(0,90))}</span></summary><div class="execution-prose">${escape(item.message)}</div></details>`;
 if(item.kind==='tools'){const counts=new Map();let failures=0;for(const c of item.calls){const label=names[c.name]||c.name||'工具';counts.set(label,(counts.get(label)||0)+1);if(c.events.some(e=>e.error||e.result?.error||e.result?.isError||e.result?.exitCode))failures++;}return `<details class="execution-group" data-expand="${item.id}"><summary>${item.calls.length} 次工具调用 <span>${escape([...counts].map(([name,n])=>name+' '+n+' 次').join(' · '))}</span>${failures?`<strong class="execution-error">${failures} 项失败</strong>`:''}</summary>${item.calls.map(callHtml).join('')}</details>`;}
 return `<div class="execution-${item.kind}" role="${item.kind==='error'?'alert':'status'}">${escape(item.message)}</div>`;
 }).join('');}
