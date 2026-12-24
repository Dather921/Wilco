export function executionMetrics(task,events,{truncated=false}={}){
  const models=events.filter(e=>e.kind==='model_response');
  const tools=events.filter(e=>e.kind==='tool_end');
  const backend=task.agentBackend||task.configSnapshot?.agentBackend||'pi',codex=backend==='codex';
  const sum=rows=>rows.reduce((n,e)=>n+(Number.isFinite(e.elapsedMs)?e.elapsedMs:0),0);
  const toolGroups={};for(const e of tools){const g=toolGroups[e.name]||={calls:0,errors:0,measuredMs:0,unmeasuredCalls:0};g.calls++;if(e.result?.error)g.errors++;if(Number.isFinite(e.elapsedMs))g.measuredMs+=e.elapsedMs;else g.unmeasuredCalls++;}
  return {format:1,taskId:task.id,taskVersion:task.version,status:task.status,phase:task.phase||null,
    backend,model:codex?(events.findLast(e=>e.kind==='adapter_ready')?.model||task.configSnapshot?.codexModel||null):(task.configSnapshot?.model||null),permissionMode:task.permissions?.mode||null,
    modelTimingObservable:!codex,adapterTurns:events.filter(e=>e.kind==='adapter_turn').length,
    adapterUsage:events.findLast(e=>e.kind==='adapter_usage')?.usage||null,
    condition:'unlabelled',outcome:'unscored',note:'任务返回不等于实验通过；请独立核验最终结果后判分。阶段耗时来自单进程单调计时；旧记录缺失不计为零耗时。',
    eventCount:events.length,truncated,executionMeasuredMs:events.some(e=>e.kind==='execution_timing')?sum(events.filter(e=>e.kind==='execution_timing')):null,runs:events.filter(e=>e.kind==='execution_timing').map(e=>({version:e.runVersion,elapsedMs:e.elapsedMs})),modelCalls:codex?null:events.filter(e=>e.kind==='model_request').length,
    modelMeasuredMs:codex?null:sum(models),modelResponsesMeasured:codex?null:models.filter(e=>Number.isFinite(e.elapsedMs)).length,
    toolCalls:tools.length,toolMeasuredMs:sum(tools),toolGroups,
    approvalOrQuestionCount:events.filter(e=>e.kind==='question').length,
    failures:tools.filter(e=>e.result?.error).map(e=>({step:e.step,name:e.name,error:String(e.result.error).slice(0,500)})),
    createdAt:task.createdAt,updatedAt:task.updatedAt};
}
