import {PiExecutor} from './pi-executor.mjs';
import {CodexExecutor} from './codex-executor.mjs';
import {loadPiRunner} from './lazy-pi.mjs';

// All adapters implement run(context), with the task kernel owning context:
// task, signal/guard, tools, ask, event/delta and checkpoint persistence.
export class AgentAdapters {
  constructor({piExecutor,codexExecutor,additional={}}={}){
    this.codexExecutor=codexExecutor??new CodexExecutor();
    if(process.env.TALK_PUBLIC_APP==='1'){
      this.backends=new Map([['codex',this.codexExecutor]]);
      return;
    }
    this.piExecutor=piExecutor??(process.versions.electron?new PiExecutor():null);
    this.backends=new Map([
      ['pi',{run:async context=>{const started=performance.now();const {runPi}=await (this.piExecutor?this.piExecutor.load(context.signal):loadPiRunner(context.signal));context.guard();context.event('executor_ready',{backend:'pi',elapsedMs:Math.round(performance.now()-started)});return runPi(context);}}],
      ['codex',this.codexExecutor],...Object.entries(additional)
    ]);
  }
  get(name){
    if(process.env.TALK_PUBLIC_APP==='1'&&name!=='codex')throw Error('此版本仅支持 Codex，请新建任务。');
    const adapter=this.backends.get(name);if(!adapter)throw Error('未安装Agent适配器：'+name);return adapter;}
  async close(){await Promise.allSettled([...new Set([this.piExecutor,...this.backends.values()])].filter(Boolean).map(a=>a.close?.()));}
}
