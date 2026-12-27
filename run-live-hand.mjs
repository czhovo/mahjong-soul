import {captureWithDecisionTimer,isOwnDecisionFrame} from './search-budget.mjs';
import {reconnectAdapter} from './hand-continuity.mjs';
import {GAME,remainingHands} from './game-rules.mjs';
import {saveStatus,flushEvidence,appendEvidence} from './background-evidence.mjs';
import {resolveNineTerminals} from './nine-terminals.mjs';
import {KokushiRoute} from './kokushi-route.mjs';
import {automaticNorthDraw,isDamaTenpaiNorthDraw} from './auto-kita-effect.mjs';
import {isManualNorthOnly,disableAutoNorthIfNeeded,resetOpponentKokushiThreat} from './auto-kita.mjs';
import {isDefenseRoute} from './decision-metrics.mjs';
import {declaredSeats} from './confirmed-riichi.mjs';
import {visibleActions} from './visible-actions.mjs';
import {decisionPolicy} from './action-policy.mjs';
import {OpeningScoreRetry} from './opening-score-retry.mjs';
import {readFile,writeFile,mkdir,open,unlink,rename} from 'node:fs/promises';
import {verifyEngineBuild} from './engine-builds.mjs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {NativeCapture} from './native-capture.mjs';
import {ContinuousCapture} from './continuous-capture.mjs';
import {ClientAdapter} from './client-adapter.mjs';
import {TingfengSession} from './bridge.mjs';
import {PersistentEnginePool} from './engine-exchange.mjs';
import {LiveCycle} from './live-cycle.mjs';
import {verifyDiscard} from './discard-verification.mjs';
import {roundIdentity,AbnormalBoundaryTracker} from './round-boundary.mjs';
import {nextOpening,estimatedNextOpening,isAbortiveDrawTransition} from './next-opening.mjs';
import {checkpointReplacer} from './checkpoint-json.mjs';
import {cleanupRuntime} from './runtime-cleanup.mjs';
import {acquireProcessLock} from './process-lock.mjs';
import {SettlementCollector,finalizePassiveSettlement} from './passive-settlement.mjs';
import {tableScoreSettlement,snapshotPointContext} from './table-score-settlement.mjs';
import {TerminalLog,actionName,emitUiEvent,reactionTile} from './terminal-log.mjs';
import {buildActionOffers,buildLiveTableSummary,analyzeHandProfile,buildThoughtMonologue} from './ui/live-analysis.mjs';
import {waitHistory} from './wait-details.mjs';
import {snapshotRecovery} from './snapshot-recovery.mjs';
import {acquireStart} from './acquire-start.mjs';
import {holdDecisionFocus} from './decision-focus.mjs';
import {SearchBudget} from './search-budget.mjs';
import {WindowsNotifier,formatRoundLabel,parseWinScreenshotInfo,mergeOwnWinInfo,extractMatchResultInfo,classifyHandOutcome} from './windows-notify.mjs';

const ROOT=dirname(fileURLToPath(import.meta.url));
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

// Configuration is a visible, manually verified first-turn checkpoint, not
// permission to resume an unknown pending input or invent missed events.
export function validateOpening(config,frame){
 const {seats,hand,draw,rivers,context}=config;
 if(!frame.hand?.complete||!same(frame.hand.tiles.map(t=>t.tile),[...hand,draw]))throw Error('Opening hand changed or incomplete');
 if(hand.length!==13||!same(Object.values(seats).sort(),GAME.seats))throw Error('Invalid opening checkpoint');
 const r=frame.round;
 if(!r?.seat_identity?.verified||!same(r.seat_identity.seats,seats)||r.wind!==config.wind||r.hand_number?.value!==context.hand_index||r.counters?.honba!==context.honba||r.counters?.riichi_sticks!==context.riichi_sticks)throw Error('Opening round changed');
 if(!frame.own_melds?.complete||frame.own_melds.groups.length)throw Error('Opening contains a meld');
 for(const p of GAME.positions){
  if(!frame.rivers?.[p]?.complete||!same(frame.rivers[p].tiles.map(t=>t.tile),rivers[p]))throw Error('Opening river changed');
  const expected=seats[p]<seats.self?1:0;
  if(rivers[p].length!==expected)throw Error('Only an observed first turn can start this runner');
  if(p!=='self'&&(!frame.opponent_melds?.[p]?.complete||frame.opponent_melds[p].groups.length))throw Error('Opening opponent meld');
 }
 if(r.remaining?.value!==(GAME.initialWall-1)-seats.self)throw Error('Opening wall count changed');
}

// The first accepted opening frame may already contain discards preceding
// our first turn. The live diff starts at that frame, so publish its visible
// prefix once before our draw, without reading synthetic opponent DRAWs.
export function openingRiverEvent(frame){
 const seats=frame.round.seat_identity.seats,requests=[];
 for(let seat=0;seat<seats.self;seat++){
  const pos=Object.keys(seats).find(p=>seats[p]===seat),river=frame.rivers[pos];
  if(!river?.complete)continue;
  for(const [i,t] of river.tiles.entries())if(!t.tracking)requests.push({state:`3 ${seat} ${t.sideways?'LIZHI':'PLAY'} ${t.tile}`,validact:null,riverIndex:t.row!=null&&t.column!=null?t.row*6+t.column:i});
 }
 return requests.length?{kind:'visible_public_events',frame:frame.id,source:'visible-opening-rivers',requests}:null;
}
export function validateResume(saved,frame){
 if(!saved?.decision?.output?.response?.startsWith('PLAY ')||!saved.decision.ledger)throw Error('Saved ordinary input required');
 const before=roundIdentity(saved.before),after=roundIdentity(frame);
 if(!before||!after||!same(before,after))throw Error('Interrupted hand identity changed');
 return verifyDiscard(saved.decision,saved.before,frame);
}

