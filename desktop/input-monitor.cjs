const {spawn}=require('node:child_process');
class InputMonitor {
 constructor(executable,onInput){this.epoch=0;this.available=false;this.child=spawn(executable,[String(process.pid)],{windowsHide:true,stdio:['ignore','pipe','pipe']});let buffer='';this.child.stdout.on('data',d=>{buffer+=d;let p;while((p=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,p).trim();buffer=buffer.slice(p+1);if(line==='ready')this.available=true;else if(line==='input'){this.epoch++;onInput?.();}}});this.child.on('error',()=>{this.available=false;});this.child.on('exit',()=>{this.available=false;});this.child.stderr.on('data',()=>{});}
 close(){this.child?.kill();this.available=false;}
}
module.exports={InputMonitor};
