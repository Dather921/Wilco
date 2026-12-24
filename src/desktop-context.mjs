// Model-facing view only. Raw tool evidence remains in tool_end records.
export function compactDesktopResult(value){
 if(!value||!Array.isArray(value.controls))return value;
 const {controls,...rest}=value;
 const rows=controls.filter(c=>!c.password&&(!c.offscreen||c.focused)).filter(c=>c.name||c.value||(c.allowedActions||c.actions)?.length).slice(0,100).map(c=>({id:c.id,name:c.name,...(c.parent?{parent:c.parent}:{}),...(c.toggleState?{toggleState:c.toggleState}:{}),...(c.selected!==null&&c.selected!==undefined?{selected:c.selected}:{}),type:c.type?.replace('ControlType.',''),...(c.value!==null&&c.value!==undefined?{value:c.value}:{}),actions:c.allowedActions||c.actions||[],...(c.enabled===false?{disabled:true}:{}),...(c.focused?{focused:true}:{})}));
 for(let i=0;i<rows.length;i++){const original=controls.find(c=>c.id===rows[i].id);if(original?.backgroundActions?.length)rows[i].backgroundActions=original.backgroundActions;}
 const keep={};for(const k of ['observation_id','title','process','window','pid','foreground','status','error','dispatchStatus','verification','actionPerformed','actionResult','recovery'])if(rest[k]!==undefined)keep[k]=rest[k];
 if(keep.actionResult?.control)keep.actionResult={...keep.actionResult,control:{id:keep.actionResult.control.id,value:keep.actionResult.control.value}};
 return {...keep,controls:rows,controlCount:controls.length,shownCount:rows.length,controlsOmitted:rows.length<controls.length,note:'actions lists supported actions; omitted controls may be queried with desktop_observe controls query. Old observations are not authorization.'};
}
export function pruneDesktopHistory(messages){
 let latest=-1;for(let i=0;i<messages.length;i++)if(messages[i].role==='toolResult'&&messages[i].toolName?.startsWith('desktop_'))latest=i;
 return messages.map((m,i)=>{if(m.role!=='toolResult'||!m.toolName?.startsWith('desktop_'))return m;return {...m,content:m.content.map(c=>{if(c.type!=='text')return c;try{const r=JSON.parse(c.text);if(i===latest)return {...c,text:JSON.stringify(compactDesktopResult(r))};if(!r.controls&&!r.observation_id)return c;return {...c,text:JSON.stringify({historical:true,action:r.actionPerformed,error:r.error,verification:r.verification,window:r.window,note:'Previous observation omitted; use the newest observation or observe again.'})};}catch{return c;}}).filter(c=>i===latest||c.type!=='image')};});
}
