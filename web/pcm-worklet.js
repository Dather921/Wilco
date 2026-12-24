class TalkPCMInput extends AudioWorkletProcessor {
  constructor() {
    super(); this.ratio=sampleRate/16000; this.position=0; this.index=0;
    this.samples=new Int16Array(640); this.count=0; this.energy=0;
    this.port.onmessage=event=>{if(event.data?.type==='flush'){
      if(this.count){const pcm=this.samples.slice(0,this.count).buffer;this.port.postMessage({pcm,rms:Math.sqrt(this.energy/this.count)},[pcm]);}
      this.samples=new Int16Array(640);this.count=0;this.energy=0;
      this.port.postMessage({flushed:true});
    }};
  }
  process(inputs,outputs) {
    // Output is deliberately silent: microphone monitoring must not produce feedback.
    for(const channel of outputs[0]||[])channel.fill(0);
    const input=inputs[0]?.[0]; if(!input)return true;
    for(let i=0;i<input.length;i++,this.index++){
      if(this.index+1e-6<this.position)continue;
      const value=Math.max(-1,Math.min(1,input[i]));
      this.samples[this.count++]=value*32767;this.energy+=value*value;this.position+=this.ratio;
      if(this.count===this.samples.length){
        const pcm=this.samples.buffer,rms=Math.sqrt(this.energy/this.count);
        this.port.postMessage({pcm,rms},[pcm]);
        this.samples=new Int16Array(640);this.count=0;this.energy=0;
      }
    }
    return true;
  }
}
registerProcessor('talk-pcm-input',TalkPCMInput);
