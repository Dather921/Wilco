import test from 'node:test';import assert from 'node:assert/strict';import {TaskSpeechQueue,taskSpeechText} from '../../src/task-speech.mjs';
const wait=async p=>{const end=Date.now()+2000;while(!p()){if(Date.now()>end)throw Error('task speech deadline');await new Promise(r=>setTimeout(r,5));}};
const response=()=>new Response(Buffer.alloc(48),{headers:{'x-audio-sample-rate':'24000'}});

test('a summary over the spoken limit is rejected instead of being sent to TTS',async()=>{
 const text='测试电脑的两个磁盘共有两百GB空间，系统盘可用三十GB，资料盘可用五十GB。两块盘都能正常读取，当前没有出现空间不足的情况。测试网络中的文档服务器地址为192.0.2.25，浏览器可以正常访问，文件下载也已完成。';
 const records=[];const spoken=await taskSpeechText({text:'已完成只读核查，未修改任何文件。\n\n实际存储和网络数据。'},{next:async()=>({content:JSON.stringify({text})})},{record:r=>records.push(r)});
 assert.match(spoken,/任务页/);assert.ok(records.some(r=>r.stage==='fallback'&&r.error==='summary_invalid_or_over_90_characters'));assert.ok(!records.some(r=>r.stage==='accepted'));
});

test('speech summary strips dispatch context from the task label',async()=>{
 let supplied; await taskSpeechText({taskTitle:'写一个文件\n\n本轮最终文稿上下文：这里不应进入摘要\n\n已有上下文：更多内容',kind:'result',text:'已完成文件写入。'},{next:async messages=>{supplied=messages[1].content;return {content:'{\"text\":\"文件已写好。\"}'};}}); assert.ok(supplied.includes('写一个文件')); assert.ok(!supplied.includes('本轮最终文稿上下文')); assert.ok(!supplied.includes('这里不应进入摘要'));
});

test('playback timeout starts after synthesis and cancels a stuck player',async()=>{
 let release;const events=[],records=[];const queue=new TaskSpeechQueue({settings:()=>({ttsUrl:'http://fixture'}),send:e=>events.push(e),record:(_f,state)=>records.push(state),playbackTimeoutMs:25,fetchImpl:async()=>new Promise(r=>release=()=>r(response()))});
 try{queue.enqueue({id:'slow-generation',kind:'result',text:'实际结果'});await wait(()=>release);await new Promise(r=>setTimeout(r,55));assert.ok(!records.includes('playback_timeout'));release();await wait(()=>records.includes('playback_timeout'));assert.ok(events.some(e=>e.type==='editor_audio_cancel'));}finally{queue.close();}
});
test('several task results wait for actual playback acknowledgement and deduplicate',async()=>{
 const events=[],queue=new TaskSpeechQueue({settings:()=>({ttsUrl:'http://fixture'}),send:e=>events.push(e),fetchImpl:async()=>response()});
 try{for(const id of ['a','b','a'])queue.enqueue({id,taskId:id,kind:'result',text:'结果'+id});await wait(()=>events.some(e=>e.type==='editor_audio_end'));
 assert.deepEqual(events.filter(e=>e.type==='editor_audio_start').map(e=>e.responseId),['a:play:1']);queue.acknowledge('a:play:1','complete');await wait(()=>events.filter(e=>e.type==='editor_audio_end').length===2);assert.deepEqual(events.filter(e=>e.type==='editor_audio_start').map(e=>e.responseId),['a:play:1','b:play:1']);queue.acknowledge('b:play:1','complete');await wait(()=>!queue.processing);
 }finally{queue.close();}
});
test('new dictation pauses result speech and preserves both interrupted and queued results',async()=>{
 const events=[],queue=new TaskSpeechQueue({settings:()=>({ttsUrl:'http://fixture'}),send:e=>events.push(e),fetchImpl:async()=>response()});
 try{queue.enqueue({id:'a',taskId:'first',kind:'result',text:'第一个结果'});queue.enqueue({id:'b',taskId:'second',kind:'result',text:'第二个结果'});await wait(()=>events.some(e=>e.type==='editor_audio_end'));queue.setPaused(true);await wait(()=>!queue.processing);assert.deepEqual(queue.pending.map(e=>e.feedback.id),['a','b']);queue.setPaused(false);
 await wait(()=>events.filter(e=>e.type==='editor_audio_start').length===2);queue.acknowledge('a:play:2','complete');await wait(()=>events.filter(e=>e.type==='editor_audio_start').length===3);queue.acknowledge('b:play:1','complete');await wait(()=>!queue.processing);assert.deepEqual(events.filter(e=>e.type==='editor_audio_start').map(e=>e.taskId),['first','first','second']);
 }finally{queue.close();}
});
test('task speech summary uses actual results and has a bounded non-fabricated fallback',async()=>{
 let supplied;const f={taskTitle:'硬盘查询',kind:'result',text:'实际结果'.repeat(100)};
 const text=await taskSpeechText(f,{next:async messages=>{supplied=messages[1].content;return {content:'{"text":"物理硬盘总容量约1.7TB。"}'};}});assert.ok(supplied.includes('实际结果'));assert.match(text,/1.7TB/);assert.match(await taskSpeechText(f,{next:async()=>{throw Error('offline');}}),/任务页/);
});

test('unavailable summary still speaks a faithful result excerpt instead of only a location',async()=>{
 const result=await taskSpeechText({taskTitle:'硬盘查询',text:'本机总容量约1.7TB，C盘剩余486GB。\n\n'+('详细数据。'.repeat(40))},{next:async()=>{throw Error('timeout');}});
 assert.match(result,/1.7TB/);assert.match(result,/486GB/);assert.match(result,/结果摘录/);assert.ok(!result.includes('详细数据'));
});

test('summary timeout never cuts a numeric result into an unfinished bracket',async()=>{
 const broken='我已复核本机内存状态：总内存约31.1 GiB（33,367,670,784 字节，';
 const result=await taskSpeechText({text:broken},{next:async()=>{throw Error('timeout');}});
 assert.ok(!result.includes('33,367'));assert.match(result,/任务页/);
 const complete='总内存约31.1 GiB（33,367,670,784 字节）。';
 assert.ok((await taskSpeechText({text:complete},{next:async()=>{throw Error('timeout');}})).includes(complete));
});
