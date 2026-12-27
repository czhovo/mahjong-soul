import {existsSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT=dirname(fileURLToPath(import.meta.url));

export function resolveDefaultPython(){
  if(process.env.MAJSOUL_PYTHON)return process.env.MAJSOUL_PYTHON;
  if(process.platform==='darwin'){
    for(const p of ['/opt/homebrew/bin/python3','/usr/local/bin/python3','/usr/bin/python3']){
      if(existsSync(p))return p;
    }
    return 'python3';
  }
  if(process.env.TINGFENG_PYTHON)return process.env.TINGFENG_PYTHON;
  const localVenv=join(ROOT,'.venv','Scripts','python.exe');
  return existsSync(localVenv)?localVenv:'python';
}

export function resolveDefaultPythonPackages(){
  if(process.env.MAJSOUL_PYTHON_PACKAGES!==undefined)return process.env.MAJSOUL_PYTHON_PACKAGES;
  if(process.platform==='darwin')return '';
  return '';
}

export function resolveMacNotifyHelperPath(){
  if(process.env.MAJSOUL_MAC_NOTIFY_HELPER)return process.env.MAJSOUL_MAC_NOTIFY_HELPER;
  return join(ROOT,'native-mac','bin','mac-notify-helper');
}

export function resolveInputWorkerCommand(root,{executable,scriptPath,args,token,virtual=false,targetWindowId=null,extraArgs=[]}={}){
  if(process.platform==='darwin'){
    const macExe=executable??process.env.MAJSOUL_MAC_INPUT_DRIVER??join(root,'native-mac','bin','mac-input-driver');
    const macArgs=args??[
      '--worker',
      token,
      ...(virtual?['--virtual-pointer']:[]),
      ...(Number.isSafeInteger(targetWindowId)&&targetWindowId>0?['--window-id',String(targetWindowId)]:[]),
      ...extraArgs,
    ];
    return {executable:macExe,args:macArgs};
  }
  const winExe=executable??join(root,'runtime/ahk-v2/AutoHotkey64.exe');
  const winScript=scriptPath??join(root,'output.ahk');
  const winArgs=args??[
    '/ErrorStdOut',
    winScript,
    '--worker',
    token,
    ...(virtual?['--virtual-pointer']:[]),
    ...extraArgs,
  ];
  return {executable:winExe,args:winArgs};
}
