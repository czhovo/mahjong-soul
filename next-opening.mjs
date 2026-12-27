import {GAME,remainingHands,extensionFlags} from './game-rules.mjs';
import {roundIdentity} from './round-boundary.mjs';
import {openingPrefix} from './opening-prefix.mjs';
import {canRecoverOpening} from './opening-entry.mjs';
import {snapshotRecovery} from './snapshot-recovery.mjs';
// Abortive draws (九种九牌 / 四风连打 / 四家立直 / 四杠散了 / 三家和了) and same-round
// restarts never show a score settlement overlay in Mahjong Soul.
export function isAbortiveDrawTransition({
 sameRoundReset=false,
 previous=null,
 nextIdentity=null,
 lastObservedRemaining=null,
 tableScores=null,
 nextSticks=null,
}={}){
 if(sameRoundReset===true)return true;
 if(!previous||!nextIdentity)return false;
 const prevWind=previous.wind??0;
 const prevHand=previous.context?.hand_index;
 const prevHonba=previous.context?.honba;
 const sameHandHonbaPlusOne=nextIdentity.wind===prevWind&&nextIdentity.hand===prevHand&&nextIdentity.honba===prevHonba+1;
 if(!sameHandHonbaPlusOne)return false;
 if(!Number.isInteger(lastObservedRemaining)||lastObservedRemaining<=0)return false;
 if(tableScores?.complete&&Array.isArray(previous.context?.scores)&&previous.seats){
  let riichiPaid=0;
  for(const p of GAME.positions){
   const prevScore=previous.context.scores[previous.seats[p]];
   const curScore=tableScores.scores?.[p]?.value;
   if(!Number.isInteger(prevScore)||!Number.isInteger(curScore))continue;
   const delta=curScore-prevScore;
   // In an abortive draw, each player's score either stays unchanged or drops by 1000 (riichi stick).
   if(delta!==0&&delta!==-1000)return false;
   if(delta===-1000)riichiPaid+=1;
  }
  if(Number.isInteger(nextSticks)&&Number.isInteger(previous.context?.riichi_sticks)){
   if(nextSticks-previous.context.riichi_sticks!==riichiPaid)return false;
  }
 }
 return true;
}

export function estimatedNextOpening(previous,frame,{allowSameRound=false,abortiveDraw=false}={}){
 const r=roundIdentity(frame),scores=[];
 if(!r)throw Error('Opening round unreadable');
 if(!previous.context?.scores||!previous.seats)throw Error('Previous score basis missing');
 if(!allowSameRound&&r.wind===(previous.wind??0)&&r.hand===previous.context.hand_index&&r.honba===previous.context.honba)throw Error('Still in the same hand');
 let prefix;
 try{prefix=openingPrefix(frame,{allowPending:true});}
 catch(error){if(!canRecoverOpening(frame,error))throw error;prefix={snapshot:snapshotRecovery(frame)};}
 for(const p of GAME.positions)scores[r.seats[p]]=previous.context.scores[previous.seats[p]];
 const sticks=frame.round.counters.riichi_sticks;
 if(!Number.isInteger(sticks))throw Error('Opening deposits unreadable');
 const delta=((previous.context.riichi_sticks??0)-sticks)*1000;
 // Unknown settlement is a deliberate approximation, never a confirmed ledger.
 scores[r.seats.self]+=delta;
 const isAbortive=Boolean(allowSameRound||abortiveDraw);
 return {...prefix,wind:r.wind,seats:r.seats,openingFrame:frame,context:{...previous.context,scores,riichi_sticks:sticks,honba:r.honba,hand_index:r.hand,
  remaining_scheduled_hands:remainingHands(r.wind,r.hand),is_last_scheduled_hand:remainingHands(r.wind,r.hand)===1,
  ...extensionFlags(r.wind,r.hand),
  tie_priority:GAME.seats.map(s=>(s-r.hand+(GAME.players+1))%GAME.players),estimated:true,
  source:'estimated-missing-settlement',assumptions:isAbortive
   ?['途中流局/同局重开无结算页，沿用上次已知点数并按座位映射','供托差额暂记自己，待后续牌桌中央点数校正']
   :['结算漏读，沿用上次已知点数并按座位映射','未知点数转移暂按零估计；供托差额暂记自己']}};
}

// Carry only an already verified settlement into an observed first turn.
// Center-score proofs must already be stable, conserved and mapped to old seats.
export function nextOpening(previous,proof,frame,{allowSnapshot=false,allowSameRound=false}={}){
 if(!proof?.verified||proof.source!=='visible-settlement'||!Number.isInteger(proof.riichiSticks)||proof.riichiSticks<0)throw Error('Verified settlement required');
 const r=roundIdentity(frame);
 if(!r)throw Error('Opening round unreadable');
 const oldHand=previous.context.hand_index;
 const oldWind=previous.wind??previous.resume?.before?.round?.wind;
 const repeated=r.wind===oldWind&&r.hand===oldHand&&(r.honba===previous.context.honba+1||(allowSameRound&&r.honba===previous.context.honba));
 // Passive settlements (including table-score fallback retained across frames while
 // dealing finishes) legitimately advance to honba + 1 on a dealer-noten exhaustive draw.
 const passive=proof.progressionEvidence==='settlement-and-next-opening';
 const advanced=r.wind===oldWind+(oldHand===GAME.players?1:0)&&r.hand===(oldHand===GAME.players?1:oldHand+1)&&(r.honba===0||(passive&&r.honba===previous.context.honba+1));
 if(!repeated&&!advanced)throw Error('Unverified round progression');
 const seats=r.seats,oldSeats=proof.seats,scores=[],permutation=[];
 for(const p of GAME.positions){
  if(seats[p]!==((oldSeats[p]+(advanced?GAME.players-1:0))%GAME.players))throw Error('Seat progression mismatch');
  scores[seats[p]]=proof.scores[oldSeats[p]];permutation[oldSeats[p]]=seats[p];
 }
 if(frame.round.counters.riichi_sticks!==proof.riichiSticks)throw Error('Opening counters not verified');
 let prefix;
 try{prefix=openingPrefix(frame,{allowPending:allowSnapshot});}catch(error){
  if(!allowSnapshot||!canRecoverOpening(frame,error))throw error;
  prefix={snapshot:snapshotRecovery(frame)};
 }
 return {...prefix,wind:r.wind,seats,hand:prefix.hand,draw:prefix.draw,
  indicator:prefix.indicator,rivers:prefix.rivers,openingFrame:frame,
  context:{...previous.context,estimated:false,assumptions:[],scores,riichi_sticks:proof.riichiSticks,honba:r.honba,hand_index:r.hand,
   remaining_scheduled_hands:remainingHands(r.wind,r.hand),is_last_scheduled_hand:remainingHands(r.wind,r.hand)===1,
   ...extensionFlags(r.wind,r.hand),
   tie_priority:previous.context.tie_priority.map(s=>permutation[s]),source:`verified-settlement:${proof.observationId};opening:${frame.id}`}};
}
