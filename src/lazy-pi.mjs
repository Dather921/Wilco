import {fileURLToPath,pathToFileURL} from 'node:url';
export function piRunnerUrl(moduleUrl=import.meta.url,electron=Boolean(process.versions.electron)){
 const file=fileURLToPath(moduleUrl);
 // Load the SDK from physical files. Node's legacy ESM main lookup inside ASAR
 // can fall back to index.js, hiding the failure when dev dependencies are nearby.
 return new URL('./pi-runner.mjs',electron?pathToFileURL(file.replace(/\.asar([\\/])/i,'.asar.unpacked$1')):moduleUrl);
}
let pending;
export async function loadPiRunner(signal,loader=()=>pending??=(import(piRunnerUrl()).catch(error=>{pending=null;throw error;}))){
 signal.throwIfAborted();let abort;
 try{return await Promise.race([loader(),new Promise((_,reject)=>{abort=()=>reject(signal.reason||new DOMException('已取消','AbortError'));if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true});})]);}
 finally{signal.removeEventListener('abort',abort);}
}
