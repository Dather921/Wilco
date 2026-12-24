import test from 'node:test';import assert from 'node:assert/strict';
import {createRequire} from 'node:module';const require=createRequire(import.meta.url);
const {EditorWindow}=require('../../desktop/voice-editor.cjs');
function fixture(call){
  const delivery=Object.create(EditorWindow.prototype),doc={id:'doc',version:2,status:'finalized',incomplete:false,processing:false,text:'正文'};
  Object.assign(delivery,{backend:{sessions:{activeId:'main'},editors:new Map([['main',{view:()=>doc}]]),engine:{active:null}},
    driver:{inspectCall:call},receipts:new Map(),binding:{id:'one',chatId:'main',value:{window:'123',id:'field'}}});
  return {delivery,doc};
}
test('L1 unknown delivery is not repeated even after rebinding the same field',async()=>{
  let calls=0;const {delivery}=fixture(async()=>{calls++;throw Error('receipt lost');});
  await assert.rejects(delivery.insert(2),/未知/);
  delivery.binding={...delivery.binding,id:'new-binding'};
  const receipt=await delivery.insert(2);assert.equal(calls,1);assert.equal(receipt.dispatchStatus,'unknown');
});
test('L1 stale target failure can be retried, but unfinalized and cross-chat manuscripts cannot write',async()=>{
  let calls=0;const {delivery,doc}=fixture(async()=>{calls++;throw Object.assign(Error('focus changed'),{dispatchStatus:'not_dispatched'});});
  await assert.rejects(delivery.insert(2),/focus/);assert.equal(delivery.receipts.size,0);
  doc.incomplete=true;await assert.rejects(delivery.insert(2),/完成/);assert.equal(calls,1);
  doc.incomplete=false;delivery.binding.chatId='other';await assert.rejects(delivery.insert(2),/目标/);assert.equal(calls,1);
});
