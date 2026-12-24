import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createRequire} from 'node:module';
import {applyKeywordSettings,keywordDefaults} from '../../src/keyword-settings.mjs';
const {KeywordManager,keywordVoiceState}=createRequire(import.meta.url)('../../desktop/keywords.cjs');
function child(){const c=new EventEmitter();c.stdout=new EventEmitter();c.stderr=new EventEmitter();c.stdin=new EventEmitter();c.writes=[];c.stdin.write=s=>c.writes.push(s);c.stdin.end=s=>{c.writes.push(s);c.exitCode=0;};c.kill=()=>{c.exitCode=0;};return c;}
test('keyword listener only starts after opt-in and gates wake/stop by conversation state',()=>{
 const workers=[],commands=[];const k=new KeywordManager('test',()=>{},c=>commands.push(c),()=>{const c=child();workers.push(c);return c;});
 k.configure(keywordDefaults);assert.equal(workers.length,0);
 k.configure({...keywordDefaults,keywordEnabled:true});const c=workers[0];c.stdout.emit('data',Buffer.from('{"type":"ready"}\n'));
 assert.equal(k.status.state,'starting');k.capture({key:JSON.stringify(['default','']),ready:true});assert.equal(k.status.state,'waiting');c.stdout.emit('data',Buffer.from('{"type":"keyword","kind":"stop"}\n'));assert.deepEqual(commands,[]);
 c.stdout.emit('data',Buffer.from('{"type":"keyword","kind":"wake"}\n'));assert.deepEqual(commands,['start']);
 k.setVoice('connecting');assert.equal(c.writes.at(-1),'off\n');k.setVoice('connected');assert.equal(c.writes.at(-1),'stop\n');
 c.stdout.emit('data',Buffer.from('{"type":"keyword","kind":"wake"}\n'));assert.deepEqual(commands,['start','start']);k.setVoice('connected');
 c.stdout.emit('data',Buffer.from('{"type":"keyword","kind":"stop"}\n'));assert.deepEqual(commands,['start','start','stop']);
 k.configure({...keywordDefaults,keywordEnabled:false});c.stdout.emit('data',Buffer.from('{"type":"keyword","kind":"wake"}\n'));assert.deepEqual(commands,['start','start','stop']);assert.equal(k.status.state,'disabled');k.stop();
});
test('keyword validation rejects ambiguous or invalid phrases',()=>{
 assert.throws(()=>applyKeywordSettings(keywordDefaults,{wakePhrase:'你好'}),/4–12/);
 assert.throws(()=>applyKeywordSettings(keywordDefaults,{wakePhrase:'结束对话'}),/不能相同/);
 assert.throws(()=>applyKeywordSettings(keywordDefaults,{stopPhrase:'test;exit'}),/汉字/);
 assert.equal(applyKeywordSettings(keywordDefaults,{keywordEnabled:true,wakePhrase:'你好小助手'}).wakePhrase,'你好小助手');
});

test('keyword PCM accepts only selected capture and fails closed on backpressure',()=>{
 const c=child(),k=new KeywordManager('test',()=>{},()=>{},()=>c);
 const key=JSON.stringify(['usb','USB mic']);k.configure({...keywordDefaults,keywordEnabled:true,microphoneId:'usb',microphoneLabel:'USB mic'});
 c.stdout.emit('data',Buffer.from('{"type":"ready"}\n'));
 k.capture({key:'other',ready:true});assert.equal(k.mode,'off');
 k.capture({key,ready:true});k.audio(key,'AAAA');assert.equal(c.writes.at(-1),'audio:AAAA\n');
 const length=c.writes.length;k.audio('other','AAAA');assert.equal(c.writes.length,length);
 c.stdin.writableLength=150000;k.audio(key,'AAAA');assert.equal(k.status.state,'error');assert.equal(k.mode,'off');k.stop();
});

test('PC08 repeated renderer echo terminates and revise works in both listener modes',()=>{
 const c=child();let notifications=0;const commands=[];let k;
 k=new KeywordManager('test',()=>{notifications++;if(notifications>20)throw Error('feedback loop');k.setVoice('idle');},v=>commands.push(v),()=>c);
 k.configure({...keywordDefaults,keywordEnabled:true});c.stdout.emit('data',Buffer.from('{"type":"ready"}\n'));k.capture({key:JSON.stringify(['default','']),ready:true});
 const before=notifications,writes=c.writes.length;for(let i=0;i<1000;i++)k.setVoice('idle');assert.equal(notifications,before);assert.equal(c.writes.length,writes);
 c.stdout.emit('data',Buffer.from('{"type":"keyword","kind":"revise"}\n'));assert.deepEqual(commands,['revise']);k.setVoice('connected');c.stdout.emit('data',Buffer.from('{"type":"keyword","kind":"revise"}\n'));assert.deepEqual(commands,['revise','revise']);k.stop();
 assert.throws(()=>applyKeywordSettings(keywordDefaults,{revisionPhrase:'你好助手'}),/不能相同/);
});

test('repeated wake no-op acknowledges actual capture and rearms listener',()=>{
 const c=child();let k;const commands=[];k=new KeywordManager('test',()=>{},action=>{commands.push(action);k.setVoice('connecting');k.setVoice(keywordVoiceState({capturing:true,status:'processing',label:'正在播报'}));},()=>c);
 k.configure({...keywordDefaults,keywordEnabled:true});c.stdout.emit('data','{"type":"ready"}\n');k.capture({key:JSON.stringify(['default','']),ready:true});
 for(let i=0;i<10;i++)c.stdout.emit('data','{"type":"keyword","kind":"wake"}\n');assert.equal(commands.length,10);assert.equal(k.mode,'stop');
 k.setVoice(keywordVoiceState({capturing:false,status:'processing'}));assert.equal(k.mode,'wake');k.stop();
});

test('lost command acknowledgement rearms native wake after bounded handshake',t=>{
 t.mock.timers.enable({apis:['setTimeout']});const c=child(),k=new KeywordManager('test',()=>{},()=>k.setVoice('connecting'),()=>c);
 k.configure({...keywordDefaults,keywordEnabled:true});c.stdout.emit('data','{"type":"ready"}\n');k.capture({key:JSON.stringify(['default','']),ready:true});c.stdout.emit('data','{"type":"keyword","kind":"wake"}\n');assert.equal(k.mode,'off');t.mock.timers.tick(5001);assert.equal(k.mode,'wake');k.stop();
});


test('keyword command retains recognition provenance without retaining PCM when isolation is off',()=>{
 const c=child(),commands=[],k=new KeywordManager('test',()=>{},(action,detail)=>commands.push({action,detail}),()=>c);k.configure({...keywordDefaults,keywordEnabled:true});c.stdout.emit('data','{"type":"ready"}\n');k.capture({key:JSON.stringify(['default','']),ready:true});c.stdout.emit('data',JSON.stringify({type:'keyword',kind:'revise',text:'修改任务',confidence:0.9,detectedAt:'2026-11-09T06:48:21Z',audio:'private-pcm'})+'\n');assert.equal(commands[0].detail.keyword.text,'修改任务');assert.equal(commands[0].detail.keyword.confidence,0.9);assert.equal(commands[0].detail.audio,undefined);k.stop();
});
