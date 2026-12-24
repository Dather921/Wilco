export function notificationFor(task,kind,source={}) {
  const version=task.version??0,questionId=task.pending?.id;
  const id=`notice-${task.id}-${version}-${kind}-${questionId||''}`;
  const speech=kind==='question'?'这项工作需要你的确认，请查看对话中的问题。':kind==='result'?'结果已返回，可以在对话中查看完整结果。':kind==='failed'?'这项工作遇到了问题，请查看错误详情。':kind==='accepted'?'任务已提交，进展会显示在对话中。':'任务已暂停或停止，请查看当前状态。';
  return {id,taskId:task.id,version,questionId,kind,sourceId:source?.sourceId,output:source?.output||'text',speech};
}
export function notificationValid(notice,task){
  if(!task||task.version!==notice.version&&!(task.version===undefined&&notice.version===0))return false;
  if(notice.kind==='question')return task.status==='waiting'&&task.pending?.id===notice.questionId;
  if(notice.kind==='result')return ['review','succeeded'].includes(task.status);
  if(notice.kind==='milestone')return task.status==='running';
  if(notice.kind==='accepted')return ['queued','running'].includes(task.status);
  if(notice.kind==='failed')return task.status==='failed';
  return ['paused','cancelled'].includes(task.status);
}
export function feedbackMessage(notice,task){return {
  type:'transcript',operation:'snapshot',id:notice.id,role:'assistant',source:'task',time:Date.now(),
  taskId:task.id,taskVersion:notice.version,sourceId:notice.sourceId,noticeKind:notice.kind,questionId:notice.questionId,
  text:notice.kind==='result'?task.result:notice.kind==='question'?task.pending?.question:notice.kind==='failed'?task.note:notice.speech,
};}
export function feedbackOutput(preference,sourceOutput){return preference==='never'?'text':preference==='always'?'audio':sourceOutput;}
export function safeSpokenFeedback(text,expected){return text.trim()===expected.trim()&&[...text].length<=120;}
