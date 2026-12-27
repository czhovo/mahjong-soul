import {HandContinuity} from './hand-continuity.mjs';
import {appendEvidence} from './background-evidence.mjs';
import {GAME,remainingHands,extensionFlags} from './game-rules.mjs';
import {reportSavedScreenshot} from './screenshot-log.mjs';
import {reportMatchResult} from './match-result-log.mjs';
import {mkdir,writeFile,open,unlink} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {NativeCapture} from './native-capture.mjs';
import {ClientAdapter} from './client-adapter.mjs';
import {openingPrefix} from './opening-prefix.mjs';
import {canRecoverOpening,OpeningEntryProgress} from './opening-entry.mjs';
import {roundIdentity} from './round-boundary.mjs';
import {nextOpening} from './next-opening.mjs';
import {runLiveHand} from './run-live-hand.mjs';
import {PersistentEnginePool} from './engine-exchange.mjs';
import {SearchBudget} from './search-budget.mjs';
import {SHORT_EXECUTABLE,DEFAULT_EXECUTABLE,verifyEngineBuild} from './engine-builds.mjs';
import {checkBatteryPower} from './power-status.mjs';
import {VERSIONS} from './version-info.mjs';
import {TerminalLog} from './terminal-log.mjs';
import {WindowDiscovery} from './window-discovery.mjs';
import {snapshotRecovery} from './snapshot-recovery.mjs';
import {acquireProcessLock} from './process-lock.mjs';
import {MatchContinuation} from './match-continuation.mjs';
import {StartFlow,startActionName} from './start-flow.mjs';
import {restartGame} from './restart-game.mjs';
import {WindowsNotifier,extractMatchResultInfo,isTransientBlockedReason} from './windows-notify.mjs';

const ROOT=dirname(fileURLToPath(import.meta.url));
export function pollDelay(elapsed,pollMs=250){return Math.max(0,pollMs-elapsed);}
const positions=GAME.positions;
const quietProgressMessages=new Set([
 '已连接雀魂窗口，正在识别局面','已进入对局，正在识别当前局面',
 '正在确认当前局面','已接入本局，等待首个可操作时点',
 '局面尚未识别完整，继续识别当前局','局面暂未识别清楚，继续识别当前局',
 '正在恢复当前局面','正在估计点数并恢复当前局面','正在读取结算',
 '整场对局结束，准备处理结算页面',
]);
export function openingWaitMessage(error){
 if(error.code==='OPENING_PASSED'||error.code==='ROUND_BLOCKED')return '正在恢复当前局面';
 if(error.code==='SCORES_MISSING')return '正在估计点数并恢复当前局面';
 return '局面尚未识别完整，继续识别当前局';
}
export class ResidentStatusLog{
 constructor(log){this.log=log;this.message='';this.timer=null;this.group=null;this.seen=new Set();}
 set(message,waiting=true,group=null){
  if(quietProgressMessages.has(message))return;
  if(group!==this.group||group===null)this.seen.clear();
  this.group=group;
  const duplicate=message===this.message||(group!==null&&this.seen.has(message));
  this.close();this.message=message;
  if(duplicate)return;
  this.seen.add(message);this.log.line(message);
 }
 close(){clearInterval(this.timer);this.timer=null;}
}
export function selectGame(windows,targetWindowId=null){
 // Both capture and output bind to the target game HWND; foreground is irrelevant.
 if(Number.isSafeInteger(targetWindowId)&&targetWindowId>0){
  const matched=windows.find(w=>w.id===targetWindowId);
  return matched&&!matched.minimized?matched:null;
 }
 // Without an explicit selection, never guess among several windows.
 return windows.length===1&&!windows[0].minimized?windows[0]:null;
}
export async function promptSelectGameWindow(windows,{stdin=process.stdin,stdout=process.stdout,signal=null}={}){
 if(!stdin||stdin.isTTY!==true||!Array.isArray(windows)||windows.length<2)return null;
 const wasRaw=Boolean(stdin.isRaw);
 if(typeof stdin.setRawMode==='function'&&wasRaw){try{stdin.setRawMode(false);}catch{}}
 const lines=[
  `检测到 ${windows.length} 个雀魂窗口，请输入编号选择目标窗口（1-${windows.length}）：`,
  ...windows.map((w,i)=>`  [${i+1}] HWND=${w.id}  ${w.title||'雀魂'}  ${w.minimized?'（最小化）':w.foreground?'（前台）':'（后台）'}`),
 ];
 stdout.write(lines.join('\n')+'\n请选择窗口编号并回车: ');
 return new Promise(resolveChoice=>{
  let buf='';
  const done=choice=>{
   stdin.off?.('data',onData);
   signal?.removeEventListener?.('abort',onAbort);
   if(typeof stdin.setRawMode==='function'&&wasRaw){try{stdin.setRawMode(true);}catch{}}
   resolveChoice(choice);
  };
  const onAbort=()=>done(null);
  const onData=chunk=>{
   const text=Buffer.isBuffer(chunk)?chunk.toString('utf8'):String(chunk??'');
   if(text.includes('\x03')){done(null);return;}
   buf+=text;
   const nl=buf.search(/[\r\n]/);
   if(nl<0)return;
   const answer=buf.slice(0,nl).trim();
   buf='';
   const idx=Number(answer);
   if(Number.isInteger(idx)&&idx>=1&&idx<=windows.length){
    done(windows[idx-1]);
   }else{
    stdout.write(`输入无效，请输入 1-${windows.length} 之间的数字: `);
   }
  };
  signal?.addEventListener?.('abort',onAbort,{once:true});
  stdin.resume?.();
  stdin.on('data',onData);
 });
}
export function initialContext(r,scores,{roomTier='unknown'}={}){
 const advance=r.hand-1; // Four rounds per wind preserve the same modulo-four priority.
 return {schema:1,scores,riichi_sticks:0,honba:r.honba,hand_index:r.hand,
  remaining_scheduled_hands:remainingHands(r.wind,r.hand),is_last_scheduled_hand:remainingHands(r.wind,r.hand)===1,
  ...extensionFlags(r.wind,r.hand),
  room_tier:roomTier,
  tie_priority:GAME.seats.map(s=>(s-advance+GAME.players)%GAME.players),source:'resident-observed-opening'};
}
export class WaitingState{
 constructor(initialScores=[...GAME.initialScores]){if(initialScores.length!==GAME.players||initialScores.some(v=>!Number.isInteger(v)||v<0))throw Error('初始点数必须是'+(GAME.sanma?'三个':'四个')+'非负整数');this.initialScores=initialScores;this.round=null;this.candidate=null;this.settled=null;this.blockedRound=null;}
 observe(frame){
  if(frame.terminal_phase?.name==='match_end'){this.postMatch=true;this.round=null;this.candidate=null;this.settled=null;return 'match_end';}
  const r=roundIdentity(frame);if(r)this.round=r;
  if(!r&&frame.entryTable&&!frame.settlement?.complete){this.candidate=null;return 'entry_pending';}
  if(this.postMatch&&!r)return 'match_end';
  if(r)this.postMatch=false;
  const s=frame.settlement;
  if(!s?.complete){this.candidate=null;return r?'in_game':'unknown';}
  const values=positions.map(p=>s.scores?.[p]?.value);
  if(!this.round||values.some(v=>!Number.isInteger(v)))return 'unknown';
  const signature=JSON.stringify(values);
  if(this.candidate?.signature===signature&&this.candidate.id!==frame.id&&Number.isFinite(frame.capturedAt)&&frame.capturedAt-this.candidate.capturedAt>=1000){
   this.settled={round:this.round,values,ids:[this.candidate.id,frame.id]};
  }
  if(this.candidate?.signature!==signature){this.settled=null;this.candidate={signature,id:frame.id,capturedAt:frame.capturedAt};}return 'settlement';
 }
 opening(frame){
  const prefix=openingPrefix(frame,{allowPending:true}),r=prefix.round;
  const sticks=frame.round.counters.riichi_sticks;
  if(this.settled){
   const old=this.settled;
   const scores=[];positions.forEach((p,i)=>scores[old.round.seats[p]]=old.values[i]);
   const previous={wind:old.round.wind,context:initialContext(old.round,scores)};
   const proof={verified:true,source:'visible-settlement',scores,seats:old.round.seats,riichiSticks:sticks,
    observationId:old.ids[1],observationIds:old.ids,progressionEvidence:'settlement-and-next-opening',nextObservationId:frame.id};
   const start=nextOpening(previous,proof,frame);
   // Only metadata goes into config.json. The accepted observation is handed
   // to the running controller in memory and never authorizes a click by itself.
   delete start.openingFrame;return {...start,autoOpening:true};
  }
  if(r.wind!==0||r.hand!==1||r.honba!==0||sticks!==0)throw Object.assign(Error('等待完整结算和下一局开局'),{code:'SCORES_MISSING'});
  return {wind:0,context:initialContext(r,[...this.initialScores]),autoOpening:true};
 }
}

