import fs from 'node:fs/promises';import path from 'node:path';
import {McpClient,StdioTransport,StreamableHttpTransport} from '@earendil-works/pi-mcp';
const expand=value=>String(value).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g,(_m,k)=>{if(process.env[k]===undefined)throw new Error('缺少环境变量 '+k);return process.env[k];});
export async function connectMcp(name,config,{signal,onLog=()=>{}}={}){
  const client=new McpClient({name:'talk',version:'0.7.0',requestTimeoutMs:Math.min(120000,Math.max(1000,(config.timeout||20)*1000))});
  const strings=values=>Object.fromEntries(Object.entries(values||{}).map(([k,v])=>[k,expand(v)]));
  const transport=config.url?new StreamableHttpTransport({url:config.url,headers:strings(config.headers)}):new StdioTransport({command:config.command,args:(config.args||[]).map(expand),cwd:config.cwd,env:strings(config.env),stderr:'pipe',onStderr:chunk=>onLog({server:name,stderr:chunk.slice(-2000)})});
  const abort=()=>void client.close();signal?.addEventListener('abort',abort,{once:true});
  try{signal?.throwIfAborted();await client.connect(transport);const tools=await client.listTools({signal});return {client,tools,close:async()=>{signal?.removeEventListener('abort',abort);await client.close();}};}catch(e){signal?.removeEventListener('abort',abort);await client.close().catch(()=>{});throw e;}
}
export async function mcpTools(config,ctx){
 const connections=[],tools=[];try{for(const [name,cfg] of Object.entries(config.mcpServers||{})){
  if(cfg.enabled===false)continue;const connection=await connectMcp(name,cfg,{signal:ctx.signal,onLog:ctx.log});connections.push(connection);
  ctx.event('resource_loaded',{resource:'mcp',name,tools:connection.tools.map(t=>t.name)});
  for(const t of connection.tools){const toolName=`mcp__${name.replaceAll('-','_')}__${t.name.replace(/[^a-zA-Z0-9_]/g,'_')}`;if(tools.some(x=>x.name===toolName))throw new Error('MCP工具名称冲突：'+toolName);
   tools.push({name:toolName,label:toolName,description:t.description||t.name,parameters:t.inputSchema||{type:'object',properties:{}},execute:async(id,args,signal)=>{
    ctx.guard();ctx.event('policy_decision',{name:toolName,policy:config.permissionMode});if(config.permissionMode!=='test-full')await ctx.ask('approval',`允许调用MCP工具 ${name}/${t.name}？\n${JSON.stringify(args)}`);ctx.guard();ctx.event('tool_start',{callId:id,name:toolName,arguments:JSON.stringify(args)});
    const invoke=async()=>{const result=await connection.client.callTool(t.name,args,{signal:AbortSignal.any([ctx.signal,signal]),onProgress:p=>ctx.event('tool_progress',{callId:id,name:toolName,message:p.message})});ctx.guard();ctx.event('tool_end',{callId:id,name:toolName,result});return {content:result.content.filter(x=>['text','image'].includes(x.type)),isError:result.isError};};
    try{return ctx.withExternal?await ctx.withExternal(invoke):await invoke();}catch(e){ctx.event('tool_end',{callId:id,name:toolName,result:{error:e.message}});throw e;}
   }});
  }
 }return {tools,close:()=>Promise.allSettled(connections.map(c=>c.close()))};}catch(e){await Promise.allSettled(connections.map(c=>c.close()));throw e;}
}
export function skillReader(skills,event,guard){return {name:'load_skill',label:'载入技能资源',description:'按技能名称加载SKILL.md或其相对路径资源；可用技能：'+skills.map(s=>s.name+' — '+s.description).join('; '),parameters:{type:'object',properties:{name:{type:'string'},file:{type:'string'}},required:['name']},execute:async(id,args)=>{
 guard();const skill=skills.find(s=>s.name===args.name);if(!skill)throw new Error('技能未启用');const base=await fs.realpath(skill.baseDir),target=await fs.realpath(args.file?path.resolve(base,args.file):skill.filePath);if(target!==base&&!target.startsWith(base+path.sep))throw new Error('技能资源超出目录');const text=await fs.readFile(target,'utf8');if(text.length>100000)throw new Error('技能资源过大');event('skill_loaded',{name:skill.name,path:target,callId:id});return {content:[{type:'text',text}]};}};}
