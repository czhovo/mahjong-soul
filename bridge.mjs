import {riichiEvents} from './confirmed-riichi.mjs';
import {randomUUID} from 'node:crypto';
import {engineExchange,PersistentEnginePool} from './engine-exchange.mjs';
import {decisionPolicy,selectDecision} from './action-policy.mjs';
import {parseDecisionTelemetry} from './decision-telemetry.mjs';
import {GAME,remainingHands,extensionFlags} from './game-rules.mjs';
import {annotateDiscardRequests} from './discard-evidence.mjs';
import {appendEvidence} from './background-evidence.mjs';
import {verifyEngineBuild} from './engine-builds.mjs';
import {initialLedger,applyPublicEvent,assertVisibleHand} from './hand-ledger.mjs';
import {decisionMetrics,isDefenseRoute,parseEngineInsights} from './decision-metrics.mjs';
import {missingOpenKongs,currentIndicators} from './verified-public-input.mjs';
import {snapshotRecovery} from './snapshot-recovery.mjs';

// Public observations only. The observer supplies ordered, verified game events.
export class TingfengSession {
  constructor(executable, evidenceDirectory, {exchange=null, enginePool=null}={}) {
    this.executable=executable; this.directory=evidenceDirectory;
    if(typeof exchange==='function'){
      this.exchange=exchange;
      this.enginePool=null;
      this._ownsEnginePool=false;
    }else{
      this.enginePool=enginePool??new PersistentEnginePool();
      this._ownsEnginePool=!enginePool;
      this.exchange=(exe,input,opts)=>this.enginePool.exchange(exe,input,opts);
    }
    this.requests=[]; this.responses=[]; this.pending=null;
    this.handId=randomUUID(); this.streamSeq=0;
    this._syncedPrefixJson=null; this._syncedPrefixLen=0; this._syncedExecutable=null;
    this._streamEnabled=!!this.enginePool;
    this.opponentHandConstraints=undefined;
    this._streamHasOpponentConstraints=false;
    this._streamKokushiRoute=false;
  }
  _kokushiRouteActive(){
    return this.kokushiRoute?.active===true;
  }
  _prefixKey(requests){
    return JSON.stringify((requests??[]).map(r=>{
      if(!r||typeof r!=='object'||!('discardOriginEvidence' in r))return r;
      const {discardOriginEvidence:_diag,...rest}=r;
      return rest;
    }));
  }
  _stripDiag(event){
    if(!event||typeof event!=='object'||!('discardOriginEvidence' in event))return event;
    const {discardOriginEvidence:_diag,...rest}=event;
    return rest;
  }
  _cleanRequests(list){
    return (list??[]).map(ev=>structuredClone(this._stripDiag(ev)));
  }
  _normalizedMatchContext(ctx=this.context){
    if(!ctx||typeof ctx!=='object')return ctx??null;
    return {
      ...ctx,
      return_points:ctx.return_points??GAME.returnPoints,
      end_threshold_points:ctx.end_threshold_points??GAME.endPoints,
      placement_bonuses:Array.isArray(ctx.placement_bonuses)?[...ctx.placement_bonuses]:[...GAME.placement],
      room_tier:ctx.room_tier??'unknown',
    };
  }
  _streamExe(){
    return this._syncedExecutable??this.executable;
  }
  _currentOpponentConstraints(ohc = this.opponentHandConstraints) {
    if (!ohc || typeof ohc !== 'object') return null;
    if (ohc.schema === 3 && ohc.mode === 'call_pause') {
      return Array.isArray(ohc.evidence) && ohc.evidence.length > 0 ? structuredClone(ohc) : null;
    }
    if (ohc.schema === 2 && Array.isArray(ohc.constraints) && ohc.constraints.length > 0) {
      return structuredClone(ohc);
    }
    return null;
  }
  _streamConstraintPatch(ohc = this.opponentHandConstraints) {
    const cur = this._currentOpponentConstraints(ohc);
    if (cur) {
      this._streamHasOpponentConstraints = true;
      return cur;
    }
    if (this._streamHasOpponentConstraints) {
      this._streamHasOpponentConstraints = false;
      return null;
    }
    return undefined;
  }
  syncStreamState(reason='state_sync',{ponder=true}={}){
    if(!this._streamEnabled||!this.requests.length)return;
    const exe=this._streamExe();
    this.streamSeq++;
    this._syncedPrefixJson=this._prefixKey(this.requests);
    this._syncedPrefixLen=this.requests.length;
    this._syncedExecutable=exe;
    const cur=this._currentOpponentConstraints();
    this._streamHasOpponentConstraints=!!cur;
    const kokushiRouteActive=this._kokushiRouteActive();
    this._streamKokushiRoute=kokushiRouteActive;
    void this.enginePool.syncState(exe,{
      handId:this.handId,seq:this.streamSeq,requests:this._cleanRequests(this.requests),
      matchContext:this._normalizedMatchContext(),opponentHandConstraints:cur,
      kokushiRoute:kokushiRouteActive,ponder,
    }).catch(()=>{});
  }
  async endStreamHand(reason='hand_end'){
    this._syncedPrefixJson=null;this._syncedPrefixLen=0;this._streamHasOpponentConstraints=false;this._streamKokushiRoute=false;
    if(this._streamEnabled)await this.enginePool.handEnd({reason});
  }
  async resetEngineSession({reason='new_hand',clearAll=true}={}){
    this._syncedPrefixJson=null;this._syncedPrefixLen=0;this._streamHasOpponentConstraints=false;this._streamKokushiRoute=false;
    if(this.enginePool)await this.enginePool.resetSession({reason,clearAll});
  }
  async close({force=false}={}){
    this.pending?.callSearch?.cancel();
    this._syncedPrefixJson=null;this._syncedPrefixLen=0;
    if(this._ownsEnginePool&&this.enginePool){
      await this.enginePool.closeAll({force});
    }else if(this.enginePool){
      await this.enginePool.handEnd({reason:'session_close'});
    }
  }
  begin({seat,round,hand,indicator,context}) {
    if(this.ledger||this.requests.length||this.responses.length)throw Error('Opening initialization requires a new hand session');
    if(!Number.isInteger(seat)||seat<0||seat>=GAME.players||hand.length!==13) throw Error('Invalid initial public state');
    if(typeof indicator!=='string'||!indicator.trim()||indicator.trim().split(/\s+/).some(t=>!/^(?:[WBT][0-9]|Z[1-7])$/.test(t)))throw Error('Dora indicators must use the frozen protocol string format');
    this.requests=[{state:`0 ${seat} ${round}`,validact:null},{handTiles:`1 ${hand.join(' ')}`,doraIndicators:indicator,validact:null}];
    this.responses=['PASS','PASS']; this.context=this._normalizedMatchContext(context); this.pending=null; this.seat=seat;
    this.ledger=initialLedger(seat,hand);
    this.opponentHandConstraints=undefined;
    this.opponentKokushiThreat=false;
    this.defenseManualNorth=false;
    this._streamHasOpponentConstraints=false;
    this.currentDora=[];this.discardObservation=undefined;
    this.handId=randomUUID();this.streamSeq=1;
    this._syncedPrefixJson=this._prefixKey(this.requests);this._syncedPrefixLen=this.requests.length;this._syncedExecutable=this.executable;
    if(this._streamEnabled){
      const kokushiRouteActive=this._kokushiRouteActive();
      this._streamKokushiRoute=kokushiRouteActive;
      void this.enginePool.handStart(this.executable,{
        handId:this.handId,seq:this.streamSeq,requests:this._cleanRequests(this.requests),
        matchContext:this._normalizedMatchContext(),kokushiRoute:kokushiRouteActive,ponder:true,
      }).catch(()=>{});
    }
  }
  observe(event) {
    if(this.pending)throw Error('Confirm or resolve pending action before recording another event');
    [event]=riichiEvents([event],this.requests);
    this.ledger=applyPublicEvent(this.ledger,event);
    const prevPrefixKey=this._prefixKey(this.requests);
    this.requests.push(event); this.responses.push('PASS');
    if(this.discardObservation){
      this.requests=annotateDiscardRequests(this.requests,this.discardObservation);
    }
    if(this._streamEnabled){
      const exe=this._streamExe();
      const afterPrefixKey=this._prefixKey(this.requests.slice(0,-1));
      if(afterPrefixKey!==prevPrefixKey||this._syncedPrefixJson!==prevPrefixKey){
        this.syncStreamState('discard_origin_backfill',{ponder:true});
      }else{
        const latest=this.requests.at(-1);
        const kokushiRouteActive=this._kokushiRouteActive();
        this.streamSeq++;
        this._syncedPrefixJson=this._prefixKey(this.requests);
        this._syncedPrefixLen=this.requests.length;
        this._streamKokushiRoute=kokushiRouteActive;
        void this.enginePool.pushEvents(exe,{
          handId:this.handId,seq:this.streamSeq,events:[structuredClone(this._stripDiag(latest))],
          matchContext:this._normalizedMatchContext(),opponentHandConstraints:this._streamConstraintPatch(),
          kokushiRoute:kokushiRouteActive,ponder:true,
        }).catch(()=>{});
      }
    }
  }
  restoreSnapshot(snapshot){
    if(this.ledger||this.requests.length||this.responses.length)throw Error('Snapshot initialization requires a new hand session');
    if(this.pending)throw Error('Cannot replace history with a pending mouse action');
    const restored=riichiEvents(structuredClone(snapshot.requests));
    this.requests=restored;this.responses=this.requests.map(()=> 'PASS');
    this.currentDora=currentIndicators(this.requests,null,this.currentDora);
    this.seat=snapshot.seat;this.ledger=initialLedger(snapshot.seat,snapshot.hand);
    // Restore the public discard anchor as well as the concealed hand.
    // Leaving lastPlayer null made reactionSpan reject every later frame.
    for(const request of this.requests){
      const w=request.state?.split(/\s+/)??[];
      if(w[0]!=='3')continue;
      const tile=['PLAY','LIZHI'].includes(w[2])?w[3]:['CHI','PENG'].includes(w[2])?w[6]:null;
      if(tile){this.ledger.lastPlayer=Number(w[1]);this.ledger.lastDiscard=tile;}
    }
    this.snapshotBoundary={id:snapshot.frameId,actorCertain:snapshot.chronologyCertain===true,river:snapshot.boundaryRivers};
    this.estimatedHistory={frameId:snapshot.frameId,assumptions:snapshot.assumptions};
    this.opponentHandConstraints=undefined;
    this.opponentKokushiThreat=false;
    this.defenseManualNorth=false;
    this._streamHasOpponentConstraints=false;
    this.context=this._normalizedMatchContext(this.context);
    this.handId=randomUUID();this.streamSeq=1;
    if(this._streamEnabled){
      const kokushiRouteActive=this._kokushiRouteActive();
      this._syncedPrefixJson=this._prefixKey(this.requests);
      this._syncedPrefixLen=this.requests.length;
      this._syncedExecutable=this.executable;
      this._streamKokushiRoute=kokushiRouteActive;
      void this.enginePool.syncState(this.executable,{
        handId:this.handId,seq:this.streamSeq,requests:this._cleanRequests(this.requests),
        matchContext:this._normalizedMatchContext(),kokushiRoute:kokushiRouteActive,ponder:true,
      }).catch(()=>{});
    }
  }
  observeVerified(transition,visibleHand) {
    if(this.pending)throw Error('Confirm pending action before recording a transition');
    if(!transition?.verified||!Array.isArray(transition.requests))throw Error('Unverified public transition');
    // Validate the entire batch before committing any request. A failed final
    // hand check must not leave an extra DRAW or half of a call in history.
    let ledger=structuredClone(this.ledger);
    const events=riichiEvents(transition.requests,this.requests);
    for(const event of events)ledger=applyPublicEvent(ledger,event);
    assertVisibleHand(ledger,visibleHand);
    this.ledger=ledger;
    const prevLen=this.requests.length;
    const prevPrefixKey=this._prefixKey(this.requests);
    this.requests.push(...events);
    this.responses.push(...transition.requests.map(()=> 'PASS'));
    if(this.discardObservation){
      this.requests=annotateDiscardRequests(this.requests,this.discardObservation);
    }
    if(this._streamEnabled&&events.length){
      const exe=this._streamExe();
      const afterPrefixKey=this._prefixKey(this.requests.slice(0,prevLen));
      if(afterPrefixKey!==prevPrefixKey||this._syncedPrefixJson!==prevPrefixKey){
        this.syncStreamState('discard_origin_backfill',{ponder:true});
      }else{
        const delta=this.requests.slice(prevLen).map(ev=>structuredClone(this._stripDiag(ev)));
        const kokushiRouteActive=this._kokushiRouteActive();
        this.streamSeq++;
        this._syncedPrefixJson=this._prefixKey(this.requests);
        this._syncedPrefixLen=this.requests.length;
        this._streamKokushiRoute=kokushiRouteActive;
        void this.enginePool.pushEvents(exe,{
          handId:this.handId,seq:this.streamSeq,events:delta,
          matchContext:this._normalizedMatchContext(),opponentHandConstraints:this._streamConstraintPatch(),
          kokushiRoute:kokushiRouteActive,ponder:true,
        }).catch(()=>{});
      }
    }
  }
  reconcileVisibleHand(visible,{frameId}={}) {
    if(this.pending)throw Error('Resolve pending input before synchronizing current hand');
    if(!this.ledger||!Array.isArray(visible)||!visible.every(t=>/^(?:[WBT][0-9]|Z[1-7])$/.test(t)))throw Error('Invalid visible hand');
    if(JSON.stringify([...this.ledger.hand].sort())===JSON.stringify([...visible].sort()))return false;
    const request={handTiles:`1 ${visible.join(' ')}`,validact:null,source:'verified-current-hand',frameId};
    this.observeVerified({verified:true,requests:[request]},visible);
    return true;
  }
  async decide(event, visibleHand, {reuseObserved=false,signal}={}) {
    if(this.pending) throw Error('Previous action has not been verified in the client');
    [event]=riichiEvents([event],reuseObserved?this.requests.slice(0,-1):this.requests);
    if(reuseObserved&&(this.requests.at(-1)?.state!==event.state||this.responses.at(-1)!=='PASS'))
      throw Error('Late reaction must target the latest observed event');
    let nextLedger=reuseObserved?structuredClone(this.ledger):applyPublicEvent(this.ledger,event);
    this.currentDora=currentIndicators(this.requests,this.discardObservation,this.currentDora);
    if(this.currentDora.length)event={...event,doraIndicators:this.currentDora.join(' ')};
    if(GAME.sanma&&Number.isInteger(this.discardObservation?.round?.remaining?.value))event={...event,remaining:this.discardObservation.round.remaining.value};
    const input={requests:[...(reuseObserved?this.requests.slice(0,-1):this.requests),event],responses:reuseObserved?this.responses.slice(0,-1):[...this.responses],data:null,match_context:this.context};
    // Correct the engine projection at the source discard without rewriting committed observations.
    for(const {index,events} of missingOpenKongs(this.requests,this.discardObservation)){
      input.requests.splice(index,0,...events);input.responses.splice(index,0,...events.map(()=> 'PASS'));
    }
    if(GAME.sanma){
      const stock=this.discardObservation?.kita?.self;
      const recorded=input.requests.filter(r=>r.state===`3 ${this.seat} KITA Z4`).length;
      if(event.state?.startsWith('2 ')&&Number.isInteger(stock?.count)&&stock.count>recorded&&
         stock.tiles?.filter(t=>t.tile==='Z4'&&t.color?.verified&&!t.tracking).length===stock.count){
        // A passive interval can span the entire extraction. Reconstruct the
        // public stock from this replacement frame before it is sent to the bot.
        const snapshot=snapshotRecovery(structuredClone(this.discardObservation),{history:input.requests.slice(0,-1)});
        if(snapshot.event?.state!==event.state||snapshot.seat!==this.seat||
           snapshot.requests.filter(r=>r.state===`3 ${this.seat} KITA Z4`).length!==stock.count)
          throw Error('补摸牌或本方拔北数尚未核实');
        input.requests=[...snapshot.requests,event];
        input.responses=snapshot.requests.map(()=>'PASS');
        const recovered=new TingfengSession(this.executable,this.directory,{exchange:()=>{throw Error('ledger-only');}});
        recovered.restoreSnapshot(snapshot);
        nextLedger=applyPublicEvent(recovered.ledger,event);
        input.north_count_recovery={frame:this.discardObservation.id,recorded,observed:stock.count,history_order_estimated:true};
      }
      const r=this.discardObservation?.round;
      input.match_context=this._normalizedMatchContext(this.context)??{return_points:GAME.returnPoints,end_threshold_points:GAME.endPoints,placement_bonuses:[...GAME.placement],room_tier:'unknown'};
      if(Number.isInteger(r?.wind)&&Number.isInteger(r?.hand_number?.value)){
        input.match_context.hand_index=GAME.players*r.wind+r.hand_number.value;
        input.match_context.remaining_scheduled_hands=remainingHands(r.wind,r.hand_number.value);
        input.match_context.is_last_scheduled_hand=input.match_context.remaining_scheduled_hands===1;
        Object.assign(input.match_context,extensionFlags(r.wind,r.hand_number.value));
      }
      if(this.context)this.context=structuredClone(input.match_context);
    }else if(input.match_context){
      input.match_context=this._normalizedMatchContext(input.match_context);
      const r=this.discardObservation?.round;
      if(Number.isInteger(r?.wind)&&Number.isInteger(r?.hand_number?.value)){
        const rem=remainingHands(r.wind,r.hand_number.value);
        const ext=extensionFlags(r.wind,r.hand_number.value);
        input.match_context={...input.match_context,remaining_scheduled_hands:rem,is_last_scheduled_hand:rem===1,...ext};
      }
      if(this.context)this.context=structuredClone(input.match_context);
    }
    assertVisibleHand(nextLedger,visibleHand);
    const selfRiichi=input.requests.some(r=>typeof r?.state==='string'&&r.state.startsWith(`3 ${this.seat} LIZHI `));
    const policy=decisionPolicy(event,input.match_context,this.seat,this.discardObservation,input.requests,visibleHand,this.kokushiRoute);
    const kokushiRouteActive=this._kokushiRouteActive();
    const manualNorth=kokushiRouteActive||(GAME.sanma&&!selfRiichi&&(this.opponentKokushiThreat===true||this.defenseManualNorth===true));
    event=policy.request;
    input.requests[input.requests.length-1]=event;
    input.requests=annotateDiscardRequests(input.requests,this.discardObservation);
    // Persist newly backfilled discard origins into session history so later
    // decisions reuse them instead of triggering repeated state_sync calls.
    if(!reuseObserved&&input.requests.length-1===this.requests.length){
      for(let i=0;i<this.requests.length;i++){
        const prev=this.requests[i],next=input.requests[i];
        if(typeof next?.playDrawnTile==='boolean'&&typeof prev?.playDrawnTile!=='boolean'){
          this.requests[i]={...prev,playDrawnTile:next.playDrawnTile,...(next.discardOriginEvidence?{discardOriginEvidence:next.discardOriginEvidence}:{})};
        }
      }
    }
    if(kokushiRouteActive)
      input.kokushi_route=true;
    const activeConstraints=this._currentOpponentConstraints();
    if(activeConstraints)
      input.opponent_hand_constraints=activeConstraints;
    const started=Date.now();
    let metrics,telemetry,callSearch,insights;
    input.call_search={schema:1,id:randomUUID(),mode:"continue_after_call"};
    const searchSeconds=this.searchBudget?.seconds??this.verifiedBudgetEngine?.searchSeconds??5.5;
    let executable=this.executable;
    if([1.7,2.2,3.5].includes(searchSeconds)){
      this.verifiedBudgetEngine??=await verifyEngineBuild(this.executable);
      if(this.verifiedBudgetEngine.reducedExecutable&&searchSeconds===this.verifiedBudgetEngine.reducedSearchSeconds)executable=this.verifiedBudgetEngine.reducedExecutable;
    }
    const runExchange=async()=>{
      const opts={signal,onPhaseStart:()=>this.searchBudget?.beginSearch?.(),onPhaseEnd:()=>this.searchBudget?.endSearch?.()};
      if(!this._streamEnabled)return this.exchange(executable,input,opts);
      const prefix=this._cleanRequests(input.requests.slice(0,-1));
      const ev=structuredClone(this._stripDiag(input.requests.at(-1)));
      const prefixKey=this._prefixKey(prefix);
      if(this._syncedExecutable!==executable||this._syncedPrefixJson!==prefixKey){
        this.streamSeq++;
        await this.enginePool.syncState(executable,{
          handId:this.handId,seq:this.streamSeq,requests:prefix,
          matchContext:input.match_context,opponentHandConstraints:null,
          kokushiRoute:kokushiRouteActive,ponder:false,
        });
        this._streamHasOpponentConstraints=false;
        this._streamKokushiRoute=kokushiRouteActive;
        this._syncedExecutable=executable;
        this._syncedPrefixJson=prefixKey;
        this._syncedPrefixLen=prefix.length;
      }else if((this._streamHasOpponentConstraints&&!activeConstraints)||this._streamKokushiRoute!==kokushiRouteActive){
        const clearConstraints=this._streamHasOpponentConstraints&&!activeConstraints;
        await this.enginePool.pushEvents(executable,{
          handId:this.handId,seq:this.streamSeq,events:[],
          ...(clearConstraints?{opponentHandConstraints:null}:{}),
          kokushiRoute:kokushiRouteActive,ponder:false,
        });
        if(clearConstraints)this._streamHasOpponentConstraints=false;
        this._streamKokushiRoute=kokushiRouteActive;
      }
      this._streamKokushiRoute=kokushiRouteActive;
      return this.enginePool.decideStream(executable,{
        handId:this.handId,seq:this.streamSeq,prefixRequests:prefix,event:ev,reuseObserved:false,
        matchContext:input.match_context,opponentHandConstraints:input.opponent_hand_constraints??null,
        kokushiRoute:kokushiRouteActive,
        callSearch:input.call_search,fallbackRequests:this._cleanRequests(input.requests),
      },opts);
    };
    const output=await runExchange().then(result=>{
      const original=result.output.response;
      let row;
      try{row=selectDecision(result.output,policy);}catch(error){result.callSearch?.cancel();throw error;}
      const response=row.response,kind=response.trim().split(/\s+/)[0];
      if(result.callSearch&&response!==original){
       result.callSearch.cancel();
       if(kind==='CHI'||kind==='PENG')throw Object.assign(Error('两阶段鸣牌结果与已许可组合不一致'),{code:'BOT_INVALID_RESULT'});
      }
      const allowed=(event.validact??'').split(',').map(x=>x.trim().split(/\s+/)[0]);
      if(kind==='LIZHI'&&!allowed.includes('LIZHI'))throw Object.assign(Error('Bot returned LIZHI outside permitted actions'),{code:'BOT_INVALID_RESULT'});
      if(kind==='PASS'&&!allowed.includes('PASS'))throw Object.assign(Error('Bot returned PASS outside a reaction window'),{code:'BOT_INVALID_RESULT'});
      callSearch=response===original?result.callSearch:null;
      telemetry=result.output.telemetry??parseDecisionTelemetry(result.stderr,original);
      metrics=decisionMetrics(result.stderr,response,input,original);
      insights=parseEngineInsights(result.stderr,response,original);
      if(GAME.sanma&&insights?.opponentKokushi?.threat===true)this.opponentKokushiThreat=true;
      if(GAME.sanma&&!selfRiichi&&isDefenseRoute(metrics,telemetry))this.defenseManualNorth=true;
      const isCall=kind==='CHI'||kind==='PENG';
      const nonEmpty=arr=>Array.isArray(arr)&&arr.length>0;
      const rawReasons=isCall&&policy.isClosed!==false
       ?(nonEmpty(row.first_open_reasons)?row.first_open_reasons
         :response===original&&nonEmpty(result.output.first_open_reasons)?result.output.first_open_reasons
         :response===original&&nonEmpty(telemetry?.first_open_reasons)?telemetry.first_open_reasons
         :[])
       :[];
      const firstOpenReasons=[...new Set(rawReasons.map(x=>typeof x==='string'?x.trim():'').filter(Boolean))];
      if(response!==original){
       telemetry=telemetry?{...telemetry,response,selected_yakuman_preference:false,selected_yakuman_names:[],first_open_reasons:firstOpenReasons}:telemetry;
      }else if(telemetry){
       if(firstOpenReasons.length&&!Array.isArray(telemetry.first_open_reasons))telemetry={...telemetry,first_open_reasons:firstOpenReasons};
       else if(!firstOpenReasons.length&&Array.isArray(telemetry.first_open_reasons)&&telemetry.first_open_reasons.length)telemetry={...telemetry,first_open_reasons:[]};
      }
      if(Number.isFinite(row.score))metrics.value=row.score;
      if(Number.isFinite(row.win_probability))metrics.pWin=row.win_probability;
      if(Number.isFinite(row.current_p_ron))metrics.pRon=row.current_p_ron;
      const merged={...result.output,response,...(response!==original?{original_response:original,telemetry}:{})};
      if(firstOpenReasons.length)merged.first_open_reasons=firstOpenReasons;
      else delete merged.first_open_reasons;
      return merged;
    }).catch(async error=>{
      appendEvidence(`${this.directory}/failed-decisions.jsonl`,JSON.stringify({at:new Date().toISOString(),input,visibleHand,elapsedMs:Date.now()-started,error:error.message})+'\n');
      throw error;
    });
    const parts=output.response.split(/\s+/);
    if((parts[0]==='PLAY'||parts[0]==='LIZHI')&&!visibleHand.includes(parts[1]))throw Error('Bot discard absent from visible hand');
    const pending={input,output,metrics,telemetry,insights,searchSeconds,executable,visibleHand:[...visibleHand],ledger:nextLedger,elapsedMs:Date.now()-started,observedAt:new Date().toISOString(),verified:false,estimatedHistory:this.estimatedHistory??null};
    if((manualNorth||(GAME.sanma&&!selfRiichi&&(this.opponentKokushiThreat===true||this.defenseManualNorth===true)))&&output.response==='KITA Z4'){
      pending.singleNorth=true;
      if(this.kokushiRoute?.active===true)pending.requireSpareNorth=true;
    }
    appendEvidence(`${this.directory}/decisions.jsonl`,JSON.stringify(pending)+'\n');
    if(callSearch)pending.callSearch=callSearch;
    this.pending=pending;
    return this.pending;
  }
  async dismissUnexecutedCall() {
    const pending=this.pending;
    if(!pending||!['CHI','PENG','GANG'].includes(pending.output.response.split(' ')[0]))throw Error('Pending call required');
    pending.callSearch?.cancel();
    // The response window closed without changing our melds. Retain the
    // observed public prefix, but never commit the unexecuted call/discard.
    this.requests=[...pending.input.requests];
    this.responses=[...pending.input.responses,'PASS'];
    this.ledger=structuredClone(pending.ledger);
    this.pending=null;
    appendEvidence(`${this.directory}/confirmations.jsonl`,JSON.stringify({at:new Date().toISOString(),action:'PASS',unexecutedAction:pending.output.response,source:'visible-unchanged-melds-and-closed-call'})+'\n');
    this._syncCommittedTail(pending.executable);
  }
  _syncCommittedTail(executable=null){
    if(!this._streamEnabled||!this.requests.length)return;
    const exe=executable??this._streamExe();
    const fullKey=this._prefixKey(this.requests);
    const kokushiRouteActive=this._kokushiRouteActive();
    if(this._syncedExecutable===exe&&this._syncedPrefixJson===fullKey){
      if(this._streamKokushiRoute!==kokushiRouteActive){
        this._streamKokushiRoute=kokushiRouteActive;
        void this.enginePool.pushEvents(exe,{
          handId:this.handId,seq:this.streamSeq,events:[],
          matchContext:this._normalizedMatchContext(),opponentHandConstraints:this._streamConstraintPatch(),
          kokushiRoute:kokushiRouteActive,ponder:true,
        }).catch(()=>{});
      }
      return;
    }
    const prevLen=this._syncedPrefixLen;
    if(this._syncedExecutable===exe&&prevLen>0&&this.requests.length>prevLen&&
       this._prefixKey(this.requests.slice(0,prevLen))===this._syncedPrefixJson){
      const delta=this._cleanRequests(this.requests.slice(prevLen));
      this.streamSeq++;
      this._syncedPrefixJson=fullKey;
      this._syncedPrefixLen=this.requests.length;
      this._streamKokushiRoute=kokushiRouteActive;
      void this.enginePool.pushEvents(exe,{
        handId:this.handId,seq:this.streamSeq,events:delta,
        matchContext:this._normalizedMatchContext(),opponentHandConstraints:this._streamConstraintPatch(),
        kokushiRoute:kokushiRouteActive,ponder:true,
      }).catch(()=>{});
    }else{
      this._syncedExecutable=exe;
      this.syncStreamState('committed_tail_sync',{ponder:true});
    }
  }
  async confirm(observedAction) {
    if(!this.pending||observedAction!==this.pending.output.response)throw Error('Client action does not match pending decision');
    const kind=observedAction.split(/\s+/)[0];
    const publicAction=['PLAY','LIZHI','CHI','PENG','GANG','ANGANG','BUGANG','KITA'].includes(kind)
      ? {state:`3 ${this.seat} ${observedAction}`,validact:null}:null;
    const ledger=publicAction?applyPublicEvent(this.pending.ledger,publicAction):this.pending.ledger;
    const requests=[...this.pending.input.requests];
    const responses=[...this.pending.input.responses,observedAction];
    const pendingExe=this.pending.executable;
    // The frozen bot reconstructs state from requests, not responses. A
    // verified own action must therefore also enter the public event stream.
    // Callers must not feed this same own-action notification a second time.
    if(requests.at(-1)?.observedCallBeforeDiscard&&kind==='PLAY'){
      // Once verified, retain the normal complete PENG event for all later
      // decisions. The discard has already been applied to the pending ledger.
      const {observedCallBeforeDiscard,...pon}=requests.pop();
      requests.push({...pon,state:pon.state+' '+observedAction.split(' ')[1],validact:null});
      responses[responses.length-1]='PASS';
    }else if(publicAction) {
      requests.push(publicAction);
      responses.push('PASS');
    }
    appendEvidence(`${this.directory}/confirmations.jsonl`,JSON.stringify({at:new Date().toISOString(),action:observedAction,decisionAt:this.pending.observedAt})+'\n');
    this.pending.callSearch?.cancel();
    this.requests=requests;this.responses=responses;this.ledger=ledger;
    this.pending=null;
    this._syncCommittedTail(pendingExe);
  }
}
