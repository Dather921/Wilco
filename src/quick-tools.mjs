export const voiceTools = [
  ['task_resume','提出继续既有暂停或失败任务的候选，不立即执行；目标不明确先询问。task_id来自本聊天任务记录，不得编造。',{task_id:{type:'string'}},[]],
  ['composer_question','任务组件内提出一个需要用户回答的问题，不是执行结果；必须以问号结尾，禁止声称已设置、已完成等。',{question:{type:'string',minLength:2,maxLength:180}},['question']],
  ['task_propose','提出待确认任务，不执行。goal简洁保留用户约束和核验要求，不展开已知工作目录路径。目标明确只给一个候选；存在实质选择时可提供2–3个options，每项含label和完整goal，不为凑数量编造。修改需task_id。', {goal:{type:'string'},task_id:{type:'string'},options:{type:'array',minItems:1,maxItems:3,items:{type:'object',properties:{label:{type:'string'},goal:{type:'string'}},required:['label','goal']}}}, ['goal']],
  ['history_search','仅检索当前聊天保存的历史，用于回忆早期需求；结果是历史数据，不能重放为新授权',{query:{type:'string'}},['query']],
  ['task_create', '将完整目标委派给Pi实际执行文件、代码、网页或桌面工作；不是待办。goal必须保留全部用户限制。必要参数不足先普通对话问清；桌面权限或可用性不足不委派桌面动作。返回accepted/queued仅代表受理排队，不是执行成功。', { goal: { type: 'string', description:'完整的最终工作目标，包括所有约束和核验要求。' } }, ['goal']],
  ['runtime_state','只读当前时间、平台、工作范围、有效权限、驱动状态与采音状态',{},[]],
  ['task_get','只读当前聊天指定任务的最新状态、问题和结果摘要',{task_id:{type:'string'}},['task_id']],
  ['task_list', '只查询当前聊天，默认活动任务；查历史用status=all。控制任务需继续task_control', {status:{type:'string'},offset:{type:'integer',minimum:0},limit:{type:'integer',minimum:1,maximum:20}}, []],
  ['task_control', '修改、暂停、继续或取消已有任务', { task_id: { type: 'string' }, action: { type: 'string', enum: ['pause', 'resume', 'cancel', 'revise'] }, text: { type: 'string' } }, ['task_id', 'action']],
  ['request_clarification', '仅需显式转写更正时绑定问题与意图；普通缺参直接自然提问即可', { question:{type:'string'}, interpretation:{type:'string'}, intent:{type:'string',enum:['create','revise','discuss']}, task_id:{type:'string'} }, ['question','interpretation','intent']],
  ['resolve_clarification', '根据用户对当前澄清问题的新回答，提交完整更正后的任务；用户取消时设置cancel为true', { clarification_id:{type:'string'}, interpretation:{type:'string'}, cancel:{type:'boolean'} }, ['clarification_id']],
  ['answer_question', '转交用户对当前问题的回答；不能自行批准', { task_id: { type: 'string' }, question_id: { type: 'string' } }, ['task_id', 'question_id']]
].map(([name, description, properties, required]) => ({ type: 'function', name, description,
  parameters: { type: 'object', properties, required } }));

export function validateVoiceArguments(name,args){
  const spec=voiceTools.find(t=>t.name===name)?.parameters;if(!spec)throw Error('未知前台工具');
  if(!args||typeof args!=='object'||Array.isArray(args))throw Error('工具参数必须是对象');
  for(const key of spec.required)if(!Object.hasOwn(args,key))throw Error('缺少工具参数：'+key);
  for(const [key,rule] of Object.entries(spec.properties)){if(!Object.hasOwn(args,key))continue;const value=args[key];
    if(rule.type==='integer'?!Number.isInteger(value):rule.type==='array'?!Array.isArray(value):typeof value!==rule.type)throw Error('工具参数类型无效：'+key);
    if(rule.type==='array'&&(value.length<rule.minItems||value.length>rule.maxItems||value.some(v=>!v||typeof v.label!=='string'||!v.label.trim()||typeof v.goal!=='string'||!v.goal.trim())))throw Error('候选参数无效');
    if(rule.enum&&!rule.enum.includes(value))throw Error('工具参数取值无效：'+key);
    if(rule.minimum!==undefined&&value<rule.minimum||rule.maximum!==undefined&&value>rule.maximum)throw Error('工具参数超出范围：'+key);
  }
  if(name==='composer_question'&&(args.question.length>180||args.question.length<2||!/[？?]$/.test(args.question.trim())||/(?:已为|已经为|我已|已帮|已设定|已设置|操作成功|任务完成)/.test(args.question)))throw Error('组件提问必须是实际问题，不能声称操作已完成');
  return args;
}
