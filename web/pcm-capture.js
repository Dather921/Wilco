// AudioWorklet is preferred. The legacy path is explicit and kept for older runtimes.
export async function attachPCM({context, stream, onFrame, onLevel = () => {}, onError = () => {}, current = () => true}) {
  const source = context.createMediaStreamSource(stream);
  let processor, disposed = false, flushResolve;
  const output = (pcm, rms) => { if (!disposed && current()) { onLevel(rms); onFrame(pcm); } };
  let fallback;
  if (context.audioWorklet && typeof globalThis.AudioWorkletNode === 'function') {
    try {
      await context.audioWorklet.addModule('/pcm-worklet.js');
      if (!current()) { source.disconnect(); return {disconnect(){}}; }
      processor = new AudioWorkletNode(context,'talk-pcm-input');
      processor.onprocessorerror=()=>onError(Error('采音处理器停止，请重新开始录入'));
      processor.port.onmessage = event => {if(event.data.flushed){flushResolve?.();flushResolve=null;}else output(new Int16Array(event.data.pcm),event.data.rms);};
    } catch (error) { fallback = error.message; }
  } else fallback = '当前运行时没有AudioWorklet';
  if (!processor) {
    processor = context.createScriptProcessor(2048,1,1);
    processor.onaudioprocess = e => {
      const samples=e.inputBuffer.getChannelData(0),ratio=context.sampleRate/16000;
      const pcm=new Int16Array(Math.floor(samples.length/ratio)); let sum=0;
      for(let i=0;i<pcm.length;i++){const x=Math.max(-1,Math.min(1,samples[Math.floor(i*ratio)]));pcm[i]=x*32767;sum+=x*x;}
      output(pcm,Math.sqrt(sum/Math.max(1,pcm.length)));
    };
  }
  source.connect(processor); processor.connect(context.destination);
  return {backend:fallback?'legacy':'worklet', fallback,
    flush(){if(!processor.port)return Promise.resolve();return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{flushResolve=null;reject(Error('采音尾段排空超时'));},150);flushResolve=()=>{clearTimeout(timer);resolve();};processor.port.postMessage({type:'flush'});});},
    disconnect(){disposed=true;source.disconnect();processor.disconnect();if(processor.port){processor.port.onmessage=null;processor.port.close();}}};
}

export function pcmBase64(pcm) {
  const bytes=new Uint8Array(pcm.buffer,pcm.byteOffset,pcm.byteLength);
  let binary=''; for(const byte of bytes)binary+=String.fromCharCode(byte);
  return btoa(binary);
}
