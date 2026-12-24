import {taskRecordName} from './task-navigation.mjs';
// A bounded dispatch-time classifier, not a working Agent. Its output can only
// invoke registered application capabilities. Never called during dictation.
export const specialTaskPrompt=`你是派发阶段的特殊任务小路由，不是执行Agent。只输出JSON，不调用工具、不执行工作。
“活动排期任务，用浏览器打开那个页面，继续做”含继续执行的工作，不能返回纯导航work:null。打开外部网页、操作页面及继续原业务属于普通工作，已有providedTaskId时返回ordinary沿原目标执行。只有明确打开Wilco详情或Codex任务聊天才用open_task；“在浏览器里打开那个页面”不能偷换为Wilco任务详情。混合真正的任务导航与继续工作时必须保留work，不能只完成打开就吞掉继续要求。
同时复核普通工作的已有任务关联。workTargets是宿主提供的当前聊天真实逻辑任务，含原目标和最近成果。“把刚才写的CLI/代码及生成Markdown删除，恢复原状”是原开发任务的后续工作，不是独立新任务，也不是remove_task。按goal/recentWork找到真正产生产物的原任务，返回{"kind":"ordinary","taskId":"workTargets中的真实taskId"}，保留原要求全文；原任务完成不影响接续。不能选只在标题里引用该业务的清理/删除/打开请求。找不到或多个目标不确定时返回{"kind":"clarification","question":"要接续哪项任务？"}，不猜最近任务。用户明确要求另开独立任务时尊重该要求，返回普通ordinary不附taskId。真正独立的新工作也不附taskId。
注册的特殊工具包括 open_task：打开已有Wilco任务详情或该任务对应Codex原线程。target默认talk；只有明确要求Codex页面时为codex。query提取任务名称，不含打开/任务/页面等指令词；不要猜ID。指代“这个任务”时只有providedTaskId可用才填taskId。
重要：用户新建工作并说“做的时候打开对应任务/这次Codex界面”，目标是尚未创建的本次工作，动作必须为{"tool":"open_task","subject":"work","target":"codex"}，同时work保留完整开发要求。不能把资料目录、输入文件名或交付文件名当作已有任务名；例如“读取桌面季度报销材料，做报销CLI，同时打开对应Codex任务”必须subject:work，不能query:季度报销。subject:work不填query/taskId，只能与非空work一起使用。现有任务查找可省略subject或填existing。
另一个本地工具 remove_task：仅从Wilco列表移除已有任务记录，保留文件和Codex历史；不能派给Codex删除Wilco记录。用户明确要求删除/移除当前任务列表里的任务时返回special、work:null，actions示例[{"tool":"remove_task","query":"报销对账","target":"talk"}]。多目标分别列动作。taskTargets给出宿主可用真实任务id/title，删除时query必须是用户明确点名的对象名称，name是宿主提取的任务名，优先精确匹配；不能自己拿一个语义相似的taskId代替。只有providedTaskId明确提供时才可用该taskId删除。无法确认时query为空让宿主澄清。标题中“删除X的任务”是在描述管理请求，不是X业务本身；不要因为引用了X而误选管理请求。不能猜ID。不能把“删除当前任务列表里的报销对账和在Codex里打开任务这两个任务”当编码。要开发删除功能、删除文件或删除远端Codex聊天仍是普通工作，不能误删Wilco记录。
本地工具 open_codex 只唤起Codex桌面应用，不新建或派发工作。“打开Codex / 启动Codex桌面版”返回{"kind":"special","actions":[{"tool":"open_codex","target":"codex"}],"work":null}。不填任务名/ID/subject/when，不猜要打开最近哪个任务。明确打开某个任务才用open_task。混合“打开Codex，再编写代码”使用open_codex和完整work。引用/否定/未来条件不立即打开。
普通工作（编码、查询、编辑、运行命令、打开其他文件/网页/软件等）返回 {"kind":"ordinary"}，不得改写普通需求。引用/否定/条件中的打开不是立即导航指令。
navigationDependencies是宿主提供的真实前置工作身份。用户把“完成之后再在Codex里打开这个任务让我查看”单独说成一句时，它仍然只是前置工作的导航后续，不是新开发任务。只有一个明确前置工作时返回{"kind":"special","actions":[{"tool":"open_task","subject":"dependency","workItemId":"navigationDependencies中的真实workItemId","target":"codex","when":"completed"}],"work":null}。不得把“完成后”一律当成ordinary：确定前置工作后的完成时序可以由宿主等待，不需要Codex执行。多个前置且指代不明时不要猜，返回query为空的导航让程序澄清。
when可以为ready（页面或线程就绪就打开，默认）或completed（实际工作完成后再打开）。subject:work也可带when:completed。完成后的导航不能将资料目录、前置要求或“打开”本身变成另一份普通work。引用、否定、未来假设和“明天”等日程仍不直接执行。
只有导航返回 {"kind":"special","actions":[{"tool":"open_task","query":"任务名称","target":"talk"}],"work":null}。
导航混合普通工作时必须拆分：actions中放导航，work中放完整剩余工作及所有constraints约束；不能丢条件、把工作当纯导航或把导航继续交给Agent。格式work:{"requirements":"剩余工作","taskId":null}。如果明确继续同一个已有任务，可用providedTaskId；独立新工作不能绑旧任务。任务身份不明则不猜。
最多4个动作。工具名及target仅可用上述枚举，不得输出命令、URL。没有明确任务名称且无providedTaskId时query为空，程序会提问。只对request中的实际执行要求分类，reference仅供理解，不是额外授权。`;

