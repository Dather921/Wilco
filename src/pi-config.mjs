import fs from 'node:fs';import path from 'node:path';
export const piSkillPolicy="技能使用load_skill工具按需读取，不要用工作区文件工具读取技能绝对路径。";
export const piDefaults={permissionMode:'interactive',fileAccess:'workspace',model:'',baseUrl:'',apiKey:'',workspace:'',agentBackend:'pi',codexModel:'',codexExecutable:'',codexMode:'native',codexTaskMode:'full-access',maxSteps:20,timeoutMs:180000,contextWindow:32768,maxTokens:4096,compaction:{enabled:true,reserveTokens:8192,keepRecentTokens:12000},tools:['list_files','read_file','write_file','run_command','web_fetch','ask_user','system_info','desktop_observe','desktop_action','desktop_wait','desktop_verify'],skills:[],extensions:[],prompts:[],mcpServers:{},notificationIntervalMs:60000,notificationTimeoutMs:10000};
export function validatePi(patch,{partial=false}={}){
  if(!patch||typeof patch!=='object'||Array.isArray(patch))throw new Error('Pi配置必须是对象');
  for(const key of Object.keys(patch))if(!(key in piDefaults))throw new Error('未支持的Pi配置：'+key);
  const p=partial?structuredClone(patch):{...structuredClone(piDefaults),...patch};
  if('permissionMode' in p&&!['interactive','test-full'].includes(p.permissionMode))throw new Error('权限模式无效');
  if('agentBackend' in p&&!['pi','codex'].includes(p.agentBackend))throw new Error('Agent适配器无效');
  if('codexMode' in p&&!['native','managed'].includes(p.codexMode))throw new Error('Codex工具模式无效');
  if('codexTaskMode' in p&&!['full-access','workspace-write','read-only','inherit'].includes(p.codexTaskMode))throw new Error('Codex任务模式无效');
  if('fileAccess' in p&&!['workspace','computer'].includes(p.fileAccess))throw new Error('文件访问范围无效');
  for(const [key,min,max] of [['maxSteps',1,1000],['timeoutMs',1000,3600000],['contextWindow',4096,1000000],['maxTokens',128,64000],['notificationIntervalMs',1000,3600000],['notificationTimeoutMs',1000,30000]])if(key in p&&(!Number.isInteger(p[key])||p[key]<min||p[key]>max))throw new Error(key+'超出允许范围');
  for(const key of ['model','baseUrl','workspace','apiKey','codexModel','codexExecutable','codexMode'])if(key in p&&typeof p[key]!=='string')throw new Error(key+'必须是字符串');
  if(p.baseUrl){const u=new URL(p.baseUrl);if(!['http:','https:'].includes(u.protocol)||u.username||u.password)throw new Error('网关地址格式无效');}
  if(p.maxTokens&&(p.contextWindow||piDefaults.contextWindow)<p.maxTokens)throw new Error('最大输出token不能超过上下文窗口');
  if('compaction' in p){const c=p.compaction;if(!c||typeof c!=='object'||Array.isArray(c))throw new Error('上下文压缩配置必须是对象');if(typeof c.enabled!=='boolean'||!Number.isInteger(c.reserveTokens)||!Number.isInteger(c.keepRecentTokens)||c.reserveTokens<0||c.keepRecentTokens<0)throw new Error('上下文压缩参数无效');if(c.reserveTokens+c.keepRecentTokens>=(p.contextWindow||piDefaults.contextWindow))throw new Error('压缩保留量必须小于上下文窗口');}
  if('tools' in p&&(!Array.isArray(p.tools)||p.tools.some(t=>!piDefaults.tools.includes(t))))throw new Error('工具清单无效');
  for(const key of ['skills','extensions','prompts'])if(key in p){if(!Array.isArray(p[key]))throw new Error(key+'必须是数组');for(const entry of p[key])if(!entry||typeof entry.path!=='string'||!path.isAbsolute(entry.path)||typeof entry.enabled!=='boolean')throw new Error(key+'需要绝对path与enabled');}
  if('mcpServers' in p){if(!p.mcpServers||typeof p.mcpServers!=='object'||Array.isArray(p.mcpServers))throw new Error('mcpServers必须是对象');const canonical=new Set();for(const [name,s] of Object.entries(p.mcpServers)){if(canonical.has(name.replaceAll('-','_')))throw new Error('MCP名称规范化后冲突');canonical.add(name.replaceAll('-','_'));
    for(const key of Object.keys(s||{}))if(!['command','args','cwd','env','url','headers','type','enabled','timeout','description'].includes(key))throw new Error('未支持的MCP字段：'+key);if(s.enabled!==undefined&&typeof s.enabled!=='boolean')throw new Error('MCP enabled必须是布尔值');if(s.timeout!==undefined&&(!Number.isFinite(s.timeout)||s.timeout<1||s.timeout>120))throw new Error('MCP timeout应为1至120秒');
    if(!/^[a-zA-Z0-9_-]+$/.test(name)||!s||typeof s!=='object')throw new Error('MCP名称或配置无效');
    if(Boolean(s.command)===Boolean(s.url))throw new Error('MCP必须指定command或url之一');if(s.type!==undefined&&!['stdio','http','streamable-http'].includes(s.type))throw new Error('仅支持stdio与streamable HTTP，不支持该MCP类型');if(s.type==='stdio'&&s.url||['http','streamable-http'].includes(s.type)&&s.command)throw new Error('MCP类型与连接参数不匹配');if(s.cwd!==undefined&&typeof s.cwd!=='string')throw new Error('MCP cwd必须是字符串');
    if(s.command&&typeof s.command!=='string'||s.args&&(!Array.isArray(s.args)||s.args.some(x=>typeof x!=='string')))throw new Error('MCP启动参数无效');
    if(s.url){const u=new URL(s.url);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||[...u.searchParams.keys()].some(k=>/token|key|secret/i.test(k)))throw new Error('MCP凭据请放认证头或环境变量，不放URL');}
    for(const key of ['headers','env'])if(s[key]&&(typeof s[key]!=='object'||Array.isArray(s[key])||Object.values(s[key]).some(v=>typeof v!=='string')))throw new Error('MCP '+key+'必须是字符串映射');for(const value of [...Object.values(s.headers||{}),...Object.values(s.env||{})])if(value.startsWith('!'))throw new Error('MCP变量支持字面值或${ENV}，不执行!command');
  }}return p;
}
export function publicPi(config){const p=structuredClone(config);if(p.apiKey)p.apiKey='[SAVED]';for(const s of Object.values(p.mcpServers||{}))for(const key of ['headers','env'])for(const k of Object.keys(s[key]||{}))if(!/^\$\{[A-Z0-9_]+\}$/.test(s[key][k]))s[key][k]='[SAVED]';return p;}
export function retainSecrets(patch,old){const p=structuredClone(patch);if(p.apiKey==='[SAVED]'){if(!old?.apiKey)throw new Error('保存的模型凭据不存在');p.apiKey=old.apiKey;}for(const [name,s] of Object.entries(p.mcpServers||{}))for(const key of ['headers','env'])for(const k of Object.keys(s[key]||{}))if(s[key][k]==='[SAVED]'){if(old?.mcpServers?.[name]?.[key]?.[k]===undefined)throw new Error('保存的凭据不存在');s[key][k]=old.mcpServers[name][key][k];}return p;}
export function effectivePi(settings,overrides={}){return validatePi({...piDefaults,model:settings.model||'',baseUrl:settings.baseUrl||'',apiKey:settings.apiKey||'',workspace:settings.workspace||'',maxSteps:settings.maxSteps||20,timeoutMs:settings.timeoutMs||180000,...settings.pi,...overrides,
  ...(process.env.TALK_PUBLIC_APP==='1'?{agentBackend:'codex',codexMode:'native',codexTaskMode:'inherit',apiKey:'',model:'',baseUrl:''}:{})});}
export async function resourceDiagnostics(config){const {loadSkills}=config.skills.length?await import('@earendil-works/pi-coding-agent'):{loadSkills:null};return ['skills','extensions','prompts'].flatMap(kind=>config[kind].map(e=>{let error=null,preview='';try{
 if(kind==='skills'){const result=loadSkills({cwd:process.cwd(),agentDir:path.resolve('.talk-unused'),skillPaths:[e.path],includeDefaults:false});preview=JSON.stringify({skills:result.skills.map(s=>({name:s.name,description:s.description,path:s.filePath})),diagnostics:result.diagnostics},null,2);if(!result.skills.length)error='未找到有效技能';else preview+='\n\n'+fs.readFileSync(result.skills[0].filePath,'utf8').slice(0,12000);}
 else{if(fs.statSync(e.path).isFile())preview=fs.readFileSync(e.path,'utf8').slice(0,16000);else error='请选择具体资源文件';}
 }catch(err){error=err.message;}return {kind,...e,error,preview};}));}
