import {randomUUID} from 'node:crypto';

// Acoustic pauses, incomplete thoughts and the input session have separate lifetimes.
export class TurnCoordinator{
  constructor({editor,waitMs=5500,now=Date.now}){
    Object.assign(this,{editor,waitMs,now});this.active=false;this.speaking=false;this.extensions=0;
    this.promptCount=0;
    this.onThought=()=>{const id=editor.state.thought?.id;if(id!==this.thoughtId){this.thoughtId=id;this.extensions=0;this.promptCount=0;this.prompted=false;}this.arm();};
    this.onExtended=()=>{this.extensions++;this.prompted=false;this.quietSince=this.now();this.cancel(false);this.arm();};
    this.onState=()=>this.arm();
    editor.on('thought',this.onThought);editor.on('wait_extended',this.onExtended);editor.on('state',this.onState);
  }
  start(){this.active=true;this.speaking=false;this.extensions=0;this.promptCount=0;this.prompted=false;this.thoughtId=null;this.quietSince=this.now();this.arm();}
  speech(value){
    this.speaking=value;
    if(value){this.cancel();this.prompted=false;this.editor.emit('speech_cancel');}
    else{this.quietSince=this.now();this.arm();}
  }
  cancel(clearQuestion=true){
    clearTimeout(this.timer);this.timer=null;
    if(clearQuestion&&this.editor.state.question?.kind==='continuation'){this.editor.state.question=null;this.editor.publish();}
  }
  arm(){
    this.cancel(false);
    if(this.editor.roundBased||!this.active||this.speaking||this.prompted||this.promptCount>=2||!this.editor.state.thought||this.editor.running||this.editor.queue?.length||this.editor.state.question?.kind==='clarification')return;
    const wait=Math.min(60000,this.waitMs*2**Math.max(this.promptCount,this.extensions));
    const remaining=Math.max(10,wait-(this.now()-Math.max(this.quietSince||0,this.editor.state.thought.waitingSince||0,this.lastPromptAt||0)));
    const thoughtId=this.editor.state.thought.id;
    this.timer=setTimeout(()=>{
      if(this.editor.roundBased||!this.active||this.speaking||this.prompted||this.promptCount>=2||this.editor.running||this.editor.state.question?.kind==='clarification'||this.editor.state.thought?.id!==thoughtId)return;
      this.prompted=true;this.promptCount++;this.lastPromptAt=this.now();
      this.editor.state.question={id:randomUUID(),kind:'continuation',thoughtId,text:'你说完了吗？',instruction:this.editor.state.thought.text};
      this.editor.state.lastContinuation={...this.editor.state.question,at:this.now()};
      this.editor.feedback('你说完了吗？','question',thoughtId);this.editor.publish();
    },remaining);this.timer.unref?.();
  }
  stop(){this.active=false;this.cancel();this.editor.emit('speech_cancel');}
  dispose(){this.stop();this.editor.off('thought',this.onThought);this.editor.off('wait_extended',this.onExtended);this.editor.off('state',this.onState);}
}