export async function runLiveHand(config){
 let continuing=config.runtime?.continuing;
 const handContinuity=config.runtime?.handContinuity;
 const initialAccount=config.account??config.runtime?.adapter?.accountName??null;
 const terminal=continuing?.terminal??new TerminalLog(undefined,{account:initialAccount});
 if(initialAccount)terminal.setAccount(initialAccount,{announce:false});
 const kokushiRoute=continuing?.session?.kokushiRoute??new KokushiRoute();
 const directory=resolve(config.directory);
 await mkdir(directory,{recursive:true});
 const showOpeningRiver=frame=>{
  const event=openingRiverEvent(frame);if(!event)return;
  terminal.event(event);
  appendEvidence(join(directory,'events.jsonl'),JSON.stringify({at:new Date().toISOString(),...event})+'\n');
 };
 const lockPath=join(GAME.runtimeRoot??ROOT,'queue','live-run.lock');await mkdir(dirname(lockPath),{recursive:true});
 const lock=await acquireProcessLock(lockPath,JSON.stringify({pid:process.pid,directory,startedAt:new Date().toISOString()}));
 let capture=config.runtime?.capture,recorder,adapter=config.runtime?.adapter,session,pump,originalInspect,matchEnded=false,roundReset=false;
 const sharedEnginePool=config.runtime?.enginePool??new PersistentEnginePool();
 const ownsEnginePool=!config.runtime?.enginePool;
 let decisionFocus=null,focusedNotice=null;
 async function releaseDecisionFocus(){
  const held=decisionFocus;decisionFocus=null;
  if(held)await held.release();
 }
 async function focusForButtons({startingSearch=false}={}){
  const notice=terminal.buttonNotice;
  if(notice!==focusedNotice){
   await releaseDecisionFocus();
   focusedNotice=notice;
  }else if(!startingSearch)return;
  if(!notice)return;
  decisionFocus??=holdDecisionFocus(adapter.window.id,config.signal);
  await decisionFocus.ready;
 }
 const settlements=continuing?.settlements??new SettlementCollector();
 let handWinInfo=null,otherWinType=null,lastObservedRemaining=null,emittedOwnWinKey=null;
 const emitOwnWinOnce=(winInfo,extra={})=>{
  if(process.env.MAJSOUL_UI_TELEMETRY!=='1'||!winInfo)return;
  const key=JSON.stringify([winInfo.han??null,winInfo.fu??null,winInfo.yaku??[],extra.delta??null,extra.roundLabel??null]);
  if(emittedOwnWinKey===key)return;
  emittedOwnWinKey=key;
  emitUiEvent('own_win_celebration',{
   han:winInfo.han??null,
   fu:winInfo.fu??null,
   yaku:Array.isArray(winInfo.yaku)?winInfo.yaku:[],
   yakuman:winInfo.yakuman===true||(Number.isInteger(winInfo.han)&&winInfo.han>=13),
   label:winInfo.label??null,
   delta:Number.isFinite(extra.delta)?extra.delta:null,
   roundLabel:extra.roundLabel??null,
  });
 };
 const notifier=config.runtime?.notifier??config.notifier??new WindowsNotifier({blockedDelayMs:4000});
 notifier.setWindow(config.window);
 const previousOnBlocked=notifier.onBlocked;
 notifier.onBlocked=({reason,frame})=>{
  const target=frame??adapter?.latest??pump?.rawFrame??null;
  if(!target||typeof adapter?.saveMissedRecognitionScreenshot!=='function')return;
  const savedTask=pump?.preserveMissedRecognitionFrame?.(target,reason);
  if(savedTask)return;
  Promise.resolve().then(async()=>{
   try{
    const saved=await adapter.saveMissedRecognitionScreenshot(target,{tag:'blocked',reason});
    if(saved&&pump)await pump.record({kind:'blocked_screenshot_saved',frame:target.id,reason,screenshot:saved});
   }catch{}
  });
 };
 const observeWinAndMatch=frame=>{
  const page=frame?.result_page;
  if(page?.kind==='own-win-settlement'){
   handWinInfo=mergeOwnWinInfo(handWinInfo,page);
   emitOwnWinOnce(handWinInfo);
  }else if(page?.kind==='other-win-settlement'&&(page.winType==='ron'||page.winType==='tsumo')){
   otherWinType=page.winType;
  }
  if(typeof page?.screenshot==='string'){
   const winParsed=parseWinScreenshotInfo(page.screenshot);
   if(winParsed){handWinInfo=mergeOwnWinInfo(handWinInfo,winParsed);emitOwnWinOnce(handWinInfo);}
  }
  for(const p of page?.additional_screenshots??[]){
   const winParsed=parseWinScreenshotInfo(p);
   if(winParsed){handWinInfo=mergeOwnWinInfo(handWinInfo,winParsed);emitOwnWinOnce(handWinInfo);}
  }
  const rem=frame?.round?.remaining?.value;
  if(Number.isInteger(rem))lastObservedRemaining=rem;
  const matchResult=extractMatchResultInfo(frame);
  if(matchResult)notifier.notifyMatchEnded({matchResult,frame});
 };
 const status={pid:process.pid,startedAt:new Date().toISOString(),status:'initializing',actions:0,...(terminal.account?{account:terminal.account}:{})};
 async function save(extra={}){
  Object.assign(status,extra,{updatedAt:new Date().toISOString()});
  saveStatus(join(directory,'status.json'),JSON.stringify(status,null,2));
 }
 try{
  status.engine=await verifyEngineBuild(config.executable);
  capture=config.runtime?.capture??new NativeCapture(config.window);await capture.ready;
  adapter=config.runtime?.adapter??new ClientAdapter({get_window_state:()=>capture.capture()},config.window);await adapter.ready;
  adapter.bindAbortSignal?.(config.signal);
  if(continuing)reconnectAdapter(continuing.pump.adapter,adapter);
  adapter.naku=config.naku!==false;
  adapter.kokushiRoute=kokushiRoute;
  adapter.onModalStatus=message=>terminal.line(message);
  adapter.onRoomModeChanged=rm=>terminal.line(`已从左上角房间名识别局制：${rm.label}（自动切换为${rm.scheduled_winds===2?'半庄战':'东风战'}）`,false,'opening');
  adapter.onAccountChanged=(name,info)=>{
   terminal.setAccount(name);
   notifier.setAccount?.(name);
   status.account=name;
   config.account=name;
   config.runtime?.onAccountChanged?.(name,info);
  };
  if(adapter.accountName){
   terminal.setAccount(adapter.accountName,{announce:false});
   notifier.setAccount?.(adapter.accountName);
   status.account=adapter.accountName;
  }
  adapter.onRecognitionStatus=message=>terminal.line(message,false,'recovery');
  adapter.onCallWaitDetected=event=>terminal.callWaitConfirmed(event);
  adapter.onCallWaitFastPass=record=>{
   if(record?.triggered===true){
    appendEvidence(join(directory,'events.jsonl'),JSON.stringify({at:new Date().toISOString(),kind:'call_wait_fast_pass',...record})+'\n');
   }
  };
  adapter.onSavedScreenshot=message=>{
   const winParsed=parseWinScreenshotInfo(message);
   if(winParsed)handWinInfo=mergeOwnWinInfo(handWinInfo,winParsed);
   const matchParsed=extractMatchResultInfo(message);
   if(matchParsed)notifier.notifyMatchEnded({matchResult:matchParsed,frame:adapter?.latest??null});
   terminal.line(message,false,'result');
  };
  if((!continuing&&!config.runtime?.adapter)||!adapter.searchBudget)adapter.searchBudget=SearchBudget.forEngine(status.engine);
  const scoreRetry=continuing?.scoreRetry??new OpeningScoreRetry();
  originalInspect=adapter.inspect;
  const inspect=originalInspect.bind(adapter);
  adapter.inspect=async (...args)=>{
   if(scoreRetry.active)args[0]={...(args[0]??{}),readTableScores:true};
   if((session?.context??config.context)?.is_last_scheduled_hand)args[0]={...args[0],readRiichiScores:true};
   const inspectButtons=async()=>{
    const frame=await inspect(...args);
    kokushiRoute.observe(frame,session);
    const selfRiichi=!!(session&&declaredSeats(session.requests).has(session.seat));
    if(!isManualNorthOnly(adapter,{riichi:selfRiichi})&&automaticNorthDraw(frame,adapter.autoKitaOutput,undefined,{riichi:selfRiichi}))terminal.buttonNotice=null;
    else terminal.observeButtons(frame);
    if(!terminal.buttonNotice&&decisionFocus)await releaseDecisionFocus();
    return frame;
   };
   let frame=await inspectButtons();
   const selfRiichiInspect=!!(session&&declaredSeats(session.requests).has(session.seat));
   frame=await resolveNineTerminals(frame,{inspect:inspectButtons,adapter,signal:config.signal,riichi:selfRiichiInspect,
    report:message=>{terminal.printButtonNotice(true);terminal.line(message);},
    record:event=>appendEvidence(join(directory,'events.jsonl'),JSON.stringify({at:new Date().toISOString(),...event})+'\n','utf8')});
   const corrected=scoreRetry.observe(frame,session?.context??config.context,session?.requests??[]);
   if(corrected){
    config.context=corrected;if(session)session.context=corrected;
    const seats=frame.round.seat_identity.seats,current=[];
    for(const p of GAME.positions)current[seats[p]]=frame.table_scores.scores[p].value;
    adapter.points=null;adapter.initializePoints(current,frame.round.counters.riichi_sticks,seats);
    terminal.scoreRef=terminal.line('牌桌中央点数已纠正（原点数 '+terminal.cited(terminal.scoreRef)+'）：'+GAME.positions.map(p=>`${({self:'自己',right:'下家',opposite:'对家',left:'上家'})[p]} ${current[seats[p]]}`).join(' / '));
   }
   terminal.callWaitPending=adapter.callWaitEvidence.pending;
   terminal.observe(frame,waitHistory(session),{deferDraw:true});
   for(const message of adapter.searchBudget.drain())terminal.budgetNotice(message);
   observeWinAndMatch(frame);
   // Observe all phases, including pending discard, own win and call animations.
   // An intervening non-overlay frame must not erase an already stable result.
   settlements.observe(frame,config.seats);
   // Stable settlement overlay is the result, without a central-score veto.
   const finalScores=settlements.candidate,ctx=session?.context??config.context;
   if(finalScores&&ctx?.scores){
    const roundKey=JSON.stringify([config.wind??0,config.seats,ctx.hand_index,ctx.honba]);
    terminal.settlement(finalScores,ctx,roundKey);
    const selfSeat=finalScores.seats?.self;
    const selfRiichi=Number.isInteger(selfSeat)&&declaredSeats(session?.requests).has(selfSeat);
    const selfDelta=Number.isInteger(selfSeat)&&Number.isInteger(finalScores.scores?.[selfSeat])&&Number.isInteger(ctx.scores?.[selfSeat])
     ?finalScores.scores[selfSeat]-ctx.scores[selfSeat]:null;
    if(handWinInfo||classifyHandOutcome({result:finalScores,context:ctx,ownWin:handWinInfo,otherWinType,selfRiichi})==='own_win'){
     emitOwnWinOnce(handWinInfo??{label:'和了',yaku:[]},{delta:selfDelta,roundLabel:formatRoundLabel(ctx,config.wind??0)});
    }
    notifier.notifyHandEnded({
     roundKey,
     roundLabel:formatRoundLabel(ctx,config.wind??0),
     result:finalScores,
     context:ctx,
     ownWin:handWinInfo,
     otherWinType,
     selfRiichi,
     remaining:lastObservedRemaining,
     frame,
    });
   }
   return frame;
  };
  // With a recognized entry frame, print the opening before initializing input.
  // sendClickUnlocked already awaits prepareOutput before publishing any input.
  if(!config.runtime?.entryFrame)await adapter.prepareOutput();
  adapter.searchBudget.report=message=>terminal.budgetNotice(message);
  recorder=new ContinuousCapture(()=>captureWithDecisionTimer(capture,adapter.searchBudget,adapter.searchBudget.inSearch,adapter.searchBudget.report),join(directory,'captures'));
  recorder.start({durationMs:(config.durationMs??300000)+60000,intervalMs:100,
   onPriorityFrame:state=>adapter.dismissModal(state),
   onCaptureState:async event=>appendEvidence(join(directory,'events.jsonl'),JSON.stringify({at:new Date().toISOString(),...event})+'\n','utf8')});
  adapter.captureSource=recorder;adapter.captureSequence=0;
  const runEnd=performance.now()+(config.durationMs??300000);let handsCompleted=continuing?.handsCompleted??0;
  if(!continuing&&config.autoOpening){
   const start=await acquireStart(()=>adapter.inspect({meld_count:0,phase:'auto',auto_meld_count:true,readTableScores:true}),config,{until:runEnd,signal:config.signal,firstFrame:config.runtime?.entryFrame});
   if(start.opening)config={...config,...start.opening,openingFrame:start.frame};
   else{
    try{config.context=snapshotPointContext(start.frame,start.snapshot,config.context);}catch{config.context={...config.context,estimated:true,source:'estimated-midgame-points'};}
    if(config.context?.estimated)start.snapshot.assumptions.push('点数暂用估计值，待可见结算校正');
    config={...config,seats:start.frame.round.seat_identity.seats,openingFrame:start.frame,snapshot:start.snapshot,snapshotStart:false};
   }
  }
  if(!continuing&&config.snapshotStart){
   let frame,snapshot;
   while(performance.now()<runEnd&&!config.signal?.aborted){
    frame=await adapter.inspect({meld_count:config.snapshotMeldCount??0,phase:'auto',auto_meld_count:true,readTableScores:true});
    try{snapshot=snapshotRecovery(frame);break;}catch{}
   }
   if(!snapshot)throw Error('Current snapshot acquisition stopped');
   try{config.context=snapshotPointContext(frame,snapshot,config.context);}catch{config.context={...config.context,estimated:true,source:'estimated-midgame-points'};}
   if(config.context?.estimated)snapshot.assumptions.push('点数暂用估计值，待可见结算校正');
   config={...config,seats:frame.round.seat_identity.seats,openingFrame:frame,snapshot};
  }
  if(!continuing&&config.context)adapter.initializePoints(config.context.scores,config.context.riichi_sticks,config.seats);
  while(true){
  session=continuing?.session??new TingfengSession(config.executable,join(directory,handsCompleted?`session-${handsCompleted+1}`:'session'),{enginePool:sharedEnginePool});
  session.kokushiRoute=kokushiRoute;
  if(GAME.sanma&&!continuing){resetOpponentKokushiThreat(adapter);session.opponentKokushiThreat=false;session.defenseManualNorth=false;}
  else if(GAME.sanma){
   if(adapter.opponentKokushiThreat===true)session.opponentKokushiThreat=true;
   if(adapter.defenseManualNorth===true)session.defenseManualNorth=true;
  }
  session.verifiedBudgetEngine=status.engine;
  session.searchBudget=adapter.searchBudget;
  if(!continuing)scoreRetry.begin(config.context);
  const decide=TingfengSession.prototype.decide.bind(session);
  session.decide=async (...args)=>{
   const draw=args[0]?.state?.match(/^2 (\S+)$/)?.[1];
   if(draw)kokushiRoute.checkThirdDraw(session.discardObservation,session.requests,session.seat,args[1]);
   const selfRiichi=declaredSeats(session.requests??[]).has(session.seat);
   if(draw&&!isManualNorthOnly(adapter,{riichi:selfRiichi})&&automaticNorthDraw(session.discardObservation,adapter.autoKitaOutput,draw,{riichi:selfRiichi}))
    throw Object.assign(Error('等待自动拔北后的补摸'),{code:'AUTO_KITA_PENDING'});
   const decisionFrame=structuredClone(terminal.scoreFrame);
   if(args[0]?.state?.startsWith('2 '))terminal.publicEvent(args[0]);
   terminal.beforeButtonDecision(args[0]);
   if(process.env.MAJSOUL_UI_TELEMETRY==='1'){
    const reqEv=args[0]??{};
    const visHand=Array.isArray(args[1])?args[1]:(decisionFrame?.hand?.tiles?.map(t=>t.tile)??[]);
    const reqs=[...(session.requests??[]),reqEv];
    const table=buildLiveTableSummary(reqs,{players:GAME.players,scores:session.context?.scores});
    const selfMelds=table?.seats?.find(s=>s.isSelf)?.melds??decisionFrame?.own_melds?.groups??[];
    const oppRiichi=(table?.seats??[]).filter(s=>!s.isSelf&&s.riichi).length;
    // Preview decisionPolicy before emitting thinking_start so raw visibleActions (which
    // optimistically includes LIZHI whenever closed) never shows a phantom LIZHI button!
    let effectiveValidact=reqEv.validact??'';
    try{
     const preview=decisionPolicy(reqEv,session.context,session.seat,decisionFrame,reqs,visHand,kokushiRoute);
     if(typeof preview?.request?.validact==='string')effectiveValidact=preview.request.validact;
    }catch{}
    const actionOffers=buildActionOffers({validact:effectiveValidact,controls:decisionFrame?.controls??null});
    const offerTile=reqEv.state?.startsWith('3 ')?reactionTile(reqEv):null;
    const reqDora=reqs.find(r=>typeof r?.doraIndicators==='string'&&r.doraIndicators.trim())?.doraIndicators.trim().split(/\s+/)??[];
    const extraDora=reqs.map(r=>typeof r?.state==='string'?/^DORA\s+([WBTZ][0-9])/.exec(r.state.trim())?.[1]:null).filter(Boolean);
    const frameDora=decisionFrame?.dora?.tiles?.map(t=>t.tile).filter(Boolean)??[];
    const doraIndicators=session.currentDora?.length?session.currentDora:(reqDora.length?[...reqDora,...extraDora]:frameDora);
    const handProfile=analyzeHandProfile(visHand,selfMelds,{
     doraIndicators,
     selfWind:session.seat,roundWind:table?.roundWind??null,sanma:GAME.sanma,
    });
    emitUiEvent('thinking_start',{
     validact:effectiveValidact,
     visibleHand:visHand,
     drawnTile:draw??null,
     offerTile,
     actionOffers,
     table,
     handProfile,
     monologue:buildThoughtMonologue({thinking:true,shanten:handProfile.shanten,opponentRiichiCount:oppRiichi,offerTile,actionOffers}),
    });
   }
   let decision;
   try{
    await focusForButtons({startingSearch:true});
    decision=await decide(...args);
   }catch(error){await releaseDecisionFocus();throw error;}
   finally{scoreRetry.decisionFinished();}
   if(!args[2]?.reuseObserved&&args[0]?.state?.startsWith('3 '))terminal.ledgerEvents([args[0]],decision.input.requests.length-1);
   if(GAME.sanma){
    const selfRiichiAfter=selfRiichi||decision.output?.response?.startsWith('LIZHI ');
    if(decision?.insights?.opponentKokushi?.threat===true){
     const firstDetected=adapter.opponentKokushiThreat!==true;
     adapter.opponentKokushiThreat=true;
     session.opponentKokushiThreat=true;
     if(!selfRiichiAfter)delete adapter.autoKitaOutput;
     if(firstDetected&&!selfRiichiAfter)terminal.line('检测到对手疑似国士无双，已关闭自动拔北');
     if(!selfRiichiAfter)await disableAutoNorthIfNeeded(adapter.latest??terminal.scoreFrame,adapter,{riichi:false});
    }
    if(!selfRiichiAfter&&isDefenseRoute(decision.metrics,decision.telemetry)){
     adapter.defenseManualNorth=true;
     session.defenseManualNorth=true;
     delete adapter.autoKitaOutput;
     await disableAutoNorthIfNeeded(adapter.latest??terminal.scoreFrame,adapter,{riichi:false});
    }
   }
   terminal.decision(decision,waitHistory(session),args[0],decisionFrame);
   return decision;
  };
  const observeVerified=TingfengSession.prototype.observeVerified.bind(session);
  session.observeVerified=(...args)=>{const result=observeVerified(...args);terminal.ledgerEvents(args[0].requests,session.requests.length-args[0].requests.length);return result;};
  const reconcile=TingfengSession.prototype.reconcileVisibleHand.bind(session);
  session.reconcileVisibleHand=(hand,options)=>{const old=[...(session.ledger?.hand??[])],changed=reconcile(hand,options);if(changed)terminal.handCorrection(old,hand);return changed;};
  let before,first,proof;
  if(continuing){
   pump=continuing.pump;pump.adapter=adapter;
   terminal.line('采集已重新接入，沿用本局事件记录');continuing=null;
  }else if(config.openingFrame){
   before=config.openingFrame;
   adapter.kitaEvidence?.observe(before);
   kokushiRoute.observe(before);
   adapter.searchBudget.beginHand(roundIdentity(before),isOwnDecisionFrame(before)?before.time_reserve:null);
   for(const message of adapter.searchBudget.drain())terminal.budgetNotice(message);
   terminal.startRound(before);
   if(config.snapshot){session.context=config.context;session.restoreSnapshot(config.snapshot);}
   else session.begin({seat:config.seats.self,round:config.wind,hand:config.hand,indicator:config.indicator,context:config.context});
   session.discardObservation=before;
   pump=new LiveCycle(adapter,session,{before,decision:null,evidence:join(directory,'events.jsonl'),boundaryOptions:config.boundaryOptions});
   if(config.snapshot){
    terminal.takeover(before,session.context,config.snapshot.event);
    await pump.record({kind:'initial_snapshot_recovery',frame:before.id,assumptions:config.snapshot.assumptions,screenshot:null});
    pump.snapshotEvent=config.snapshot.event;pump.publicFrame=before;delete config.snapshot;
   }
   else {terminal.baseline(before,config.hand,session.context);showOpeningRiver(before);pump.opening={hand:config.hand,indicator:config.indicator};}
   delete config.openingFrame;
   await save({status:'running',openingFrame:before.id,executableSha256:status.engine.sha256,automaticInitialOpening:true});
  }else{
  if(config.resume){
   before=config.resume.before;first={decision:config.resume.decision};
   const after=await adapter.inspect({meld_count:before.hand.meld_count,phase:'auto'});
   proof=validateResume(config.resume,after);
   adapter.searchBudget.beginHand(roundIdentity(after),isOwnDecisionFrame(after)?after.time_reserve:null);
   for(const message of adapter.searchBudget.drain())terminal.budgetNotice(message);
   terminal.startRound(after);
   session.seat=config.seats.self;session.context=first.decision.input.match_context;
   session.pending=first.decision;
   await save({status:'running',recovery:'Verified prior input effect; no resend',openingFrame:before.id,executableSha256:status.engine.sha256});
  }else{
   session.begin({seat:config.seats.self,round:config.wind,hand:config.hand,indicator:config.indicator,context:config.context});
   for(let seat=0;seat<config.seats.self;seat++){
   const p=Object.keys(config.seats).find(p=>config.seats[p]===seat);
   session.observe({state:`3 ${seat} DRAW`,validact:null});
   session.observe({state:`3 ${seat} PLAY ${config.rivers[p][0]}`,validact:null});
   }
   before=await adapter.inspect({meld_count:0,phase:'auto'});validateOpening(config,before);
   session.discardObservation=before;
   adapter.searchBudget.beginHand(roundIdentity(before),isOwnDecisionFrame(before)?before.time_reserve:null);
   for(const message of adapter.searchBudget.drain())terminal.budgetNotice(message);
   terminal.startRound(before);terminal.baseline(before,config.hand,session.context);showOpeningRiver(before);
   await save({status:'running',openingFrame:before.id,executableSha256:status.engine.sha256});
   const draw={state:`2 ${config.draw}`,validact:'PLAY'};
   const openingRequest=visibleActions(before,draw,[],{history:session.requests});
   const openingPolicy=decisionPolicy(openingRequest,session.context,session.seat,before,session.requests,before.hand.tiles.map(t=>t.tile),kokushiRoute);
   const hasSpecialOpening=openingPolicy.request.validact.split(',').some(a=>a.trim()&&!a.trim().startsWith('PLAY'));
   const damaOpeningNorth=!kokushiRoute.active&&isDamaTenpaiNorthDraw(before,{draw:config.draw,history:session.requests,kokushiRouteActive:kokushiRoute.active});
   if(damaOpeningNorth){
    pump=new LiveCycle(adapter,session,{decision:null,before,evidence:join(directory,'events.jsonl'),boundaryOptions:config.boundaryOptions});
    pump.publicFrame=before;pump.snapshotEvent=draw;
   }else if(!isManualNorthOnly(adapter)&&automaticNorthDraw(before,adapter.autoKitaOutput,config.draw,{riichi:false})){
    pump=new LiveCycle(adapter,session,{decision:null,before,evidence:join(directory,'events.jsonl'),boundaryOptions:config.boundaryOptions});
    pump.publicFrame=before;pump.snapshotEvent=draw;pump.waitForAutomaticNorth(before,[draw]);
   }else if(kokushiRoute.active||hasSpecialOpening||before.controls?.KYUSHU){
    pump=new LiveCycle(adapter,session,{decision:null,before,evidence:join(directory,'events.jsonl'),boundaryOptions:config.boundaryOptions});
    pump.publicFrame=before;pump.snapshotEvent=draw;
   }else{
    try{first=await adapter.decideAndDiscard(session,openingRequest,before);}
    finally{await releaseDecisionFocus();}
    terminal.line('操作已发送：'+actionName(first.decision.output.response));
    for(const message of adapter.searchBudget.drain())terminal.budgetNotice(message);
    terminal.flushBudgetNotice();
    await save({pending:first.decision.output.response});
   }
  }
  if(proof){
   await session.confirm(first.decision.output.response);
   pump=new LiveCycle(adapter,session,{decision:first.decision,before,evidence:join(directory,'events.jsonl'),boundaryOptions:config.boundaryOptions});
  }else if(first){
   // First discard uses the same retry/recovery path as every later discard.
   const pending=session.pending;session.pending=null;
   pump=new LiveCycle(adapter,session,{decision:first.decision,before,evidence:join(directory,'events.jsonl'),boundaryOptions:config.boundaryOptions});
   session.pending=pending;
   pump.pending={decision:first.decision,before,started:performance.now()};
  }
  }
  handContinuity?.retain({session,pump,terminal,settlements,scoreRetry,handsCompleted,directory,wind:config.wind,seats:config.seats,round:roundIdentity(pump.anchor.before)});
  const record=LiveCycle.prototype.record.bind(pump);
  pump.bindButtons=(evidence)=>terminal.bindButtons(evidence);
  pump.onDecisionButtons=focusForButtons;
  pump.onVisibleFrame=async frame=>{
   terminal.observe(frame,waitHistory(session));
  };
  pump.afterDecisionInput=releaseDecisionFocus;
  pump.record=async event=>{await record(event);terminal.event(event);
   notifier.observeLiveEvent(event,{frame:adapter?.latest??pump?.rawFrame??null});
 await save({actions:pump.actions,lastEvent:event.kind,lastAction:event.action,pending:session.pending?.output.response??null});};
  await save({pending:null,initialProof:proof});
  const result=await pump.run({milliseconds:Math.max(0,runEnd-performance.now()),maxActions:config.maxActions??60,signal:config.signal});
  await releaseDecisionFocus();focusedNotice=null;
  if(result.status==='match_ended'){
   handContinuity?.clear();
   const ended={...result,handsCompleted};
   await save({status:'finished',result:ended,actions:pump.actions});
   matchEnded=true;return ended;
  }
  if(result.status==='round_boundary'&&result.abnormal&&!result.sameRoundReset){
   const ctx=session?.context??config.context;
   const roundKey=JSON.stringify([config.wind??0,config.seats,ctx?.hand_index,ctx?.honba]);
   notifier.notifyHandEnded({
    roundKey,
    roundLabel:formatRoundLabel(ctx,config.wind??0),
    summary:'检测到新对局或非连续换局',
    frame:adapter?.latest??pump?.rawFrame??null,
   });
   handContinuity?.clear();
   const resetResult={status:'round_reset',abnormal:true,reason:result.reason,handsCompleted,frame:result.frame};
   await save({status:'finished',result:resetResult,actions:pump.actions});
   roundReset=true;return resetResult;
  }
  if(result.status==='round_boundary'||result.status==='hand_ended'){
   await sharedEnginePool.resetSession({reason:result.status});
   if(result.sameRoundReset){
    const ctx=session?.context??config.context;
    const roundKey=JSON.stringify([config.wind??0,config.seats,ctx?.hand_index,ctx?.honba]);
    notifier.notifyHandEnded({
     roundKey,
     roundLabel:formatRoundLabel(ctx,config.wind??0),
     sameRoundReset:true,
     summary:'途中流局/同局重开',
     frame:adapter?.latest??pump?.rawFrame??null,
    });
   }
   handContinuity?.clear();
   handsCompleted++;
   await save({status:'recovering_current_table',lastResult:result,handsCompleted});
   let opening;
   // A terminal match or an unreadable/missed opening never authorizes input.
   // The time bound keeps the CLI finite without aborting a sent transaction.
   const nextDeadline=Math.min(runEnd,performance.now()+30000);
   let tableReadAttempts=0,tableReadDone=false,tableProof=null;
   const allowSameRound=result.sameRoundReset===true;
   let abortiveDrawDetected=allowSameRound;
   const transitionTracker=new AbnormalBoundaryTracker(config.boundaryOptions);
   transitionTracker.markSettlement();
   const settledScores=()=>settlements.candidate??(result.proof?.source==='visible-settlement-candidate'||result.proof?.verified?result.proof:null);
   const openingWaitReasons=new Map();
   // Abortive draws / same-round restarts have no settlement screen in Mahjong Soul,
   // so read center table scores immediately without waiting 1500ms for a non-existent overlay.
   const scoreWaitUntil=allowSameRound?performance.now():performance.now()+1500;
   while(performance.now()<nextDeadline&&!config.signal?.aborted){
    let next=await adapter.inspect({meld_count:0,phase:'auto',observeSettlement:true,auto_meld_count:true});
    if(next.settlement?.complete||next.result_page?.kind==='own-win-settlement')transitionTracker.markSettlement();
    const identity=roundIdentity(next);
    if(!tableReadDone&&tableReadAttempts<4&&!tableProof&&!settledScores()&&performance.now()>=scoreWaitUntil&&identity&&
       (allowSameRound||identity.wind!==(config.wind??0)||identity.hand!==config.context.hand_index||identity.honba!==config.context.honba)){
     tableReadAttempts++;
     try{
      next=await adapter.inspect({meld_count:0,phase:'auto',observeSettlement:true,auto_meld_count:true,readTableScores:true});
      if(next.table_scores?.complete){
       tableReadDone=true;
       abortiveDrawDetected=isAbortiveDrawTransition({
        sameRoundReset:allowSameRound,
        previous:config,
        nextIdentity:identity,
        lastObservedRemaining,
        tableScores:next.table_scores,
        nextSticks:next.round?.counters?.riichi_sticks,
       });
       const labels={self:'自己',right:'下家',opposite:'对家',left:'上家'};
       const scorePrefix=abortiveDrawDetected?'途中流局/同局重开，牌桌中央点数：':'结算漏读，牌桌中央点数：';
       terminal.line(scorePrefix+GAME.positions.map(p=>`${labels[p]} ${next.table_scores?.scores?.[p]?.value??'未读出'}`).join(' / '));
       tableProof=tableScoreSettlement(config,{frame:next,firstId:next.id},next,{allowSameRound});
       if(abortiveDrawDetected)tableProof={...tableProof,abortiveDraw:true};
      }
     }catch(error){tableReadDone=true;terminal.line(`中央点数补读未能采用：${error.message}`);}
    }
    if(next.terminal_phase?.name==='match_end'){
     const ended={status:'match_ended',handsCompleted,frame:next.id};await save({status:'finished',result:ended});matchEnded=true;return ended;
    }
    const transitionExit=transitionTracker.observe(pump.anchor.before,next,{resetBaseline:null});
    if(transitionExit?.status==='match_ended'){
     const ended={...transitionExit,handsCompleted};await save({status:'finished',result:ended});matchEnded=true;return ended;
    }
    if(transitionExit?.status==='round_boundary'){
     const resetResult={status:'round_reset',abnormal:true,reason:transitionExit.reason,handsCompleted,frame:next.id};
     await save({status:'finished',result:resetResult});roundReset=true;return resetResult;
    }
    try{
     // Central scores are fallback only; a stable overlay takes precedence.
     let proof;
     const settled=settledScores();
     if(settled)proof=settled.verified?settled:finalizePassiveSettlement(config,settled,next);
     else if(tableProof)proof=tableProof;
     else {
      if(performance.now()<scoreWaitUntil)continue;
      throw Error('Stable settlement candidate required');
     }
     opening=nextOpening(config,proof,next,{allowSnapshot:true,allowSameRound});
     const settleCtx=session.context??config.context;
     const settleKey=JSON.stringify([config.wind??0,config.seats,config.context.hand_index,config.context.honba]);
     const settleSelfSeat=proof?.seats?.self??config.seats?.self;
     const settleSelfRiichi=Number.isInteger(settleSelfSeat)&&declaredSeats(session?.requests).has(settleSelfSeat);
     terminal.settlement(proof,settleCtx,settleKey);
     notifier.notifyHandEnded({
      roundKey:settleKey,
      roundLabel:formatRoundLabel(settleCtx,config.wind??0),
      result:proof,
      context:settleCtx,
      ownWin:handWinInfo,
      otherWinType,
      selfRiichi:settleSelfRiichi,
      remaining:lastObservedRemaining,
      sameRoundReset:allowSameRound||abortiveDrawDetected,
      frame:next,
     });
     await save({verifiedSettlement:proof});break;
    }catch(openingError){
     try{
      if(settledScores()||tableProof)throw openingError;
      const isAbortiveFallback=abortiveDrawDetected||isAbortiveDrawTransition({
       sameRoundReset:allowSameRound,
       previous:config,
       nextIdentity:identity,
       lastObservedRemaining,
      });
      opening=estimatedNextOpening({...config,context:session.context??config.context},next,{allowSameRound,abortiveDraw:isAbortiveFallback});
      terminal.line(isAbortiveFallback
       ?'途中流局/同局重开：暂用沿用点数继续下一局，等待牌桌中央点数校正'
       :'结算点数漏读：暂用估计点数继续下一局，等待后续结算校正');
      const fallbackCtx=session.context??config.context;
      notifier.notifyHandEnded({
       roundKey:JSON.stringify([config.wind??0,config.seats,config.context.hand_index,config.context.honba]),
       roundLabel:formatRoundLabel(fallbackCtx,config.wind??0),
       ownWin:handWinInfo,
       sameRoundReset:allowSameRound||isAbortiveFallback,
       summary:isAbortiveFallback?'途中流局/同局重开，已进入下一局':'结算点数漏读，已进入下一局',
       frame:next,
      });
      await save({estimatedSettlement:opening.context});break;
     }catch(fallbackError){
      // A transient deal or an opponent's turn is normal waiting. If a
      // current own action remains blocked, expose the actual failed check
      // instead of swallowing it until the whole acquisition window ends.
      const active=next.hand?.phase==='discard'||next.controls?.PASS||next.selection?.verified||next.call_choices?.verified;
      if(!active){for(const retry of openingWaitReasons.values())if(!retry.reported){retry.frames=0;retry.firstAt=null;}}
      else{
       const now=performance.now();
       const reason=fallbackError.message,retry=openingWaitReasons.get(reason)??{frames:0,firstAt:null,lastFrame:null,reported:false};
       if(retry.lastFrame!==next.id){
        if(retry.frames===0||retry.firstAt===null)retry.firstAt=now;
        retry.frames++;retry.lastFrame=next.id;
       }
       openingWaitReasons.set(reason,retry);
       if(retry.frames>=3&&now-retry.firstAt>=2500&&!retry.reported){
        retry.reported=true;
        terminal.line(`未能接续新一局：${reason}`);
        await pump.record({kind:'next_opening_blocked',frame:next.id,reason,verifiedOpeningReason:openingError.message});
       }
      }
     }
    }
   }
   if(opening){
    await writeFile(join(directory,`opening-${handsCompleted+1}.json`),JSON.stringify(opening,null,2),'utf8');
    config={...config,...opening};delete config.resume;
    settlements.reset();
    handWinInfo=null;otherWinType=null;lastObservedRemaining=null;
    adapter.points=null;adapter.initializePoints(opening.context.scores,opening.context.riichi_sticks,opening.seats);
    adapter.call=null;adapter.publicFrameId=null;
    await save({status:'running',automaticOpening:opening.context.source,pending:null});
    continue;
   }
  }
  await save({status:result.status?.startsWith('unresolved')?'unresolved':'finished',result,actions:pump.actions});
  matchEnded=result.status==='match_ended';
  return result;
  }
 }catch(error){
  if(error.name==='AbortError'||config.signal?.aborted){
   const stopped={status:'stopped',pending:!!(pump?.pending||pump?.special)};
   await save({status:'stopped',result:stopped,actions:pump?.actions??0});
   return stopped;
  }
  terminal.line(`运行中断：${error.message}`);
  notifier.notifyBlocked({reason:`运行中断：${error.message}`,key:`blocked:fatal:${error.message}`,frame:adapter?.latest??null});
  await save({status:'failed',error:error.message,pending:session?.pending?.output?.response??null});throw error;
 }
 finally{
  notifier.onBlocked=previousOnBlocked;
  const handBack=(matchEnded||roundReset)&&config.runtime?.reuseAfterMatch===true&&!config.signal?.aborted;
  try{await cleanupRuntime([
   releaseDecisionFocus,
   ()=>{if(matchEnded||roundReset||!handContinuity?.state||config.signal?.aborted)session?.pending?.callSearch?.cancel();},
   ()=>{if(config.signal?.aborted||ownsEnginePool)return sharedEnginePool.closeAll({force:!!config.signal?.aborted});
        if(matchEnded||roundReset)return sharedEnginePool.resetSession({reason:matchEnded?'match_ended':'round_reset'});},
   ()=>writeFile(join(directory,'checkpoint.json'),JSON.stringify({session,pending:pump?.pending,special:pump?.special,win:pump?.win,points:adapter?.points,lastFrame:adapter?.latest},checkpointReplacer,2),'utf8'),
   ()=>recorder?.stop(),()=>{if(!handBack)return adapter?.close();},()=>{if(!handBack)return capture?.close();},
   ()=>flushEvidence(),()=>lock.close(),()=>unlink(lockPath)
  ]);}catch(error){
   if(handBack)await cleanupRuntime([()=>adapter?.close(),()=>capture?.close()]).catch(()=>{});
   throw error;
  }
  if(handBack){
   // The per-hand capture pump is stopped; the resident now owns these same
   // workers and takes fresh frames directly for final confirmation.
   adapter.inspect=originalInspect;
   adapter.captureSource=null;adapter.captureSequence=0;
   adapter.onCallWaitDetected=null;
   adapter.resetMatchState?.();
   adapter.searchBudget=SearchBudget.forEngine(status.engine);
   config.runtime.capture=capture;config.runtime.adapter=adapter;
   config.runtime.postMatchReady=true;
  }
 }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const config=JSON.parse(await readFile(process.argv[2],'utf8'));
 runLiveHand(config).then(result=>console.log(`听风执牌：本次运行结束（${result.status}），详细结果已保存到本次记录目录。`),error=>{console.error(error.message);process.exitCode=1;});
}
