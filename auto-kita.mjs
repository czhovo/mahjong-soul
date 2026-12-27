// Both a North decision and confirmed riichi can enable the fifth toolbar switch.
import {GAME} from './game-rules.mjs';
import {toolbarPoint} from './toolbar-point.mjs';

export function isManualNorthOnly(adapter,{riichi=false}={}){
 if(adapter?.kokushiRoute?.active)return true;
 if(riichi)return false;
 return Boolean(adapter?.opponentKokushiThreat===true||adapter?.defenseManualNorth===true);
}

export function resetOpponentKokushiThreat(adapter){
 if(!adapter)return;
 adapter.opponentKokushiThreat=false;
 adapter.defenseManualNorth=false;
 delete adapter.opponentKokushiToggle;
}

export async function disableAutoNorthIfNeeded(frame,adapter,{riichi=false}={}){
 if(!GAME.sanma||!isManualNorthOnly(adapter,{riichi}))return false;
 if(adapter.kokushiRoute?.active)return adapter.kokushiRoute.disableAutoNorth(frame,adapter);
 if(!frame?.auto_kita?.verified||!frame.auto_kita.enabled)return false;
 const st=adapter.opponentKokushiToggle??={at:null,frame:null};
 const fresh=Number.isFinite(frame.captureStartedMono)?frame.captureStartedMono>st.at:frame.id!==st.frame;
 if(st.at==null||(fresh&&performance.now()-st.at>1200)){
  st.at=performance.now();st.frame=frame.id;
  await adapter.sendClick(frame,toolbarPoint(frame,'kita3'),'toggle');
  delete adapter.autoKitaOutput;
 }
 return true;
}

export class AutoKita {
 async update(frame,adapter,{riichiConfirmed=false,kitaDecision=false,allowKokushiFallback=false}={}){
  this.confirmedNow=false;
  this.receipt=null;
  if(!riichiConfirmed&&(adapter.opponentKokushiThreat===true||adapter.defenseManualNorth===true))return false;
  if(adapter.kokushiRoute?.active&&!allowKokushiFallback)return false;
  if(!kitaDecision&&!adapter.autoKitaOutput?.requested&&!(riichiConfirmed&&
     (frame.auto_win?.verified?frame.auto_win.enabled:adapter.autoWinOutput?.sentAt!=null)))return false;
  const state=adapter.autoKitaOutput??={sentAt:null,confirmed:false,onFrames:0,lastOnFrame:null,offFrames:0,lastFrame:null,unverifiedFrames:0,lastUnverifiedFrame:null};
  if(kitaDecision&&!allowKokushiFallback)state.requested=true;
  const toggle=frame.auto_kita;
  if(state.sentAt!==null&&(!Number.isFinite(frame.captureStartedMono)||frame.captureStartedMono<state.sentAt))return false;
  if(toggle?.verified&&toggle.enabled){
   state.offFrames=0;state.unverifiedFrames=0;
   if(state.sentAt===null){
    state.confirmed=true;state.onFrames=2;state.lastOnFrame=frame.id;return false;
   }
   if(state.lastOnFrame!==frame.id){state.onFrames=(state.onFrames??0)+1;state.lastOnFrame=frame.id;}
   if(state.onFrames>=2){
    if(!state.confirmed)this.confirmedNow=true;
    state.confirmed=true;
   }
   return false;
  }
  state.onFrames=0;state.lastOnFrame=null;
  if(!toggle?.verified){
   state.offFrames=0;
   if(state.confirmed)return false;
   if(state.sentAt===null)return false;
   if(state.lastUnverifiedFrame!==frame.id){state.unverifiedFrames=(state.unverifiedFrames??0)+1;state.lastUnverifiedFrame=frame.id;}
   if(state.unverifiedFrames<3||performance.now()-state.sentAt<2000)return false;
  }else{
   state.unverifiedFrames=0;state.lastUnverifiedFrame=null;
   if(state.lastFrame!==frame.id){state.offFrames++;state.lastFrame=frame.id;}
   if(state.sentAt!==null&&(state.offFrames<2||performance.now()-state.sentAt<1000))return false;
  }
  try{this.receipt=await adapter.sendClick(adapter.latest??frame,toolbarPoint(frame,'kita3'),"toggle");}catch(error){
   if(error.outputOutcomeUnknown){
    state.sentAt=performance.now();state.confirmed=false;state.onFrames=0;state.lastOnFrame=null;state.offFrames=0;state.unverifiedFrames=0;state.lastUnverifiedFrame=null;state.lastFrame=frame.id;
    error.autoKitaOutputPending=true;
   }
   throw error;
  }
  state.sentAt=performance.now();state.confirmed=false;state.onFrames=0;state.lastOnFrame=null;state.offFrames=0;state.unverifiedFrames=0;state.lastUnverifiedFrame=null;state.lastFrame=frame.id;
  return true;
 }
}

export function requestAutoKita(adapter){
 if(!adapter||isManualNorthOnly(adapter))return null;
 const state=adapter.autoKitaOutput??={sentAt:null,confirmed:false,onFrames:0,lastOnFrame:null,offFrames:0,lastFrame:null,unverifiedFrames:0,lastUnverifiedFrame:null};
 state.requested=true;
 return state;
}

export function noteManualKitaClick(adapter,frame,now=performance.now()){
 const state=adapter.autoKitaOutput??={sentAt:null,confirmed:false,onFrames:0,lastOnFrame:null,offFrames:0,lastFrame:null,unverifiedFrames:0,lastUnverifiedFrame:null};
 state.sentAt=now;
 state.offFrames=0;
 state.lastFrame=frame?.id??null;
 return state;
}

export async function applyKitaDecision(frame,adapter,{allowKokushiFallback=false}={}){
 const toggle=new AutoKita();
 const sent=await toggle.update(frame,adapter,{kitaDecision:true,allowKokushiFallback});
 return {autoKita:true,sent,confirmedNow:toggle.confirmedNow,enabled:!!(frame.auto_kita?.verified&&frame.auto_kita.enabled),receipt:toggle.receipt};
}
