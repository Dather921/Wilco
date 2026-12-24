import test from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {readUiHealth} from '../../src/ui-health-log.mjs';
const {WatchdogState}=createRequire(import.meta.url)('../../src/ui-watchdog.cjs');
const fixture=()=>{let now=0;const rows=[],watch=new WatchdogState({now:()=>now,record:r=>rows.push(r)});watch.register('editor','voice-editor',{traceId:'trace'});watch.update('editor',{visible:true});return {watch,rows,step:ms=>{now=ms;}};};
test('renderer stalls independently while main remains alive, then reports actual recovery duration',()=>{
 const {watch,rows,step}=fixture();watch.beat('editor');step(3500);watch.main();watch.tick();step(5500);watch.main();watch.tick();step(6100);watch.main();watch.beat('editor');watch.tick();
 assert.deepEqual(rows.map(r=>r.kind),['renderer_suspect','renderer_stalled','recovered']);assert.equal(rows.at(-1).durationMs,6100);assert.equal(rows[1].surface,'voice-editor');assert.equal(rows[1].traceId,'trace');
});
test('main stalls while direct renderer heartbeats continue; hidden and removed pages do not alarm',()=>{
 const {watch,rows,step}=fixture();for(const ms of [1000,2000,3000,4000,5500]){step(ms);watch.beat('editor');watch.tick();}
 assert.ok(rows.some(r=>r.kind==='main_stalled'));assert.ok(!rows.some(r=>r.kind==='renderer_stalled'));
 watch.update('editor',{visible:false});step(9500);watch.main();watch.tick();watch.remove('editor');step(15000);watch.main();watch.tick();assert.ok(!rows.some(r=>r.kind==='renderer_stalled'));
});
test('suspension of the observer is recorded separately instead of inventing a page freeze',()=>{
 const {watch,rows,step}=fixture();step(60000);watch.tick();assert.equal(rows[0].kind,'observer_gap');assert.ok(!rows.some(r=>r.kind.endsWith('stalled')));
});
test('a responsive native window that is moving is not classified as a deadlock during its modal move loop',()=>{
 const {watch,rows,step}=fixture();watch.native('editor',{valid:true,responsive:true,x:100,y:100});step(3500);watch.native('editor',{valid:true,responsive:true,x:120,y:100});watch.tick();
 assert.ok(rows.some(r=>r.kind==='native_move_pause'));assert.ok(!rows.some(r=>r.kind.endsWith('stalled')||r.kind.endsWith('suspect')));
});
test('drag incident needs pointer movement inside an actual drag region and unchanged window bounds',()=>{
 const {watch,rows}=fixture();watch.beat('editor',{dragRegions:[{x:0,y:0,width:200,height:20}],manuscript:'never store this'});
 watch.native('editor',{valid:true,responsive:true,x:100,y:100,leftDown:true,mouseX:10,mouseY:50});watch.native('editor',{valid:true,responsive:true,x:100,y:100,leftDown:true,mouseX:50,mouseY:50});assert.equal(rows.length,0);
 watch.native('editor',{valid:true,responsive:true,x:100,y:100,leftDown:true,mouseX:10,mouseY:10});watch.native('editor',{valid:true,responsive:true,x:100,y:100,leftDown:true,mouseX:40,mouseY:10});
 assert.equal(rows.filter(r=>r.kind==='drag_no_move').length,1);assert.ok(!JSON.stringify(rows).includes('never store'));assert.ok(!JSON.stringify(rows).includes('mouseX'));
 watch.native('editor',{valid:true,responsive:false,x:100,y:100,leftDown:false,mouseX:-1,mouseY:-1,elapsedMs:100});assert.ok(rows.some(r=>r.kind==='native_unresponsive'));
 watch.native('editor',{valid:true,responsive:true,x:100,y:100,leftDown:false});assert.equal(rows.at(-1).kind,'native_recovered');
});
test('bounded independent log reads correlate only the authorized trace and strip content',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'talk-health-')),file=path.join(dir,'health.jsonl');t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 await fs.writeFile(file,'x'.repeat(70000)+'\n'+Array.from({length:250},(_,i)=>JSON.stringify({time:i,traceId:i%2?'other':'mine',kind:'renderer_stalled',surface:'voice-editor',durationMs:5000,manuscript:'private',apiKey:'private'})).join('\n'));
 const rows=await readUiHealth(file,'mine');assert.ok(rows.length>0&&rows.length<=200);assert.ok(rows.every(r=>r.time%2===0));assert.ok(!JSON.stringify(rows).includes('private'));await fs.rm(file);assert.deepEqual(await readUiHealth(file,'mine'),[]);
});
