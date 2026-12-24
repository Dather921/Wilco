// Reject a sustained, strong high-frequency pure tone, not ordinary fricatives.
// A diagnostic guard, not a claim to classify every unpleasant sound.
export class PcmToneGuard{
  constructor(rate){this.rate=rate;this.pending=[];this.samples=0;this.tonalSamples=0;}
  inspect(pcm){
    this.pending.push(pcm);this.samples+=pcm.length/2;
    const windowSize=2048;
    while(this.samples>=windowSize){
      const bytes=Buffer.concat(this.pending),window=bytes.subarray(0,windowSize*2);
      this.pending=[bytes.subarray(windowSize*2)];this.samples-=windowSize;
      let energy=0,adjacent=0,previousEnergy=0,crossings=0;
      for(let i=2;i<windowSize;i++){
        const a=window.readInt16LE(i*2)/32768,b=window.readInt16LE((i-1)*2)/32768;
        energy+=a*a;previousEnergy+=b*b;adjacent+=a*b;if((a>=0)!==(b>=0))crossings++;
      }
      const coefficient=adjacent/Math.max(previousEnergy,1e-12);let residual=0;
      for(let i=2;i<windowSize;i++){
        const error=(window.readInt16LE(i*2)-2*coefficient*window.readInt16LE((i-1)*2)+window.readInt16LE((i-2)*2))/32768;
        residual+=error*error;
      }
      const rms=Math.sqrt(energy/(windowSize-2)),frequency=crossings*this.rate/(2*(windowSize-2));
      this.tonalSamples=rms>.04&&frequency>1500&&residual/Math.max(energy,1e-12)<.003?this.tonalSamples+windowSize:0;
      if(this.tonalSamples>=this.rate*.18)throw Error('合成音频出现持续高频纯音，已停止播报，文字保留');
    }
  }
}
