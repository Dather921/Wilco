// Controlled model response for protocol/UI tests, never a production fallback.
export function editorToolReply(action){
  const names={append:'append_document',edit:'edit_document',dispatch:'remember_task',question:'ask_clarification',clarification_resolved:'resolve_clarification',answer:'answer_user',wait:'wait_for_more',noop:'ignore_control'};
  return {role:'assistant',content:null,finish_reason:'tool_calls',tool_calls:(action.kind==='actions'?action.actions:[action]).map((a,i)=>{
    const args=a.kind==='dispatch'?{constraints:[],...a.intent,text:a.text||a.intent.requirements,...(a.candidateId?{candidateId:a.candidateId}:{})}:a.kind==='edit'?{patches:a.patches}:a.kind==='question'?{question:a.question}:a.kind==='clarification_resolved'?{questionId:a.questionId,reason:a.reason}:['append','answer'].includes(a.kind)?{text:a.text}:a.kind==='wait'&&a.text?{text:a.text}:{};
    return {id:'controlled-'+i,type:'function',function:{name:names[a.kind],arguments:JSON.stringify(args)}};
  })};
}
