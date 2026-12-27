const LONG=5.5,SHORT=3.5;
const LOW_DEBOUNCE_FRAMES=3,LOW_DEBOUNCE_MS=500;
export function isOwnDecisionFrame(frame){
 if(!frame?.hand?.complete)return false;
 const c=frame.controls??{};
 return frame.hand.phase==='discard'||!!(frame.selection?.verified||frame.call_choices?.verified||
  c.PASS||c.CHI||c.PENG||c.GANG||c.ANGANG||c.BUGANG||c.LIZHI||c.RONG||c.TSUMO||c.HU||c.KYUSHU||c.KITA);
}
export class SearchBudget {
 constructor(lowProfile=false){this.normal=lowProfile?SHORT:LONG;this.reduced=lowProfile?2.2:SHORT;this.seconds=this.normal;this.inSearch=false;this.lowSeen=false;this.lowUsed=false;this.lowStreak=0;this.lowSince=null;this.hand=null;this.messages=[];}
 static forEngine(engine){
  const b=new SearchBudget();
  b.seconds=b.normal=engine.searchSeconds;b.reduced=engine.reducedSearchSeconds??b.normal;
  return b;
 }
 resetLowDebounce(){this.lowStreak=0;this.lowSince=null;}
 beginHand(identity,timer,now=performance.now()){
  this.postMatch=false;
  this.resetLowDebounce();
  if(identity){
   const key=JSON.stringify(identity);
   if(this.hand!==null&&key!==this.hand){
    if(this.normal!==this.reduced&&this.seconds===this.reduced&&this.lowUsed)this.messages.push(`已恢复搜索预算至${this.normal}秒`);
    this.lowSeen=false;this.lowUsed=false;this.seconds=this.normal;
   }
   this.hand=key;
  }
  if(timer)this.observe(timer,now);
 }
 observeFrame(frame,{phase}={},now=performance.now()){
  if(phase==='post_match'||frame.terminal_phase?.name==='match_end'||frame.result_page?.kind==='match-result')this.postMatch=true;
  if(this.postMatch||frame.result_page||frame.settlement?.complete||!isOwnDecisionFrame(frame)){this.resetLowDebounce();return;}
  this.observe(frame.time_reserve,now);
 }
 observe(timer,now=performance.now()){
  if(this.seconds===this.reduced||!timer?.verified||!Number.isInteger(timer.reserve_seconds)||timer.reserve_seconds<0)return;
  if(timer.reserve_seconds>5){this.resetLowDebounce();return;}
  this.lowStreak++;
  this.lowSince??=now;
  if(this.lowStreak<LOW_DEBOUNCE_FRAMES||now-this.lowSince<LOW_DEBOUNCE_MS)return;
  if(this.inSearch){this.lowSeen=true;return;}
  this.applyLow();
 }
 beginSearch(){
  this.inSearch=true;
  if(this.normal!==this.reduced&&this.seconds===this.reduced&&!this.lowUsed){
   this.lowUsed=true;
   this.messages.push(`已降低搜索预算至${this.reduced}秒`);
   if(this.report)for(const line of this.drain())this.report(line);
  }
 }
 endSearch(){
  this.inSearch=false;
  if(this.lowSeen){this.lowSeen=false;this.applyLow();}
 }
 applyLow(){
  if(this.seconds===this.reduced)return;
  this.seconds=this.reduced;
  this.resetLowDebounce();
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
