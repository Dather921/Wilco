import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import fs from 'node:fs';
test('worklet maintains resampling phase, emits silent output and flushes its last partial frame',()=>{
  let Processor;const packets=[];
  const scope={sampleRate:48000,AudioWorkletProcessor:class{constructor(){this.port={postMessage:e=>packets.push(e)};}},registerProcessor:(_name,type)=>Processor=type};
  vm.runInNewContext(fs.readFileSync(new URL('../../web/pcm-worklet.js',import.meta.url),'utf8'),scope);
  const processor=new Processor();let frames=0;
  for(let i=0;i<375;i++){const output=new Float32Array(128).fill(1);processor.process([[new Float32Array(128).fill(.5)]],[[output]]);assert.ok(output.every(v=>v===0));frames+=128;}
  processor.port.onmessage({data:{type:'flush'}});
  const samples=packets.filter(p=>p.pcm).flatMap(p=>Array.from(new Int16Array(p.pcm)));
  assert.equal(frames,48000);assert.equal(samples.length,16000);assert.ok(samples.every(x=>x===16383));assert.equal(packets.at(-1).flushed,true);
});
