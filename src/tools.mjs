import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import dns from 'node:dns/promises';
import {systemInfo} from './system-info.mjs';

export const hash = content => crypto.createHash('sha256').update(content).digest('hex');
const schema = (name, description, properties, required = []) => ({ type: 'function', function: {
  name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } });
const str = description => ({ type: 'string', description });
const definitions = [
  schema('system_info','只读查询本机系统数据，返回字节和采集时间。memory只读内存，storage查询硬盘与分区，summary查询完整概况。',{section:{type:'string',enum:['summary','memory','storage']}}),
  ...['desktop_wait','desktop_verify'].map(name=>schema(name,name==='desktop_wait'?'有界等待界面条件，超时不是成功，可取消。':'根据新UIA观察核验指定结果条件；只证明该条件，不等于整个任务完成。',{
    condition:{type:'string',enum:['window_present','control_available','control_value','focused']},window:str('来自窗口观察的句柄'),title:str('完整窗口标题，精确匹配'),control_id:str('来自控件观察的ID'),automation_id:str('来自控件观察的automationId'),expected_value:str('control_value期望完整值'),timeout_ms:{type:'integer',minimum:100,maximum:15000}
  },['condition'])),
  schema('list_files', '列出目录文件。工作目录是默认位置；整台电脑文件授权下支持绝对路径。', { path: str('相对路径，默认 .；整台电脑授权下可用绝对路径') }),
  schema('read_file', '读取 UTF-8 文本并返回 sha256。修改现有文件前必须读取。', { path: str('相对路径；整台电脑授权下可用绝对路径') }, ['path']),
  schema('write_file', '原子写入 UTF-8 文件；修改现有文件必须传入 read_file 返回的 expected_hash。',
    { path: str('相对路径；整台电脑授权下可用绝对路径'), content: str('完整文本'), expected_hash: str('原内容的 sha256；新文件省略') }, ['path', 'content']),
  schema('run_command', '在任务工作目录运行 PowerShell 命令。可能需用户批准，取消会终止子进程树。',
    { command: str('PowerShell 命令'), timeout_ms: { type: 'integer', minimum: 1000, maximum: 120000 } }, ['command']),
  schema('web_fetch', '读取公开 HTTP(S) 网页文本并返回来源链接；不访问内网或登录态。', { url: str('公开网址') }, ['url']),
  schema('ask_user', '任务缺少必要信息时提出一个简短问题，等待用户回答。', { question: str('问题') }, ['question']),
  schema('desktop_observe', '按需观察：screen主屏截图；windows窗口列表；controls指定窗口UIA控件/文本；environment系统和开始菜单应用清单（非完整安装列表）。结构化控件可用时优先使用；view=wait/verify按condition等待或核验指定条件，支持取消与超时，只证明指定条件。', {view:{type:'string',enum:['screen','windows','controls','environment','wait','verify']},window:str('controls的窗口句柄，来自windows观察'),query:str('environment应用名筛选'),refresh:{type:'boolean',description:'environment强制刷新机器索引；不改变窗口焦点'},condition:{type:'string',enum:['window_present','control_available','control_value','focused']},title:str('完整目标窗口标题'),control_id:str('来自控件观察的ID'),automation_id:str('来自控件观察的automationId'),expected_value:str('完整期望值'),timeout_ms:{type:'integer',minimum:100,maximum:15000}}),
  schema('desktop_action', '基于最近观察执行一个动作。focus_window用窗口列表或该窗口的controls观察；control_focus/set_value/invoke/select/toggle/expand/collapse用UIA控件观察。同窗口多个独立可写字段可用control_fill一次传fields，逐项核验；不含保存/提交。必须先看capabilities与allowedActions，false不可调用，null是未知；ListItem优先支持的control_select。控件backgroundActions含control_set_value时可直接后台改值，不聚焦；其他controls.foreground=false动作先focus_window。set_value替换控件完整值，先核对原值；成功后查看actionResult.valueVerified。坐标动作需screen观察，坐标归一化0..1000。', {
    desired_state:{type:'string',enum:['On','Off'],description:'control_toggle目标状态；已满足不翻转，优先使用。'},fields:{type:'array',minItems:1,maxItems:6,items:{type:'object',properties:{control_id:{type:'string'},text:{type:'string'}},required:['control_id','text'],additionalProperties:false}},window:str('focus_window目标句柄，必须来自观察'),control_id:str('结构化控件id，必须来自controls观察'),observation_id: str('观察编号'), action: { type: 'string', enum: ['click', 'double_click', 'right_click', 'type', 'key', 'scroll','focus_window','control_focus','control_set_value','control_invoke','control_select','control_toggle','control_expand','control_collapse','control_fill'] },
    x: { type: 'number', minimum: 0, maximum: 1000 }, y: { type: 'number', minimum: 0, maximum: 1000 },
    text: str('输入内容；key 动作用 WIN / CTRL+S / ENTER / TAB 等；动作失败后必须使用返回的新 observation_id 或重新观察'), amount: { type: 'integer', minimum: -1200, maximum: 1200 },
    purpose: str('动作目的'), risk: { type: 'string', enum: ['local', 'external_submission', 'destructive'] }
  }, ['observation_id', 'action', 'purpose', 'risk'])
];
export function toolDefinitions(desktop) { return definitions.filter(t => desktop || !t.function.name.startsWith('desktop_')); }
const inside = (root, target) => target === root || target.startsWith(root + path.sep);
export async function resolveSafe(root, relative) {
  if (typeof relative !== 'string' || relative.includes('\0') || path.isAbsolute(relative) || relative.includes(':')) throw new Error('只允许工作目录内相对路径');
  const target = path.resolve(root, relative);
  const canonicalRoot = await fs.realpath(root);
  if (!inside(path.resolve(root), target)) throw new Error('路径超出工作目录');
  let existing = target;
  while (true) {
    try { if (!inside(canonicalRoot, await fs.realpath(existing))) throw new Error('符号链接超出工作目录'); break; }
    catch (e) { if (e.code !== 'ENOENT') throw e; existing = path.dirname(existing); }
  }
  if (/(^|[\\/])(?:\.env(?:\..*)?|id_rsa|id_ed25519|app-settings\.json|gitlab-credentials\.json)$/i.test(relative)) throw new Error('此工具不读取凭据文件');
  return target;
}
export async function resolveTaskFile(task, name){
  if(task.permissions?.fileAccess!=='computer')return resolveSafe(task.workspace,name);
  if(typeof name!=='string'||name.includes('\0'))throw Error('文件路径无效');
  if(/(^|[\\/])(?:\.env(?:\..*)?|id_rsa|id_ed25519|app-settings\.json|gitlab-credentials\.json)$/iu.test(name))throw Error('此工具不读取凭据文件');
  return path.resolve(task.workspace,name);
}
export async function runCommand(command, cwd, signal, timeout = 30000) {
  if (typeof command !== 'string' || command.length > 16000) throw new Error('命令格式无效');
  signal.throwIfAborted();
  return await new Promise((resolve, reject) => {
    const windows = process.platform === 'win32';
    const child = spawn(windows ? 'powershell.exe' : '/bin/sh', windows ? ['-NoProfile', '-NonInteractive', '-Command', command] : ['-c', command],
      { cwd, windowsHide: true, detached: !windows, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GATEWAY_API_KEY: '', OPENAI_API_KEY: '' } });
    let stdout = '', stderr = '', timedOut = false, killing = false;
    const kill = () => {
      if (killing || child.exitCode !== null || !child.pid) return;
      killing = true;
      if (windows) spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      else { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
    };
    const timer = setTimeout(() => { timedOut = true; kill(); }, Math.min(120000, Math.max(1000, timeout)));
    signal.addEventListener('abort', kill, { once: true });
    const clean = () => { clearTimeout(timer); signal.removeEventListener('abort', kill); };
    child.stdout.on('data', d => { stdout = (stdout + d).slice(-48000); });
    child.stderr.on('data', d => { stderr = (stderr + d).slice(-16000); });
    child.once('error', e => { clean(); reject(e); });
    child.once('close', code => { clean(); resolve({ exitCode: code, stdout, stderr, timedOut, cancelled: signal.aborted }); });
  });
}
const privateIP = ip => /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) || ip.includes(':');
export async function fetchPublic(url,signal) {
  const requestSignal=AbortSignal.any([AbortSignal.timeout(20000),...(signal?[signal]:[])]);
  for (let hop = 0; hop < 4; hop++) {
    requestSignal.throwIfAborted();
    const u = new URL(url);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw new Error('仅允许公开 HTTP(S) 网页');
    const addresses = await dns.lookup(u.hostname, { all: true });
    if (!addresses.length || addresses.some(x => privateIP(x.address))) throw new Error('网页工具不允许访问内网地址');
    const r = await fetch(u, { redirect: 'manual', signal: requestSignal });
    if ([301, 302, 303, 307, 308].includes(r.status)) { url = new URL(r.headers.get('location'), u).href; continue; }
    if (!r.ok) throw new Error(`网页 HTTP ${r.status}`);
    let bytes = 0, chunks = [];
    for await (const c of r.body) { bytes += c.length; if (bytes > 1500000) throw new Error('网页超过读取上限'); chunks.push(c); }
    const html = Buffer.concat(chunks).toString('utf8');
    const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 24000);
    return { url: u.href, text, readAt: new Date().toISOString(), untrustedContent: true };
  }
  throw new Error('网页重定向过多');
}

