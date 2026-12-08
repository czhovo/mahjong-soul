import {open,readFile,unlink} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const execFileAsync=promisify(execFile);

async function inspectWindowsProcess(pid){
 try{
  const {stdout}=await execFileAsync('powershell.exe',[
   '-NoProfile','-NonInteractive','-Command',
   `$p=Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue; if($p){@{name=$p.Name;cmd=$p.CommandLine}|ConvertTo-Json -Compress}`,
  ],{timeout:3000,windowsHide:true});
  const text=String(stdout??'').trim();
  if(!text)return {exists:false};
  const info=JSON.parse(text);
  return {exists:true,name:String(info.name??''),cmd:String(info.cmd??'')};
 }catch{
  return null;
 }
}

export function isMatchingOwnerProcess(info){
 if(!info)return true; // Unknown/failed inspection: stay conservative.
 if(!info.exists)return false;
 if(!/^node(\.exe)?$/i.test(info.name))return false;
 if(!info.cmd)return true;
 return /(majsoul-interface|tingyuan-interface|resident|tingfeng)/i.test(info.cmd);
}

async function defaultIsAlive(pid){
 let exists=false;
 try{process.kill(pid,0);exists=true;}
 catch(error){
  if(error.code==='ESRCH')return false;
  if(error.code==='EPERM')exists=true;
  else throw error;
 }
 if(!exists)return false;
 if(process.platform==='win32'){
  const info=await inspectWindowsProcess(pid);
  return isMatchingOwnerProcess(info);
 }
 return true;
}

export async function acquireProcessLock(path,contents,{isAlive=defaultIsAlive}={}){
 for(let attempt=0;attempt<3;attempt++){
  let handle;
  try{handle=await open(path,'wx');}
  catch(error){
   if(error.code!=='EEXIST')throw error;
   let raw;
   try{raw=await readFile(path,'utf8');}catch(e){if(e.code==='ENOENT')continue;throw e;}
   let owner;try{const value=JSON.parse(raw);owner=typeof value==='number'?value:value.pid;}catch{}
   // Unknown or live owners must never be displaced.
   if(!Number.isInteger(owner)||owner<=0||await isAlive(owner))
    throw Error(`运行锁仍被占用或无法确认归属：${path}（PID ${owner??'未知'}）`);
   try{if(await readFile(path,'utf8')===raw)await unlink(path);}catch(e){if(e.code!=='ENOENT')throw e;}
   continue;
  }
  try{await handle.writeFile(contents,'utf8');return handle;}
  catch(error){await handle.close();await unlink(path);throw error;}
 }
 throw Error(`无法取得运行锁：${path}`);
}
