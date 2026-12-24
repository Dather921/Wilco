import test from 'node:test';import assert from 'node:assert/strict';
import {voiceDisplay,permissionPresentation,receiptLabel} from '../../web/interaction-state.js';
import {safeLink,inlineTokens,markdownBlocks} from '../../web/rich-text.js';
import {fallbackFeedback,feedbackDecision} from '../../src/notification-policy.mjs';
test('input drain does not invent model completion and playback survives generation end',()=>{
 assert.match(voiceDisplay({connected:true,draining:true}).label,/采音/);
 assert.match(voiceDisplay({connected:true,draining:false}).label,/麦克风关闭/);
 assert.match(voiceDisplay({connected:true,draining:false,busy:true}).label,/生成/);
 assert.match(voiceDisplay({connected:true,busy:false,playback:'playing'}).label,/播报/);
 assert.match(voiceDisplay({connected:true,busy:true,progress:'回复等待超过30秒'}).label,/30秒/);
});
test('preauthorization source is explicit and does not change disabled driver availability',()=>{
 const state={permissionMode:'test-full',permissionSource:'chat',capabilities:{desktop:{allowed:true,available:true}}};assert.equal(permissionPresentation(state).inherited,true);assert.match(permissionPresentation(state).label,/本聊天测试预授权/);
 state.capabilities.desktop.available=false;assert.match(permissionPresentation(state).label,/驱动不可用/);assert.match(permissionPresentation(state).label,/本聊天/);
 assert.equal(permissionPresentation({permissionMode:'interactive'}).inherited,false);
});
test('receipt labels distinguish acceptance, stopping and unverified results',()=>{
 assert.match(receiptLabel({status:'queued'}),/尚未开始/);assert.match(receiptLabel({status:'pausing'}),/正在暂停/);assert.match(receiptLabel({status:'review'}),/待核对/);assert.match(receiptLabel({status:'cancelled'}),/不会自动撤销/);
 assert.match(receiptLabel({status:'running',version:2,lastControl:{action:'revise',version:2}}),/更新后的要求/);assert.equal(receiptLabel({status:'running',version:3,lastControl:{action:'revise',version:2}}),'执行中');
});
test('Markdown parser preserves HTML as text and accepts only public web protocols',()=>{
 for(const link of ['javascript:alert(1)','data:text/html,<script>','file:///C:/a','https://user:pass@a.test','\\\\host\\share','/api/stop'])assert.equal(safeLink(link),null);
 assert.equal(safeLink('https://example.com/a?q=1'),'https://example.com/a?q=1');
 const blocks=markdownBlocks('# 标题\n\n|A|B|\n|---|---|\n|1|2|\n\n```js\n<script>alert(1)</script>\n```\n<img src=x onerror=alert(1)>');assert.deepEqual(blocks.map(b=>b.type),['heading','table','code','paragraph']);assert.match(blocks[3].text,/onerror/);
 assert.equal(inlineTokens('[x](javascript:alert)').some(t=>t.type==='link'),false);assert.deepEqual(inlineTokens('**加粗** `code`').filter(t=>t.type!=='text').map(t=>t.type),['strong','code']);
});
test('result fallback does not read a code language as a result or turn review into verified completion',()=>{const text=fallbackFeedback({kind:'result'},{status:'review',result:'## Results\n\n|Name|State|\n|---|---|\n|a|ok|\n\n```js\nconsole.log(1)\n```'});assert.ok(!text.startsWith('js'));assert.ok(!text.includes('console.log'));assert.match(text,/结果已返回/);assert.ok(!text.includes('已经完成'));});

test('completion fallback extracts proxy conclusion before markdown separator and rejects details-only model summary',()=>{
 const n={id:'proxy',kind:'result'},t={status:'review',result:'## 代理服务检查结果\n### ✅ 代理服务运行状态：正常\n|服务|状态|\n|---|---|\n|Mihomo|运行|\n---\n### 总结\n代理服务 **运行正常**。Clash Verge 的 Mihomo 内核在 127.0.0.1:11020 活跃监听。'};
 const text=fallbackFeedback(n,t);assert.match(text,/^代理服务 运行正常。/);assert.ok(!text.includes('---'));assert.ok(text.length<=120);assert.equal((text.match(/。/g)||[]).length,2);
 assert.equal(feedbackDecision(JSON.stringify({decision:'notify',reasonCode:'result',evidenceIds:['proxy'],message:'完整回复在详情里。'}),n,t),null);
});