export class Tools {
  constructor(desktop = null) { this.desktop = desktop; }
  invalidateDesktop(taskId){this.desktop?.invalidate?.(taskId);}
  async authorize(name,args,ctx){
    ctx.guard();
    if(name==='run_command'&&!ctx.task.permissions.shell)await ctx.ask('approval',`允许执行命令？\n${args.command}`);
    if(name==='desktop_action'&&args.risk!=='local'&&ctx.task.permissions.mode!=='test-full')await ctx.ask('approval',`桌面操作确认：${args.purpose}`);
    ctx.guard();
  }
  async execute(name, args, ctx) {
    ctx.guard();
    if(name==='system_info'){const value=await systemInfo(ctx.signal,args.section||'summary');ctx.guard();return value;}
    if (name === 'ask_user') return { answer: await ctx.ask('question', String(args.question)) };
    if (name === 'web_fetch') return fetchPublic(args.url,ctx.signal);
    if (name === 'run_command') {
      if (!ctx.authorizedOperation&&!ctx.task.permissions.shell) await ctx.ask('approval', `允许执行命令？\n${args.command}`);
      ctx.guard();
      return runCommand(args.command, ctx.task.workspace, ctx.signal, args.timeout_ms);
    }
    if (name.startsWith('desktop_')) {
      if (!ctx.task.permissions.desktop) throw new Error('此任务尚未获得桌面控制权限');
      if (!this.desktop) throw new Error('桌面驱动尚未连接；请在 Windows 桌面版运行');
      if (name === 'desktop_observe'&&['wait','verify'].includes(args.view)) return this.desktop.wait(args,ctx.task.id,ctx.guard,ctx.task.permissions.mode,ctx.signal);
      if (name === 'desktop_observe') return this.desktop.observe(ctx.task.id,ctx.task.permissions.mode,args);
      if (name === 'desktop_wait'||name === 'desktop_verify') return this.desktop.wait(args,ctx.task.id,ctx.guard,ctx.task.permissions.mode,ctx.signal);
      if (name !== 'desktop_action') throw new Error('未知桌面工具');
      if (!ctx.authorizedOperation&&args.risk !== 'local' && ctx.task.permissions.mode !== 'test-full') await ctx.ask('approval', `桌面操作确认：${args.purpose}`);
      ctx.guard();
      return this.desktop.action(args, ctx.task.id, ctx.guard, ctx.task.permissions.mode);
    }
    const target = await resolveTaskFile(ctx.task, args.path || '.');
    if (name === 'list_files') {
      const entries = await fs.readdir(target, { withFileTypes: true });
      return { files: entries.slice(0, 120).map(e => ({ name: e.name, directory: e.isDirectory() })) };
    }
    if (name === 'read_file') {
      const stat = await fs.stat(target);
      if (stat.size > 96000) throw new Error('文件超过 96 KB，请缩小范围');
      const content = await fs.readFile(target, 'utf8');
      return { path: args.path, content, sha256: hash(content) };
    }
    if (name === 'write_file') {
      if (typeof args.content !== 'string' || Buffer.byteLength(args.content) > 512000) throw new Error('文件内容格式或大小无效');
      let old;
      try { old = await fs.readFile(target, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      if (old !== undefined && (!args.expected_hash || hash(old) !== args.expected_hash)) throw new Error('现有文件已变化或未先读取；请读取最新文件再修改');
      await fs.mkdir(path.dirname(target), { recursive: true });
      await resolveTaskFile(ctx.task, args.path);
      const tmp = target + '.' + crypto.randomUUID() + '.tmp';
      try {
        await fs.writeFile(tmp, args.content, { flag: 'wx' });
        ctx.guard();
        const now = await fs.readFile(target, 'utf8').catch(e => { if (e.code === 'ENOENT') return undefined; throw e; });
        if (now !== old) throw new Error('提交前文件发生变化，写入已停止');
        await fs.rename(tmp, target);
      } finally { await fs.unlink(tmp).catch(() => {}); }
      const actual = await fs.readFile(target, 'utf8');
      if (actual !== args.content) throw new Error('写入后校验不一致');
      return { path: args.path, sha256: hash(actual), bytes: Buffer.byteLength(actual), verified: true };
    }
    throw new Error(`未知工具 ${name}`);
  }
}