export function attachStopAfterMatchShortcut({stdin=process.stdin,onStopAfterMatch=()=>{},onInterrupt=()=>{}}={}){
 if(!stdin||typeof stdin.on!=='function')return ()=>{};
 const isTty=stdin.isTTY===true;
 const canRaw=isTty&&typeof stdin.setRawMode==='function';
 const allowPipedControl=process.env.MAJSOUL_CONTROL_STDIN==='1';
 if(!isTty&&!allowPipedControl&&stdin===process.stdin)return ()=>{};
 const wasRaw=Boolean(stdin.isRaw);
 const onData=chunk=>{
  const buf=Buffer.isBuffer(chunk)?chunk:Buffer.from(String(chunk),'utf8');
  for(const byte of buf){
   if(byte===0x03)onInterrupt('SIGINT');
   else if(byte===0x13)onStopAfterMatch();
  }
 };
 try{if(canRaw)stdin.setRawMode(true);}catch{}
 stdin.on('data',onData);
 stdin.resume?.();
 stdin.unref?.();
 return ()=>{
  stdin.off?.('data',onData);
  stdin.removeListener?.('data',onData);
  try{if(canRaw)stdin.setRawMode(wasRaw);}catch{}
  try{stdin.pause?.();}catch{}
 };
}

export function allowRematchSnapshotRecovery(frame,guard,now=Date.now()){
 if(!guard?.active)return true;
 const r=roundIdentity(frame);
 if(guard.endedRound&&r&&JSON.stringify(r)===JSON.stringify(guard.endedRound))return false;
 if(!Number.isFinite(guard.leftOldTableAt))return false;
 return Number.isFinite(now)&&now-guard.leftOldTableAt>=5000;
}
export function createContinuationRecoveryHandler({status}){
 return (action,seconds=10)=>{
  const label={CONFIRM:'确认',REMATCH:'再来一场',REMATCH_CONFIRM:'确认再来一场',REMATCH_CANCEL:'取消再来一局',EXIT:'确认退出'}[action]??action;
  return status(`终局操作${seconds}秒未推进，已重试上一个动作：${label}`,{},false);
 };
}
export async function runResident(options={}){
 const engine=await verifyEngineBuild(options.shortOnly?SHORT_EXECUTABLE:(options.executable??DEFAULT_EXECUTABLE));
 const autoRematch=options.autoRematch??true;
 const log=new TerminalLog(),controller=new AbortController(),signal=options.signal??controller.signal;
 const engineLabel=(GAME.sanma?'听元':'听风')+' '+engine.version.replace(/-(?:5p5|3p5|2p2|3p3|1p7)$/,'');
 log.line([engineLabel,`听风执牌${VERSIONS.interface}`,...(options.startupArgs??[])].join(' '));
 let stopRequests=0;
 const stop=sig=>{
  stopRequests++;
  if(stopRequests===1){controller.abort();return;}
  try{process.stderr.write('\n收到第二次中断信号，正在强制退出...\n');}catch{}
  process.exit(sig==='SIGTERM'?143:130);
 };
 if(!options.signal){process.on('SIGINT',stop);process.on('SIGTERM',stop);}
 const services=options.services??{};
 let discovery;
 const discover=services.discover??(()=>{if(!discovery||discovery.error){discovery?.close();discovery=new WindowDiscovery(options.python);}return discovery.discover();});
 const makeCapture=services.makeCapture??((w,p)=>new NativeCapture(w,{transientPath:p,saveAllScreenshots:options.saveAllScreenshots}));
 const adapterFactory=services.makeAdapter??((c,w)=>new ClientAdapter({get_window_state:()=>c.capture()},w));
 const makeAdapter=(c,w)=>{const adapter=adapterFactory(c,w);adapter.bindAbortSignal?.(signal);adapter.naku=options.naku!==false;adapter.searchBudget=SearchBudget.forEngine(engine);adapter.onModalStatus=message=>log.line(message);adapter.onRoomModeChanged=rm=>log.line(`已从左上角房间名识别局制：${rm.label}（自动切换为${rm.scheduled_winds===2?'半庄战':'东风战'}）`,false,'opening');adapter.onAccountChanged=name=>{onAccountRecognized(name);};adapter.onSavedScreenshot=message=>{const mr=extractMatchResultInfo(message);if(mr)notifier.notifyMatchEnded({matchResult:mr,frame:adapter.latest??null});log.line(message,false,'result');};attachBlockedCapture(adapter);return adapter;};
 const play=services.play??runLiveHand;
 const notifier=services.notifier??options.notifier??new WindowsNotifier();
 notifier.warmup?.();
 const attachBlockedCapture=targetAdapter=>{
  notifier.onBlocked=({reason,frame})=>{
   const target=frame??targetAdapter?.latest??null;
   if(!target||typeof targetAdapter?.saveMissedRecognitionScreenshot!=='function')return;
   Promise.resolve().then(()=>targetAdapter.saveMissedRecognitionScreenshot(target,{tag:'blocked',reason})).catch(()=>{});
  };
 };
 const continuation=services.continuation??new MatchContinuation({allowRematch:autoRematch!==false,brief:options.briefPostMatch===true,onRecovery:createContinuationRecoveryHandler({status:(...args)=>status(...args)})});
 let stopAfterMatch=options.stopAfterMatch===true;
 if(stopAfterMatch){
  continuation.setStopAfterMatch?.(true);
  log.line('本场结束后不再继续');
 }
 const onStopAfterMatch=()=>{
  stopAfterMatch=!stopAfterMatch;
  continuation.setStopAfterMatch?.(stopAfterMatch);
  log.line(stopAfterMatch?'本场结束后不再继续':'已撤销，本场结束后将继续');
 };
 const detachShortcut=attachStopAfterMatchShortcut({
  stdin:options.stdin??process.stdin,
  onStopAfterMatch,
  onInterrupt:stop,
 });
 const southMode=options.south===true||(options.scheduledWinds??GAME.scheduledWinds)===2;
 const startFlow=services.startFlow??new StartFlow({bronze:options.briefPostMatch===true,gold:options.goldRoom===true,jade:options.jadeRoom===true,south:southMode,onRecovery:(action,seconds=10)=>{
  const label=startActionName[action]??action;
  notifier.notifyRetryFailure({action,reason:`开局操作${seconds}秒未推进，已重试：${label}`,key:`retry:startflow:${action}`});
  return status(`开局操作${seconds}秒未推进，已重试上一个动作：${label}`,{},false);
 }});
 const base=resolve(options.directory??join(GAME.runtimeRoot??ROOT,'test-evidence/resident'));
 await mkdir(base,{recursive:true});await mkdir(join(GAME.runtimeRoot??ROOT,'queue'),{recursive:true});
 const lockPath=services.lockPath??join(GAME.runtimeRoot??ROOT,'queue/resident.lock'),lock=await acquireProcessLock(lockPath,String(process.pid));
 const fastStart=options.fastStart===true||options.singleMatch===true;
 const resolvedRoomTier=typeof options.roomTier==='string'&&options.roomTier?options.roomTier
  :options.jadeRoom?'jade':(options.goldRoom||options.briefPostMatch||options.room==='silver')?'gold':'unknown';
 const hasRoom=options.autoStart===true||options.briefPostMatch===true||options.goldRoom===true||options.jadeRoom===true||
  options.startupArgs?.some(a=>['-b','-s','-g','-t'].includes(a))===true;
 let capture,adapter,bound,stateWindowId,state=new WaitingState(options.initialScores),runNumber=0,foregroundId=null,matchCompleted=false,postMatchFlow=false,startupFailure=null;
 let explicitWindowId=Number.isSafeInteger(options.windowId)&&options.windowId>0?options.windowId:null;
 let targetWindowId=explicitWindowId;
 const blockedRestartAfterMs=Number.isFinite(options.blockedRestartAfterMs)&&options.blockedRestartAfterMs>0?options.blockedRestartAfterMs:10*60*1000;
 const maxBlockedRestarts=Number.isInteger(options.maxBlockedRestarts)&&options.maxBlockedRestarts>=0?options.maxBlockedRestarts:1;
 const restartWaitMs=Number.isFinite(options.restartWaitMs)&&options.restartWaitMs>=0?options.restartWaitMs:1000;
 let blockedSince=null,blockedReason=null,blockedRestartCount=0,blockedRestartLimitNotified=false;
 let activePlayAbort=null,activePlayTimer=null,pendingRestartTarget=null,lastKnownWindows=[],lastBoundWindow=null;
 let currentAccount=typeof options.account==='string'&&options.account.trim()?options.account.trim():null;
 if(currentAccount){log.setAccount(currentAccount,{announce:false});notifier.setAccount?.(currentAccount);}
 const onAccountRecognized=name=>{
  const clean=typeof name==='string'&&name.trim()?name.trim():null;
  if(!clean||clean===currentAccount)return;
  currentAccount=clean;
  log.setAccount(clean);
  notifier.setAccount?.(clean);
 };
 const statusLog=new ResidentStatusLog(log);
 let lastStatusEvidence=null;
 const status=async(message,extra={},waiting=true)=>{
  const group=message==='正在恢复雀魂窗口（不激活）'||message.startsWith('等待恢复：')?'window-recovery':null;
  statusLog.set(message,waiting,group);
  const acctExtra=currentAccount?{account:currentAccount}:{};
  const evidenceKey=JSON.stringify([message,extra.reason,extra.code,currentAccount]);
  if(evidenceKey!==lastStatusEvidence){
   lastStatusEvidence=evidenceKey;
   appendEvidence(join(base,'resident-events.jsonl'),JSON.stringify({at:new Date().toISOString(),pid:process.pid,...acctExtra,message,...extra})+'\n');
  }
  await writeFile(join(base,'status.json'),JSON.stringify({pid:process.pid,updatedAt:new Date().toISOString(),engine,...acctExtra,message,...extra},null,2),'utf8');
 };
 const handContinuity=new HandContinuity();
 const entryProgress=new OpeningEntryProgress();
 const enginePool=services.enginePool??new PersistentEnginePool();
 let retainedMatchArchive=null;
 let restartFromLobby=false;
 let plainLobbySince=null;
 let lastMatchRound=null;
 let rematchGuard=null;
 let snapshotRiverWait=null;
 const close=async()=>{if(adapter?.lastMatchArchive)retainedMatchArchive=adapter.lastMatchArchive;try{await adapter?.close();}finally{try{await capture?.close();}finally{adapter=null;capture=null;bound=null;}}};
 const clearPlayBlockedTimer=()=>{if(activePlayTimer){clearTimeout(activePlayTimer);activePlayTimer=null;}};
 const clearBlocked=()=>{blockedSince=null;blockedReason=null;blockedRestartLimitNotified=false;clearPlayBlockedTimer();};
 const notifyRestartLimitOnce=()=>{
  if(blockedRestartLimitNotified)return;
  blockedRestartLimitNotified=true;
  const msg='连续阻塞已达10分钟，但已达自动重启上限（最多1次），请手动处理';
  notifier.notifyBlocked({reason:msg,key:'blocked:restart-limit'});
  void status(msg,{blockedRestartCount,maxBlockedRestarts});
 };
 const schedulePlayBlockedTimer=()=>{
  clearPlayBlockedTimer();
  if(!activePlayAbort||activePlayAbort.signal.aborted||blockedSince===null)return;
  const remain=Math.max(0,blockedRestartAfterMs-(performance.now()-blockedSince));
  activePlayTimer=setTimeout(()=>{
   activePlayTimer=null;
   if(!activePlayAbort||activePlayAbort.signal.aborted||blockedSince===null||signal.aborted)return;
   if(blockedRestartCount>=maxBlockedRestarts){notifyRestartLimitOnce();return;}
   activePlayAbort.abort(Object.assign(Error('连续阻塞已达阈值，触发自动重启雀魂'),{code:'BLOCKED_TIMEOUT_RESTART',reason:blockedReason}));
  },remain);
  activePlayTimer.unref?.();
 };
 const noteBlocked=(reason,key=null)=>{
  if(signal.aborted)return;
  if(key==='blocked:restart-game'||key==='blocked:restart-limit')return;
  if(reason&&isTransientBlockedReason(reason))return;
  if(blockedSince===null)blockedSince=performance.now();
  if(reason)blockedReason=reason;
  if(activePlayAbort&&!activePlayAbort.signal.aborted)schedulePlayBlockedTimer();
 };
 notifier.onBlockedActivity=({reason,key}={})=>{noteBlocked(reason,key);};
 notifier.onProgress=()=>{clearBlocked();};
 const performGameRestart=async(win,{reason,directory=null,countAsBlockedRestart=false})=>{
  if(countAsBlockedRestart)blockedRestartCount++;
  clearBlocked();
  const oldWindowId=win?.id??null;
  const preRestartWindows=await discover().catch(()=>lastKnownWindows);
  lastKnownWindows=Array.isArray(preRestartWindows)?preRestartWindows:lastKnownWindows;
  const preExistingOtherIds=new Set(lastKnownWindows.map(w=>w.id).filter(id=>id!==oldWindowId));
  notifier.notifyBlocked({reason,key:'blocked:restart-game'});
  await status(reason,directory?{directory}:{});
  const restarted=await (services.restartGame??restartGame)(win);
  await close();
  handContinuity.clear();
  entryProgress.reset();
  rematchGuard=null;
  snapshotRiverWait=null;
  state=new WaitingState(options.initialScores);
  postMatchFlow=false;
  continuation.finish?.();
  startFlow.reset();
  restartFromLobby=hasRoom;
  foregroundId=null;
  stateWindowId=null;
  lastBoundWindow=null;
  pendingRestartTarget={oldWindowId,preExistingOtherIds,wasExplicit:explicitWindowId!==null,startedAt:performance.now()};
  targetWindowId=null;
  await status('雀魂已重启，正在等待新游戏窗口',{restarted,...(directory?{directory}:{})});
  return restarted;
 };
 const maybeRestartFromOuterBlock=async(win)=>{
  if(signal.aborted||blockedSince===null||!win)return false;
  if(performance.now()-blockedSince<blockedRestartAfterMs)return false;
  if(blockedRestartCount>=maxBlockedRestarts){notifyRestartLimitOnce();return false;}
  await performGameRestart(win,{reason:'连续阻塞已达10分钟，正在自动重启雀魂（最多一次）',countAsBlockedRestart:true});
  return true;
 };
 try{
  const power=await Promise.resolve().then(()=>(services.checkPowerSource??checkBatteryPower)()).catch(()=>({onBattery:false}));
  if(power?.onBattery===true){
   await status('提示：当前未连接电源，正在使用电池供电',{onBattery:true},false);
  }
  await status(fastStart?'快速接管模式：直接识别当前局面':(hasRoom?'准备进入开局流程':'等待进入对局'));
  while(!signal.aborted){
   const cycleStart=performance.now();
   try{
    const windows=await discover();
    lastKnownWindows=windows;
    let window=null;
    if(pendingRestartTarget){
     const freshCandidates=windows.filter(w=>w.id!==pendingRestartTarget.oldWindowId&&!pendingRestartTarget.preExistingOtherIds.has(w.id));
     const freshVisible=freshCandidates.find(w=>!w.minimized)??null;
     if(freshVisible){
      targetWindowId=freshVisible.id;
      if(pendingRestartTarget.wasExplicit)explicitWindowId=freshVisible.id;
      pendingRestartTarget=null;
      clearBlocked();
      await status(`已绑定重启后的新雀魂窗口：HWND ${freshVisible.id}`,{windowId:freshVisible.id},false);
      window=freshVisible;
     }else{
      foregroundId=null;
      const freshMin=freshCandidates.find(w=>w.minimized)??null;
      if(freshMin){
       await status('正在恢复雀魂窗口（不激活）');
       const focus=services.focus??(await import('./focus-game.mjs')).focusGame;
       await focus(freshMin);
      }else{
       await status('等待重启后的新雀魂窗口');
      }
      await delay(pollDelay(performance.now()-cycleStart,options.pollMs),null,{signal}).catch(()=>{});
      continue;
     }
    }else{
     if(!explicitWindowId&&targetWindowId&&!windows.some(w=>w.id===targetWindowId)){
      targetWindowId=null;
     }
     window=selectGame(windows,targetWindowId);
     if(!window&&!targetWindowId&&windows.length>1){
      const chooser=services.selectWindow??((options.stdin??process.stdin)?.isTTY===true?promptSelectGameWindow:null);
      if(chooser){
       const picked=await chooser(windows,{stdin:options.stdin??process.stdin,stdout:process.stdout,signal});
       if(picked&&Number.isSafeInteger(picked.id)&&picked.id>0){
        targetWindowId=picked.id;
        await status(`已选择目标雀魂窗口：HWND ${picked.id}`,{windowId:picked.id},false);
        window=selectGame(windows,targetWindowId);
       }
      }
     }
    }
    if(!window){
     foregroundId=null;
     const targetMinimized=targetWindowId?windows.find(w=>w.id===targetWindowId&&w.minimized):(windows.length===1&&windows[0].minimized?windows[0]:null);
     if(targetMinimized){
      await status('正在恢复雀魂窗口（不激活）');
      const focus=services.focus??(await import('./focus-game.mjs')).focusGame;
      await focus(targetMinimized);
     }else if(targetWindowId&&!windows.some(w=>w.id===targetWindowId)){
      await status(`等待指定雀魂窗口（HWND ${targetWindowId}）`);
     }else await status(windows.length>1?'发现多个雀魂窗口，请手动选择目标窗口（可使用 --window <HWND> 或在前端界面选择）':'等待雀魂窗口');
    }
    else{
     if(!targetWindowId)targetWindowId=window.id;
     lastBoundWindow=window;
     if(foregroundId!==window.id){foregroundId=window.id;await status('已连接雀魂窗口，正在识别局面');}
     if(bound?.id!==window.id){await close();if(stateWindowId!==window.id){state=new WaitingState(options.initialScores);stateWindowId=window.id;}notifier.setWindow(window);capture=makeCapture(window,join(base,'waiting-frame.bmp'));
      adapter=makeAdapter(capture,window);adapter.restoreMatchArchive=retainedMatchArchive;await Promise.all([capture.ready,adapter.ready]);bound=window;}
     const waitingRematch=continuation.previousAction?.action==='REMATCH_CONFIRM';
     const probe=await adapter.inspect({phase:postMatchFlow?'post_match':'probe',...(postMatchFlow?{afterRematch:continuation.previousAction?.action==='REMATCH'}:{readOpening:true,auto_meld_count:true,readTableScores:true,...(waitingRematch?{checkPostMatchLobby:true}:{})}),persistEvidence:false});
     const probeMatchResult=extractMatchResultInfo(probe);
     if(probeMatchResult){
      notifier.notifyMatchEnded({matchResult:probeMatchResult,frame:probe});
     }
     let matchResultText;reportMatchResult(probe,text=>{matchResultText=text;});
     if(matchResultText){
      await status(matchResultText,{},false);
      notifier.notifyMatchEnded({matchResult:probeMatchResult,summary:matchResultText,frame:probe});
     }
     let screenshotText;reportSavedScreenshot(probe.result_page?.screenshot,text=>{screenshotText=text;});
     if(screenshotText)await status(screenshotText,{},false);
     for(const path of probe.result_page?.additional_screenshots??[]){
      let text;reportSavedScreenshot(path,value=>{text=value;});
      if(text)await status(text,{},false);
     }
     const returnedToLobby=(postMatchFlow||waitingRematch)&&probe.start_page?.page==='lobby'&&probe.start_page.controls?.RANK&&
      !Object.keys(probe.terminal_phase?.controls??{}).length;
     if(returnedToLobby&&!stopAfterMatch&&continuation.previousAction?.action==='REMATCH'){
      // Keep looking for the dialog during the lobby's normal two-second
      // settling interval; one transitional frame must not cancel rematching.
      const at=probe.capturedAt??Date.now();
      plainLobbySince??=at;
      if(at-plainLobbySince<2000){
       await delay(pollDelay(performance.now()-cycleStart,options.pollMs),null,{signal}).catch(()=>{});continue;
      }
     }else plainLobbySince=null;
     if(returnedToLobby){
      plainLobbySince=null;
      rematchGuard=null;
      snapshotRiverWait=null;
      if(!autoRematch||stopAfterMatch){matchCompleted=true;break;}
      postMatchFlow=false;continuation.finish();state=new WaitingState(options.initialScores);
      restartFromLobby=hasRoom;
      startFlow.reset();
      await status(restartFromLobby?'已返回大厅，重新进入开局流程':'已返回大厅，等待进入对局',{},false);
     }
     const phase=returnedToLobby?'lobby':postMatchFlow?'match_end':state.observe(probe);
     if(rematchGuard?.active&&phase!=='in_game'&&phase!=='entry_pending'){
      rematchGuard.leftOldTableAt??=(probe.capturedAt??Date.now());
     }
     if(phase==='entry_pending'){
      const r=probe.round,missing=[];
      if(!Number.isInteger(r?.wind)||r.wind<0||r.wind>3)missing.push('场风');
      if(!Number.isInteger(r?.hand_number?.value)||r.hand_number.value<1||r.hand_number.value>GAME.players)missing.push('局数');
      if(!Number.isInteger(r?.counters?.honba)||r.counters.honba<0)missing.push('本场');
      if(!r?.seat_identity?.verified||positions.map(p=>r.seat_identity.seats?.[p]).sort().join(',')!==GAME.seats.join(','))missing.push('座位');
      const reason=missing.join('、');
      // Do not report a transient dealing frame as a blockage.
      const repeated=state.pendingEntryId&&state.pendingEntryId!==probe.id;
      state.pendingEntryId=probe.id;
      const now=performance.now();
      state.pendingEntrySince??=now;
      if(repeated)noteBlocked('已识别牌桌，等待读清：'+reason);
      if(now-state.pendingEntrySince>=5000&&(state.pendingEntryShotAt==null||now-state.pendingEntryShotAt>=60000)){
       state.pendingEntryShotAt=now;
       try{
        const saved=await adapter.saveMissedRecognitionScreenshot?.(probe,{tag:'entry_pending',reason});
        if(saved)await status(`等待读清超过5秒，已保存诊断截图：${saved}`,{reason,screenshot:saved},false);
       }catch{}
      }
      await status(repeated?'已识别牌桌，等待读清：'+reason:'局面尚未识别完整，继续识别当前局',
       {reason,observationId:probe.id,round:r,handCount:probe.hand?.tiles?.length},false);
      if(repeated&&await maybeRestartFromOuterBlock(window)){
       await delay(restartWaitMs,null,{signal}).catch(()=>{});continue;
      }
      await delay(pollDelay(performance.now()-cycleStart,options.pollMs),null,{signal}).catch(()=>{});continue;
     }
     state.pendingEntryId=null;
     state.pendingEntrySince=null;
     state.pendingEntryShotAt=null;
     if(continuation.previousAction?.action==='REMATCH_CONFIRM'&&phase!=='in_game'){
      await continuation.step(probe,adapter);
      await delay(250,null,{signal}).catch(()=>{});continue;
     }
     if(phase!=='match_end'&&!rematchGuard?.active)continuation.finish?.();
     if(phase==='match_end'){
      clearBlocked();
      rematchGuard=null;
      snapshotRiverWait=null;
      restartFromLobby=false;
      entryProgress.reset();
      handContinuity.clear();startFlow.finish();
      postMatchFlow=true;
      if(stopAfterMatch)continuation.setStopAfterMatch?.(true);
      if(!stopAfterMatch&&autoRematch===false&&!options.finishResults){matchCompleted=true;break;}
      const action=await continuation.step(probe,adapter);
      if(action==='FINISHED'){matchCompleted=true;break;}
      let finalScreenshotText;reportSavedScreenshot(probe.result_page?.screenshot,text=>{finalScreenshotText=text;});
      const finalMatchResult=extractMatchResultInfo(probe)??extractMatchResultInfo(finalScreenshotText);
      if(finalMatchResult)notifier.notifyMatchEnded({matchResult:finalMatchResult,frame:probe});
      if(finalScreenshotText)await status(finalScreenshotText,{},false);
      for(const path of probe.result_page?.additional_screenshots??[]){
       let text;reportSavedScreenshot(path,value=>{text=value;});
       if(text)await status(text,{},false);
      }
      if(action==='REMATCH_CONFIRM'){
       postMatchFlow=false;
       state=new WaitingState(options.initialScores);
       rematchGuard={active:true,endedRound:lastMatchRound,leftOldTableAt:null};
      }
      if(action)await status(`终局操作已发送：${{CONFIRM:'确认',REMATCH:'再来一局',REMATCH_CONFIRM:'确认',REMATCH_CANCEL:'取消再来一局',EXIT:'确认退出'}[action]}`,{},false);
     }
     else if(phase==='in_game'){
      restartFromLobby=false;
      startFlow.finish();
      if(!rematchGuard?.active)continuation.beginGame?.();
      if(!state.reportedInGame&&!rematchGuard?.active){state.reportedInGame=true;await status('已进入对局，正在识别当前局面');}
      const frame=probe.entryTable?probe:await adapter.inspect({meld_count:0,phase:'auto',auto_meld_count:true,readTableScores:true,persistEvidence:false});
      const continuing=handContinuity.get(frame);
      let opening;
      if(continuing)opening={seats:continuing.seats,wind:continuing.wind,context:continuing.session.context};
      else if(handContinuity.state){await delay(pollDelay(performance.now()-cycleStart,options.pollMs),null,{signal}).catch(()=>{});continue;}
      else try{opening=state.opening(frame);}catch(error){
       if(error instanceof TypeError||error instanceof ReferenceError)throw error;
       let reason=error.message;
       const allowSnapshot=allowRematchSnapshotRecovery(frame,rematchGuard,frame.capturedAt??Date.now());
       if(!allowSnapshot){
        // Post-REMATCH_CONFIRM transitional residual of the just-ended table:
        // ignore without mid-hand snapshot recovery or blocked-entry alerts.
        await delay(pollDelay(performance.now()-cycleStart,options.pollMs),null,{signal}).catch(()=>{});continue;
       }
       if(canRecoverOpening(frame,error)){
        const allRiversComplete=positions.every(p=>frame.rivers?.[p]?.complete===true);
        if(!allRiversComplete){
         const nowMs=Number.isFinite(frame.capturedAt)?frame.capturedAt:Date.now();
         const rKey=JSON.stringify(roundIdentity(frame));
         if(!snapshotRiverWait||snapshotRiverWait.roundKey!==rKey){
          snapshotRiverWait={roundKey:rKey,frames:1,since:nowMs};
         }else{
          snapshotRiverWait.frames++;
         }
         if(snapshotRiverWait.frames<=3&&nowMs-snapshotRiverWait.since<500){
          await delay(Math.min(50,options.pollMs??50),null,{signal}).catch(()=>{});continue;
         }
        }
        snapshotRiverWait=null;
        try{
         const snapshot=snapshotRecovery(frame),r=roundIdentity(frame);
         const scores=[...state.initialScores],sticks=frame.round.counters.riichi_sticks;
         scores[0]-=sticks*1000;
         opening={wind:r.wind,context:{...initialContext(r,scores,{roomTier:resolvedRoomTier}),riichi_sticks:sticks,source:'estimated-midgame-points',estimated:true},autoOpening:true,snapshotStart:false,snapshotMeldCount:frame.own_melds.groups.length};
         snapshot.assumptions.push('起始点数未取得时暂用默认点数，供托暂从东家扣除');
         await status('正在确认当前局面',{assumptions:snapshot.assumptions});
        }catch(recoveryError){
         if(recoveryError instanceof TypeError||recoveryError instanceof ReferenceError)throw recoveryError;
         reason+='；当前局面接入失败：'+recoveryError.message;
        }
       }
       if(!opening){
        const blocked=entryProgress.observe(frame,reason);
        if(blocked){
         noteBlocked(`未接入对局：${reason}`);
         notifier.notifyBlocked({reason:`未接入对局：${reason}`,key:`blocked:entry:${reason}`,frame});
        }
        await status(blocked?'未接入对局：'+reason:'局面尚未识别完整，继续识别当前局',{reason,code:error.code??'INCOMPLETE_OBSERVATION',
         entryBlocked:blocked,
         observationId:frame.id,capturedAt:frame.capturedAt,recognition:{round:frame.round,hand:frame.hand,dora:frame.dora,
          rivers:frame.rivers,own_melds:frame.own_melds,opponent_melds:frame.opponent_melds,kita:frame.kita,time_reserve:frame.time_reserve,controls:frame.controls}});
        if(blocked&&await maybeRestartFromOuterBlock(window)){
         await delay(1000,null,{signal}).catch(()=>{});continue;
        }
       }
      }
      if(opening){
       clearBlocked();
       rematchGuard=null;
       snapshotRiverWait=null;
       continuation.beginGame?.();
       entryProgress.reset();
       const round=roundIdentity(frame),directory=continuing?.directory??join(base,`${new Date().toISOString().replace(/[:.]/g,'-')}-${++runNumber}`);
       if(round)lastMatchRound=round;
       const openingWithTier=opening?.context?{...opening,context:{...opening.context,room_tier:opening.context.room_tier&&opening.context.room_tier!=='unknown'?opening.context.room_tier:resolvedRoomTier}}:opening;
       const config={...openingWithTier,window,directory,executable:engine.executable,naku:options.naku!==false,
        ...(currentAccount?{account:currentAccount}:{}),
        durationMs:options.durationMs??24*60*60*1000,maxActions:1000};
       await mkdir(directory,{recursive:true});await writeFile(join(directory,'config.json'),JSON.stringify(config,null,2),'utf8');
       await status('已接入本局，等待首个可操作时点',{directory},false);
       // Transfer the already-ready workers instead of restarting recognition at the first turn.
       capture.transientPath=null;
       if(!continuing)notifier.resetMatch();
       notifier.setWindow(window);
       const runtime={capture,adapter,continuing,handContinuity,notifier,enginePool,onAccountChanged:onAccountRecognized,entryFrame:continuing?null:frame,reuseAfterMatch:true};capture=null;adapter=null;bound=null;
       runtime.adapter.beginMatchArchive=!continuing;runtime.adapter.restoreMatchArchive=null;runtime.adapter.lastMatchArchive=null;retainedMatchArchive=null;
       if(!continuing)runtime.adapter.beginMatchObservationLog?.(frame?.capturedAt);
       let ended=false,abnormalEnd=false,roundReset=false,historyCorrupted=false,endReason=null,rediscover=false,restartedInPlay=false;
       const playAbort=new AbortController();
       const onOuterAbort=()=>playAbort.abort(signal.reason);
       if(signal.aborted)playAbort.abort(signal.reason);
       else signal.addEventListener('abort',onOuterAbort,{once:true});
       activePlayAbort=playAbort;
       if(blockedSince!==null)schedulePlayBlockedTimer();
       try{
        const result=await play({...config,signal:playAbort.signal,runtime});
        if(playAbort.signal.aborted&&playAbort.signal.reason?.code==='BLOCKED_TIMEOUT_RESTART'&&!signal.aborted){
         throw playAbort.signal.reason;
        }
        lastMatchRound=roundIdentity(runtime.adapter?.latest)??lastMatchRound;
        ended=result.status==='match_ended';
        abnormalEnd=ended&&result.abnormal===true;
        roundReset=result.status==='round_reset';
        endReason=result.reason??null;
        if(ended||roundReset)clearBlocked();
        const msg=abnormalEnd
         ?(endReason==='returned_to_lobby'?'检测到已返回大厅（非正常终局）':'检测到已离开牌桌（非正常终局）')
         :ended
          ?(autoRematch===false&&!stopAfterMatch?'整场对局结束':'整场对局结束，准备处理结算页面')
          :roundReset
           ?'检测到新对局或非连续换局，重新接入当前局面'
           :'正在恢复当前局面';
        await status(msg,{directory,result},!ended&&!roundReset);
        if(ended&&abnormalEnd){
         notifier.notifyMatchEnded({
          summary:msg,
          frame:runtime.adapter?.latest??null,
         });
        }
       }
       catch(error){
        if(error.code==='INPUT_HELPER_CONFLICT')throw error;
        const isBlockedTimeout=error?.code==='BLOCKED_TIMEOUT_RESTART'||(playAbort.signal.aborted&&playAbort.signal.reason?.code==='BLOCKED_TIMEOUT_RESTART');
        rediscover=isBlockedTimeout||/rediscovery required|game restart required/.test(error.message);
        historyCorrupted=/actual hand conflicts with public tiles|COMMITTED_PREFIX_CONFLICT|Bot discard absent from visible hand/i.test(error.message);
        if(isBlockedTimeout&&!signal.aborted){
         restartedInPlay=true;
         await performGameRestart(window,{reason:'连续阻塞已达10分钟，正在自动重启雀魂（最多一次）',directory,countAsBlockedRestart:true});
        }else if(/game restart required/.test(error.message)&&!signal.aborted){
         restartedInPlay=true;
         await performGameRestart(window,{reason:'游戏画面连续60秒不变，正在自动重启雀魂',directory,countAsBlockedRestart:false});
        }else await status(`正在恢复当前局面：${error.message}`,{directory});
       }finally{
        activePlayAbort=null;clearPlayBlockedTimer();
        signal.removeEventListener('abort',onOuterAbort);
       }
       if(restartedInPlay){
        await delay(restartWaitMs,null,{signal}).catch(()=>{});continue;
       }
       if(ended||roundReset||historyCorrupted)handContinuity.clear();
       if(runtime.postMatchReady){
        capture=runtime.capture;adapter=runtime.adapter;bound=window;
        adapter.bindAbortSignal?.(signal);
        adapter.onModalStatus=message=>log.line(message);
        adapter.onAccountChanged=name=>{onAccountRecognized(name);};
        adapter.onSavedScreenshot=message=>{const mr=extractMatchResultInfo(message);if(mr)notifier.notifyMatchEnded({matchResult:mr,frame:adapter.latest??null});log.line(message,false,'result');};
        attachBlockedCapture(adapter);
       }
       retainedMatchArchive=runtime.adapter?.lastMatchArchive??retainedMatchArchive;
       if(ended&&((abnormalEnd&&(stopAfterMatch||autoRematch===false))||(!stopAfterMatch&&autoRematch===false&&!options.finishResults))){matchCompleted=true;break;}
       // Rebind without forgetting the rejected round; do not repeatedly submit its initial action.
       state=new WaitingState(options.initialScores);
       const enterPostMatch=ended&&!abnormalEnd;
       state.postMatch=enterPostMatch;
       postMatchFlow=enterPostMatch;
       if(enterPostMatch&&stopAfterMatch)continuation.setStopAfterMatch?.(true);
       if(abnormalEnd||roundReset){
        continuation.finish();
        if(abnormalEnd){
         startFlow.reset();
         restartFromLobby=endReason==='returned_to_lobby'&&hasRoom;
        }
       }
       if(signal.aborted)break;
       if(rediscover){await delay(1000,null,{signal}).catch(()=>{});continue;}
       if(!capture){
        capture=makeCapture(window,join(base,'waiting-frame.bmp'));
        adapter=makeAdapter(capture,window);adapter.restoreMatchArchive=retainedMatchArchive;await Promise.all([capture.ready,adapter.ready]);bound=window;
       }
       adapter.restoreMatchArchive=retainedMatchArchive;
      }
     }else{
      clearBlocked();
      snapshotRiverWait=null;
      entryProgress.reset();
      const allowStartFlow=hasRoom&&(!fastStart||restartFromLobby);
      const action=allowStartFlow?await startFlow.step(probe,adapter):null;
      if(action)await status(`开局操作已发送：${startActionName[action]} (${startFlow.index}/${startFlow.actions.length})`,{},false);
      else if(!allowStartFlow||startFlow.finished||startFlow.index===startFlow.actions.length)
       await status(phase==='settlement'?'正在读取结算':state.round?'局面暂未识别清楚，继续识别当前局':'等待进入对局');
     }
    }
   }catch(error){if(error.name==='AbortError'||signal.aborted)break;if(['STARTUP_CHECK_FAILED','NO_PROGRESS_LIMIT','INPUT_HELPER_CONFLICT'].includes(error.code)){notifier.notifyBlocked({reason:`运行中止：${error.message}`,key:`blocked:code:${error.code}`});throw error;}noteBlocked(`等待恢复：${error.message}`);notifier.notifyBlocked({reason:`等待恢复：${error.message}`,key:`blocked:recover:${error.message}`});await status(`等待恢复：${error.message}`);try{await close();}catch{}if(await maybeRestartFromOuterBlock(lastBoundWindow)){await delay(1000,null,{signal}).catch(()=>{});continue;}}
   if(!signal.aborted)await delay(pollDelay(performance.now()-cycleStart,options.pollMs),null,{signal}).catch(e=>{if(e.name!=='AbortError')throw e;});
  }
 }catch(error){startupFailure=error;throw error;}finally{
  clearPlayBlockedTimer();
  detachShortcut();
  handContinuity.clear();statusLog.close();
  discovery?.close();
  notifier.close?.();
  let cleanupError;
  try{await enginePool.closeAll({force:!!signal.aborted});}catch(error){cleanupError??=error;}
  try{await close();}catch(error){cleanupError??=error;}
  try{await lock.close();}finally{await unlink(lockPath);}
  await status(startupFailure?startupFailure.message:(matchCompleted?'整场对局已结束，':'')+'听风执牌已停止',{status:startupFailure?'startup_failed':matchCompleted?'match_ended':'stopped',...(cleanupError?{cleanupError:cleanupError.message}:{})},false);
  if(startupFailure)startupFailure.reported=true;
  if(!options.signal){process.off('SIGINT',stop);process.off('SIGTERM',stop);}
  if(cleanupError&&!startupFailure)throw cleanupError;
 }
}