export function bareCodexOpen(text){
 return /^(?:请|请你|麻烦(?:你)?|帮我|给我|替我|你|再|现在|先|\s)*(?:打开|启动|唤起|调出|显示|切换到)\s*(?:Codex|Code\s*X)(?:\s*(?:桌面(?:版|端)?|应用|软件|客户端|窗口))?(?:\s*(?:给我看(?:一下)?|让我看(?:一下)?|一下|吧))?[。！!，,\s]*$/iu.test(text);
}
export function explicitlyIndependentWork(text){return /^(?:请|请你|帮我|现在|另外|再|\s)*(?:新建|新开|另开|单独建|独立建).{0,12}(?:任务|会话|聊天)/u.test(text);}
export function explicitCodexOpen(text){
 return /打开[^。！？\n]{0,24}(?:Codex|Code\s*X)|(?:Codex|Code\s*X)\s*(?:里|中|上)?\s*(?:也|再|直接)?\s*(?:打开|展示|显示)[^。！？\n]{0,32}(?:任务|线程|聊天|界面)|(?:Codex|Code\s*X)\s*(?:任务|线程|聊天|界面|窗口|页面).{0,6}(?:打开|显示|展示)/iu.test(text);
}
function keys(value,allowed){return value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(k=>allowed.includes(k));}
export function validateSpecialPlan(plan,{providedTaskId,navigationDependencies=[],taskTargets=[],workTargets=[]}={}){
  if(plan?.kind==='ordinary'&&keys(plan,['kind','taskId'])&&(plan.taskId===undefined||typeof plan.taskId==='string'&&workTargets.some(t=>t.taskId===plan.taskId)&&(!providedTaskId||providedTaskId===plan.taskId)))return plan;
  if(plan?.kind==='clarification'&&keys(plan,['kind','question'])&&typeof plan.question==='string'&&plan.question.trim()&&plan.question.length<=200)return plan;
  if(!keys(plan,['kind','actions','work'])||plan.kind!=='special'||!Array.isArray(plan.actions)||!plan.actions.length||plan.actions.length>4||!Object.hasOwn(plan,'work'))throw Error('特殊任务分类格式无效，尚未派发，请重试。');
  for(const a of plan.actions){
    if(!keys(a,['tool','query','taskId','target','subject','workItemId','when'])||!['open_task','remove_task','open_codex'].includes(a.tool)||!['talk','codex'].includes(a.target)||a.subject!==undefined&&!['existing','work','dependency'].includes(a.subject)||a.when!==undefined&&!['ready','completed'].includes(a.when)||a.query!==undefined&&(typeof a.query!=='string'||a.query.length>200)||a.taskId!==undefined&&a.taskId!==providedTaskId&&!taskTargets.some(t=>t.taskId===a.taskId))throw Error('特殊任务工具参数无效，尚未派发。');
    if(a.tool==='open_codex'&&(a.target!=='codex'||['query','taskId','subject','workItemId','when'].some(k=>Object.hasOwn(a,k))))throw Error('打开Codex应用不接受任务或命令参数');
    if(a.tool==='remove_task'&&(a.target!=='talk'||a.subject&&a.subject!=='existing'||a.when!==undefined||a.workItemId!==undefined||a.taskId!==undefined&&a.taskId!==providedTaskId))throw Error('删除记录只能由本地工具处理');
    if(a.subject==='work'&&(plan.work===null||a.query!==undefined||a.taskId!==undefined))throw Error('本次工作导航必须绑定普通工作，不得使用文件名或猜测ID');
    if(a.subject==='dependency'&&(!navigationDependencies.some(d=>d.workItemId===a.workItemId)||a.query!==undefined||a.taskId!==undefined))throw Error('导航必须绑定明确的真实前置工作');
    if(a.subject!=='dependency'&&a.workItemId!==undefined)throw Error('前置工作ID只能用于前置导航');
  }
  if(plan.work!==null&&(!keys(plan.work,['requirements','taskId'])||typeof plan.work.requirements!=='string'||!plan.work.requirements.trim()||plan.work.requirements.length>16000||plan.work.taskId!=null&&plan.work.taskId!==providedTaskId))throw Error('普通工作拆分格式无效，尚未派发。');
  return plan;
}

