import test from 'node:test';import assert from 'node:assert/strict';import {executionMetrics} from '../../src/execution-metrics.mjs';
test('metrics retain unknown timings and do not infer benchmark success from returned task',()=>{
 const m=executionMetrics({id:'t',version:2,status:'review',permissions:{mode:'test-full'}},[{kind:'model_request'},{kind:'model_response',elapsedMs:200},{kind:'tool_end',name:'desktop_action',result:{error:'failed'}},{kind:'tool_end',name:'desktop_observe',elapsedMs:15,result:{}}]);
 assert.equal(m.outcome,'unscored');assert.equal(m.modelMeasuredMs,200);assert.equal(m.toolMeasuredMs,15);assert.equal(m.toolGroups.desktop_action.unmeasuredCalls,1);assert.equal(m.failures.length,1);
});
test('Codex metrics leave internal model timing unknown and retain exposed usage',()=>{
 const m=executionMetrics({id:'c',version:1,agentBackend:'codex',configSnapshot:{model:'unrelated-pi'}},[{kind:'adapter_turn'},{kind:'adapter_ready',model:'actual-codex'},{kind:'adapter_usage',usage:{total:{totalTokens:210}}}]);
 assert.equal(m.modelCalls,null);assert.equal(m.modelMeasuredMs,null);assert.equal(m.modelTimingObservable,false);assert.equal(m.model,'actual-codex');assert.equal(m.adapterTurns,1);assert.equal(m.adapterUsage.total.totalTokens,210);
});
