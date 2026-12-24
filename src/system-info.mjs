import os from 'node:os';
import {execFile} from 'node:child_process';

// Fixed read-only query. Model input never becomes command text.
export async function systemInfo(signal,section='summary') {
  signal?.throwIfAborted();
  if(!['summary','memory','storage'].includes(section))throw Error('系统查询范围无效');
  const observation={observedAt:new Date().toISOString(),platform:process.platform};
  const memory={memoryBytes:os.totalmem(),freeMemoryBytes:os.freemem()};
  if(section==='memory')return {...observation,...memory};
  const result=section==='summary'?{...observation,...memory,cpu:os.cpus()[0]?.model}:observation;
  if(process.platform!=='win32')return {...result,storageStatus:'unavailable',note:'当前平台未配置磁盘容量查询。'};
  const command="$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $physical=@(Get-CimInstance Win32_DiskDrive | Select-Object Model,Size); $volumes=@(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID,Size,FreeSpace); @{physical=$physical;volumes=$volumes} | ConvertTo-Json -Depth 4 -Compress";
  const output=await new Promise((resolve,reject)=>execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{windowsHide:true,timeout:12000,maxBuffer:1024*1024,signal,encoding:'utf8'},(error,stdout)=>error?reject(error):resolve(stdout)));
  signal?.throwIfAborted();
  return {...result,storageStatus:'available',...JSON.parse(output.replace(/^\uFEFF/u,'').trim())};
}
