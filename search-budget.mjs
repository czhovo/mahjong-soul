const LONG=5.5,SHORT=3.5;
const LOW_DEBOUNCE_FRAMES=3,LOW_DEBOUNCE_MS=500;
const DECISION_CONTROLS=['PASS','CHI','PENG','GANG','LIZHI','HU','RONG','TSUMO','KITA','KYUSHU'];

export function isOwnDecisionFrame(frame){
 if(!frame||frame.result_page||frame.settlement?.complete||frame.terminal_phase?.name==='match_end')return false;
 const controls=frame.controls;
 if(controls&&DECISION_CONTROLS.some(k=>controls[k]))return true;
 if(frame.selection?.verified||frame.call_choices?.verified)return true;
 if(frame.round?.turn?.position==='self')return true;
 const tiles=frame.hand?.tiles;
 if(frame.hand?.complete&&Array.isArray(tiles)){
  const melds=frame.own_melds?.complete?(frame.own_melds.groups?.length??0):(Number.isInteger(frame.hand.meld_count)?frame.hand.meld_count:0);
  if(tiles.length===14-3*melds)return true;
 }
 return false;
}

export class SearchBudget {
 constructor(lowProfile=false){this.normal=lowProfile?SHORT:LONG;this.reduced=lowProfile?2.2:SHORT;this.seconds=this.normal;this.inSearch=false;this.lowSeen=false;this.lowStreak=0;this.lowSince=null;this.hand=null;this.messages=[];}
 static forEngine(engine){
  const b=new SearchBudget();
  b.seconds=b.normal=engine.searchSeconds;b.reduced=engine.reducedSearchSeconds??b.normal;
  return b;
 }
 resetLowDebounce(){this.lowStreak=0;this.lowSince=null;}
 beginHand(identity,timer,now=performance.now()){
  this.postMatch=false;
  if(identity){
   const key=JSON.stringify(identity);
   if(this.hand!==null&&key!==this.hand){
    if(this.normal!==this.reduced&&this.seconds===this.reduced)this.messages.push(`已恢复搜索预算至${this.normal}秒`);
    this.lowSeen=false;this.resetLowDebounce();this.seconds=this.normal;
   }
   this.hand=key;
  }
  this.observe(timer,now);
 }
 observeFrame(frame,{phase}={},now=performance.now()){
  if(phase==='post_match'||frame.terminal_phase?.name==='match_end'||frame.result_page?.kind==='match-result')this.postMatch=true;
  if(this.postMatch||frame.result_page||frame.settlement?.complete||!frame.hand?.complete||!isOwnDecisionFrame(frame)){this.resetLowDebounce();return;}
  this.observe(frame.time_reserve,now);
 }
 observe(timer,now=performance.now()){
  if(!timer?.verified||!Number.isInteger(timer.reserve_seconds)||timer.reserve_seconds<0)return;
  if(timer.reserve_seconds>5){this.resetLowDebounce();return;}
  if(this.seconds===this.reduced)return;
  this.lowStreak++;
  this.lowSince??=now;
  if(this.lowStreak<LOW_DEBOUNCE_FRAMES||now-this.lowSince<LOW_DEBOUNCE_MS)return;
  if(this.inSearch){this.lowSeen=true;return;}
  this.applyLow();
 }
 beginSearch(){this.inSearch=true;}
 endSearch(){
  this.inSearch=false;
  if(this.lowSeen){this.lowSeen=false;this.applyLow();
   if(this.report)for(const line of this.drain())this.report(line);
  }
 }
 applyLow(){
  if(this.seconds===this.reduced)return;
  this.seconds=this.reduced;
  this.resetLowDebounce();
  this.messages.push(`已降低搜索预算至${this.reduced}秒`);
 }
 drain(){return this.messages.splice(0);}
}

// A running engine keeps the executable selected at request start. Only the
// budget for future launches changes; the monitor never touches that process.
export async function captureWithDecisionTimer(capture,budget,searching,report){
 const hand=budget.hand,watch=!!searching&&!budget.lowSeen&&budget.seconds!==budget.reduced&&!budget.postMatch;
 const frame=await capture.capture(true,watch);
 if(watch&&budget.hand===hand&&!budget.postMatch&&frame.captureEvidence?.timeReserve?.verified){
  budget.observe(frame.captureEvidence.timeReserve);
  for(const message of budget.drain())report(message);
 }
 return frame;
}