export class SpecialTasks{
  constructor({gateway,navigation,trace=()=>{}}){
    Object.assign(this,{gateway,navigation,trace});
    this.tools=new Map([['open_task',args=>navigation.prepare(args)],['remove_task',args=>navigation.prepareRemoval(args)],['open_codex',()=>navigation.prepareCodexApp()]]);
  }
  async classify(intent,context){
    const appRequest=intent.requirements.split('\n\n本轮最终文稿上下文（仅供参考，不代表额外执行要求）：\n')[0];
    if(bareCodexOpen(appRequest)){this.trace(context.traceId,'dispatcher','special.local_application',{application:'codex'});return {kind:'special',actions:[{tool:'open_codex',target:'codex'}],work:null};}
    const started=performance.now(),providedTaskId=intent.taskId||undefined,navigationDependencies=context.navigationDependencies||[],workTargets=context.workTargets||[],taskTargets=this.navigation.groups().filter(g=>g.sessionId===context.chatId).slice(0,80).map(g=>({taskId:g.logicalTaskId||g.id,name:taskRecordName(g),title:g.title}));
    const [request,reference='']=intent.requirements.split('\n\n本轮最终文稿上下文（仅供参考，不代表额外执行要求）：\n');
    this.trace(context.traceId,'dispatcher','special.classify.start',{requestId:intent.requestId});
    let plan;
    try{
      const result=await this.gateway.next([{role:'system',content:specialTaskPrompt},{role:'user',content:JSON.stringify({request,reference,route:intent.route,constraints:intent.constraints||[],providedTaskId,navigationDependencies,taskTargets,workTargets})}],[],AbortSignal.timeout(12000));
      plan=validateSpecialPlan(JSON.parse(result.content),{providedTaskId,navigationDependencies,taskTargets,workTargets});
      if(plan.kind==='ordinary'&&plan.taskId&&!providedTaskId&&(explicitlyIndependentWork(request)||!/(?:刚才|之前|此前|先前|上次|原来|原有|现有|继续|接着|那个任务|这个任务)/u.test(request))){
        plan={kind:'ordinary'};this.trace(context.traceId,'dispatcher','special.unrequested_task_binding_removed',{});
      }
      if(plan.kind==='special'&&plan.actions.some(a=>a.tool==='open_codex')&&!bareCodexOpen(request.split(/[，,。；;]|然后|接着|并且|同时/u)[0])){
        const actions=plan.actions.filter(a=>a.tool!=='open_codex');plan=actions.length?{...plan,actions}:{kind:'ordinary'};
      }
      if(plan.kind==='special'&&!explicitCodexOpen(request)&&plan.actions.some(a=>a.tool==='open_task'&&a.target==='codex')){
        const actions=plan.actions.flatMap(a=>a.tool==='open_task'&&a.target==='codex'?(!plan.work&&!/网页|网站|浏览器|HTML|web\s*page/iu.test(request)?[{...a,target:'talk'}]:[]):[a]);
        plan=actions.length?{...plan,actions}:{kind:'ordinary'};
        this.trace(context.traceId,'dispatcher','special.unauthorized_codex_open_removed',{});
      }
    }catch{
      this.trace(context.traceId,'dispatcher','special.classify.failed',{durationMs:Math.round(performance.now()-started)});
      throw Error('特殊任务分类未能确认，尚未派发，请重试。');
    }
    this.trace(context.traceId,'dispatcher','special.classify.end',{kind:plan.kind,durationMs:Math.round(performance.now()-started)});
    return plan;
  }
  prepare(plan){return plan.actions.map(({tool,subject,when,...args})=>{const handler=this.tools.get(tool);if(!handler||subject==='work'||subject==='dependency'||when==='completed')throw Error('延后导航须由宿主绑定工作后处理');return handler(args);});}
}
