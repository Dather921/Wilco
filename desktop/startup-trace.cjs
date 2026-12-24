const fs=require('node:fs');
const file=process.env.TALK_STARTUP_TRACE;
function mark(stage,details={}){
 if(!file)return;
 try{fs.appendFileSync(file,JSON.stringify({stage,pid:process.pid,ns:process.hrtime.bigint().toString(),at:new Date().toISOString(),...details})+'\n');}catch{}
}
module.exports={mark};
