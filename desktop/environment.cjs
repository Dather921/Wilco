const os = require('node:os');
const {execFile} = require('node:child_process');

// Fixed read-only queries. Never use Win32_Product (it may repair MSI packages).
const script = String.raw`
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$sources=@()
function Read-Source($id,$reader){
  try { $all=@(& $reader); @{id=$id;status='ready';observedAt=[DateTime]::UtcNow.ToString('o');truncated=($all.Count -gt 2000);records=@($all|Select-Object -First 2000)} }
  catch { @{id=$id;status='error';observedAt=$null;truncated=$false;records=@()} }
}
$sources+=Read-Source 'start-menu' {Get-StartApps|ForEach-Object {@{name=$_.Name;appId=$_.AppID}}}
foreach($entry in @(@('uninstall-user','HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'),@('uninstall-machine','HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall'),@('uninstall-machine-32','HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'))){
  $location=$entry[1]
  $sources+=Read-Source $entry[0] {
    if(Test-Path -LiteralPath $location){Get-ChildItem -LiteralPath $location|ForEach-Object {Get-ItemProperty -LiteralPath $_.PSPath}|Where-Object {$_.DisplayName}|ForEach-Object {@{name=$_.DisplayName;version=$_.DisplayVersion}}}
  }
}
$system=@{locale=[Globalization.CultureInfo]::CurrentCulture.Name;uiLanguage=[Globalization.CultureInfo]::InstalledUICulture.Name;timeZone=[TimeZoneInfo]::Local.Id}
try {$v=Get-CimInstance Win32_OperatingSystem;$r=Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion';$system.name=$v.Caption;$system.build=$v.BuildNumber;$system.displayVersion=$r.DisplayVersion;$system.status='ready'} catch {$system.status='partial'}
@{system=$system;sources=$sources}|ConvertTo-Json -Depth 7 -Compress
`;
const clean = (value, max=180) => String(value??'').replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,max);
const baseSystem = () => ({platform:os.platform(),release:os.release(),architecture:os.arch(),logicalCpus:os.cpus().length,totalMemoryBytes:os.totalmem()});
const sourceNames = ['start-menu','uninstall-user','uninstall-machine','uninstall-machine-32'];
const note = '当前用户开始菜单及卸载登记，非完整软件清单，可能遗漏便携软件或其他用户应用。未查到不等于未安装；登记不证明可启动、支持业务接口或任务已完成。窗口、焦点和选区必须实时观察。';
function matches(app, query, related=false) {
  if(!query)return true;
  const hay=(app.name+' '+(app.appId||'')).toLowerCase(),q=String(query).toLowerCase();
  if(!related)return hay.includes(q);
  const generic=new Set(['windows','microsoft','please','open','application','applications','app','apps','set','the','this']);
  const terms=(q.match(/[a-z0-9][a-z0-9._-]{1,}|[\u4e00-\u9fff]{2,}/g)||[]).filter(t=>!generic.has(t));
  for(const [pattern,aliases] of [[/闹钟|时钟|alarm|clock/,['时钟','闹钟','clock','alarm','windowsalarms']], [/浏览器|网页|browser/,['edge','chrome','firefox','浏览器']], [/表格|excel|电子表/,['excel','表格','libreoffice']], [/记事本|notepad/,['记事本','notepad']]])if(pattern.test(q))terms.push(...aliases);
  return terms.some(term=>hay.includes(term)||term.includes(app.name.toLowerCase()));
}
function collect(run=execFile) {
  return new Promise(resolve=>run('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{windowsHide:true,timeout:30000,maxBuffer:2*1024*1024,encoding:'utf8'},(error,stdout)=>{
    if(error)return resolve(null);
    try {
      const data=JSON.parse(stdout.replace(/^\uFEFF/,''));
      if(!data||!Array.isArray(data.sources)||!data.system)return resolve(null);
      const sources=sourceNames.map(id=>{
        const s=data.sources.find(x=>x.id===id),valid=s?.status==='ready'&&Array.isArray(s.records);
        return {id,status:valid?'ready':'error',observedAt:valid?clean(s.observedAt,40):null,truncated:Boolean(s?.truncated),apps:valid?s.records.filter(x=>typeof x?.name==='string'&&x.name.trim()).slice(0,2000).map(x=>({name:clean(x.name),...(x.version?{version:clean(x.version,60)}:{}),...(x.appId?{appId:clean(x.appId,240)}:{}),source:id})):[]};
      });
      const system={...baseSystem()};for(const key of ['name','build','displayVersion','locale','uiLanguage','timeZone','status'])if(data.system[key])system[key]=clean(data.system[key],100);
      resolve({system,sources,observedAt:new Date().toISOString()});
    } catch {resolve(null);}
  }));
}
class EnvironmentIndex {
  constructor({run=execFile,now=Date.now,ttlMs=300000,retryMs=5000}={}){Object.assign(this,{run,now,ttlMs,retryMs});this.cached=null;this.pending=null;this.failed=false;this.lastAttemptAt=null;this.attemptedAt=-Infinity;}
  async read({query='',refresh=false,related=false,limit=100}={}) {
    const age=this.cached?this.now()-this.cachedAt:Infinity;
    if(this.pending)await this.pending;
    else if((refresh||age>=this.ttlMs)&&(!this.failed||this.now()-this.attemptedAt>=this.retryMs)){
      this.attemptedAt=this.now();this.lastAttemptAt=new Date(this.now()).toISOString();
      this.pending=collect(this.run).then(data=>{this.failed=!data||data.sources.every(s=>s.status==='error');if(data&&!this.failed){this.cached={...data,observedAt:new Date(this.now()).toISOString()};this.cachedAt=this.now();}}).finally(()=>{this.pending=null;});
      await this.pending;
    }
    const snapshot=this.cached,stale=this.failed||Boolean(snapshot&&this.now()-this.cachedAt>=this.ttlMs);
    const sources=(snapshot?.sources||sourceNames.map(id=>({id,status:'error',observedAt:null,apps:[]}))).map(({apps,...s})=>({...s,count:apps.length}));
    const all=snapshot?.sources.flatMap(s=>s.apps)||[],selected=all.filter(a=>matches(a,query,related));
    const unique=[...new Map(selected.map(a=>[[a.name,a.version,a.appId].join('\0'),a])).values()];
    const status=!snapshot?'unavailable':stale?'stale':sources.some(s=>s.status==='error'||s.truncated)||snapshot.system.status==='partial'?'partial':'ready';
    return {schemaVersion:1,status,stale,observedAt:snapshot?.observedAt||null,lastAttemptAt:this.lastAttemptAt,expiresAt:snapshot?new Date(Date.parse(snapshot.observedAt)+this.ttlMs).toISOString():null,
      system:snapshot?.system||baseSystem(),sources,query:clean(query,240),apps:unique.slice(0,limit),totalApps:all.length,totalMatches:unique.length,truncated:unique.length>limit,complete:false,
      ...(this.failed?{appsError:'环境刷新失败；旧数据仅作线索，软件可用性未知。'}:{}),note};
  }
}
const defaultIndex=new EnvironmentIndex();
function environment(query='',run){return (run?new EnvironmentIndex({run}):defaultIndex).read({query});}
module.exports={environment,EnvironmentIndex,matches};
