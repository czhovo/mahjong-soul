import {riichiEvents} from './confirmed-riichi.mjs';
import {GAME,remainingHands} from './game-rules.mjs';
import {assertVisibleHand} from './hand-ledger.mjs';
import {roundIdentity} from './round-boundary.mjs';
import {frameScale} from './discard-target.mjs';
import {callCombinations} from './planned-call-choice.mjs';
import {effectivePrevKitaCount} from './kita-evidence.mjs';

const meldEvidence=frame=>Object.fromEntries(GAME.positions.map(p=>{
 const m=p==='self'?frame.own_melds:frame.opponent_melds?.[p];
 return [p,m?.complete?JSON.stringify(m.groups.map(g=>JSON.stringify([g.kind,[...g.tiles].sort(),g.fromRelative,g.tiles[g.calledIndex]])).sort()):null];
}));
const changedMeldEvidence=(a,b)=>Object.keys(a).some(p=>a[p]!==null&&b[p]!==null&&a[p]!==b[p]);

export function hasReactionActionButton(controls){
 const c=controls??{};
 return !!(c.CHI||c.PENG||c.GANG||c.RONG||c.HU);
}

// Returns true if `evidence` corresponds to a discard already committed in `session.requests`
// that has since been superseded by later turns (another DRAW / PLAY / LIZHI / call).
export function isStaleCommittedDiscard(session,evidence){
 if(!evidence?.round?.seats||!evidence.position||!Number.isInteger(evidence.slot)||!evidence.tile)return false;
 const targetSeat=evidence.round.seats[evidence.position];
 if(!Number.isInteger(targetSeat))return false;
 const reqs=session?.requests??[];
 if(!reqs.length)return false;
 const rows=Array.from({length:4},()=>[]);
 let last=null;
 for(let i=0;i<reqs.length;i++){
  const w=(reqs[i]?.state??'').trim().split(/\s+/);
  if(w[0]!=='3')continue;
  const seat=Number(w[1]),kind=w[2];
  if(['CHI','PENG','GANG'].includes(kind)&&last&&seat!==last.seat&&rows[last.seat].at(-1)===last){
   rows[last.seat].pop();last=null;
  }
  if(['PLAY','LIZHI'].includes(kind)||(['CHI','PENG'].includes(kind)&&w.length===7)){
   last={index:i,seat,tile:w.at(-1)};
   rows[seat].push(last);
  }
 }
 const committed=rows[targetSeat]?.[evidence.slot];
 if(!committed||committed.tile!==evidence.tile)return false;
 // If any later request exists after this committed discard (e.g. another player's DRAW/PLAY/call),
 // it is strictly stale and must never be replayed as a fresh trigger discard.
 return committed.index<reqs.length-1;
}

// CHI fixes the source even during the dark part of the turn lamp. For PENG/GANG/RONG/HU
// require at least one actionable button alongside PASS and match the lit opponent turn.
export function matchesCallButtons(frame,event){
 const c=frame.controls??{};
 if(!c.PASS)return true;
 if(!hasReactionActionButton(c))return false;
 const w=(event?.state??'').split(' '),tile=w.at(-1);
 if(w[0]!=='3'||!['PLAY','LIZHI','CHI','PENG','BUGANG','KITA'].includes(w[2])||!frame.hand?.complete)return false;
 const pos=Object.keys(frame.round?.seat_identity?.seats??{}).find(p=>frame.round.seat_identity.seats[p]===Number(w[1]));
 const turn=frame.round.turn?.position;
 return !!pos&&pos!=='self'&&(!turn||turn===pos)&&(!c.CHI||pos==='left')&&
  ['CHI','PENG'].every(k=>!c[k]||callCombinations(frame.hand.tiles.map(t=>t.tile),k,tile).length>0);
}
// Detect single-frame recognition lag where PASS is visible on an opponent discard,
// but an expected legal PENG (or Yonma upstream CHI when only PASS appeared) has not yet been detected.
export function missingExpectedCallButtons(frame,event,{riichi=false}={}){
 const c=frame?.controls??{};
 if(!c.PASS||riichi||!frame?.hand?.complete||frame.hand.rejected?.length)return [];
 const rest=frame.round?.remaining?.value;
 if(Number.isInteger(rest)&&rest<=0)return [];
 const w=(event?.state??'').trim().split(/\s+/);
 if(w[0]!=='3')return [];
 const kind=w[2];
 const tile=['PLAY','LIZHI'].includes(kind)?w[3]:(['CHI','PENG'].includes(kind)&&w.length===7?w[6]:null);
 if(!tile)return [];
 const seats=frame.round?.seat_identity?.seats??{};
 const actor=Number(w[1]);
 if(!Number.isInteger(actor)||actor===seats.self)return [];
 const pos=Object.keys(seats).find(p=>seats[p]===actor);
 if(!pos||pos==='self')return [];
 const hand=frame.hand.tiles.map(t=>t.tile);
 const missing=[];
 if(!c.PENG&&callCombinations(hand,'PENG',tile).length>0)missing.push('PENG');
 const noCallButton=!c.CHI&&!c.PENG&&!c.GANG&&!c.RONG&&!c.HU;
 if(!GAME.sanma&&pos==='left'&&!tile.startsWith('Z')&&noCallButton&&callCombinations(hand,'CHI',tile).length>0){
  missing.push('CHI');
 }
 return missing;
}
export function promptDiscard(frame){
 const c=frame.controls,round=roundIdentity(frame);
 if(!round||!c?.PASS||(!c.CHI&&!c.PENG)||!frame.hand?.complete)return null;
 const lit=frame.round.turn?.position,position=c.CHI?'left':lit;
 if(!(['left','opposite','right']).filter(p=>GAME.positions.includes(p)).includes(position)||(lit&&lit!==position))return null;
 const r=frame.rivers?.[position],t=r?.tiles?.at(-1);
 if(!t?.color?.verified||t.tracking||typeof t.sideways!=='boolean')return null;
 // A rejected old identity does not obscure the last discard if every
 // occupied outline is accounted for by a decoded tile.
 const pad=2*frameScale(frame);
 if(!r.complete&&(!r.face_boxes?.length||r.face_count!==r.tiles.length||
    !r.face_boxes.every(([x,y,w,h])=>r.tiles.some(v=>v.center&&v.center[0]>=x-pad&&v.center[0]<=x+w+pad&&v.center[1]>=y-pad&&v.center[1]<=y+h+pad))))return null;
 const hand=frame.hand.tiles.map(v=>v.tile);
 if(['CHI','PENG'].some(k=>c[k]&&!callCombinations(hand,k,t.tile).length))return null;
 return {round,position,slot:r.tiles.length-1,tile:t.tile,sideways:t.sideways,melds:meldEvidence(frame),
  event:{state:`3 ${round.seats[position]} ${t.sideways?'LIZHI':'PLAY'} ${t.tile}`,validact:null}};
}

// Keep the last complete prefix for each river across unread animation frames.
// A complete shrink (called-away tile) replaces the prefix; never carry it
// across a round boundary or invent the identity of an unread new tile.
export class ReactionObservationCache {
 observe(frame){
  const round=roundIdentity(frame),key=JSON.stringify(round);
  if(!round)return null;
  if(this.key!==key){this.key=key;this.before=null;this.priorMelds={};}
  const evidence=newDiscardEvidence(this.before,frame);
  if(!this.before)this.before={round:structuredClone(frame.round),rivers:{}};
  const seats=GAME.positions,groups=p=>p==='self'?frame.own_melds:frame.opponent_melds?.[p];
  const signature=g=>JSON.stringify([g.kind,g.tiles,g.calledIndex,g.fromRelative]);
  for(const p of seats.slice(1)){
   const old=this.before.rivers[p],r=frame.rivers?.[p];if(!r?.complete)continue;
   if(old&&r.tiles.length<old.tiles.length){
    const taken=old.tiles.length===r.tiles.length+1&&r.tiles.every((t,i)=>old.tiles[i].tile===t.tile)&&seats.some((owner,i)=>
     groups(owner)?.complete&&groups(owner).groups.some(g=>['CHI','PENG','GANG'].includes(g.kind)&&
      seats[(i+(GAME.relativeOffset[g.fromRelative]))%GAME.players]===p&&g.tiles?.[g.calledIndex]===old.tiles.at(-1).tile&&
      this.priorMelds[owner]&&!this.priorMelds[owner].includes(signature(g))));
    if(!taken)continue;
   }
   this.before.rivers[p]=structuredClone(r);
  }
  for(const owner of seats)if(groups(owner)?.complete)this.priorMelds[owner]=groups(owner).groups.map(signature);
  return evidence;
 }
}

export function newDiscardEvidence(recent,frame,{includeSelf=false}={}){
 const round=roundIdentity(frame);
 if(!round||!recent||JSON.stringify(roundIdentity(recent))!==JSON.stringify(round))return null;
 const additions=[];
 for(const p of (includeSelf?GAME.positions:GAME.opponents)){
  const a=recent.rivers?.[p],b=frame.rivers?.[p];
  if(!a?.complete||!b||a.tiles.some((t,i)=>t.tile!==b.tiles[i]?.tile)||b.tiles.length<a.tiles.length)continue;
  for(const [i,t] of b.tiles.slice(a.tiles.length).entries())additions.push({p,t,slot:a.tiles.length+i});
 }
 if(additions.length!==1)return null;
 const {p,t,slot}=additions[0];
 if(!t.color?.verified||t.tracking||typeof t.sideways!=='boolean'||t.row*6+t.column!==slot)return null;
 return {round,position:p,slot,tile:t.tile,sideways:t.sideways,melds:meldEvidence(frame),event:{state:`3 ${round.seats[p]} ${t.sideways?'LIZHI':'PLAY'} ${t.tile}`,validact:null}};
}

// Decision availability is independent of complete historical river OCR.
// Preserve the protocol prefix; never restore a snapshot or invent missing
// public events. The concealed hand still has to match the committed ledger.
export function currentDecision(session,before,frame,recent,{consumed=[],publicMode=false,reactionEvidence=null}={}){
 if(session.pending||!session.ledger?.hand||!frame.hand?.complete||!frame.own_melds?.complete)return null;
 const round=roundIdentity(frame);
 if(!round||JSON.stringify(round)!==JSON.stringify(roundIdentity(before)))return null;
 const tiles=frame.hand.tiles,visible=tiles.map(t=>t.tile);
 if(tiles.length===14-3*frame.own_melds.groups.length){
  // The recognizer keeps the separate drawn tile last. Confirm the other
  // tiles exactly, so a changed hand can never be treated as a new draw.
  try{assertVisibleHand(session.ledger,visible.slice(0,-1));}catch{return null;}
  // Preserve readable new public tails per seat independently so one incomplete
  // river never discards another seat's verified LIZHI/PLAY events.
  const prefix=[];
  const start=publicMode?session.ledger.lastPlayer:round.seats.self;
  const declared=new Set();
  for(const q of session.requests??[]){
   const m=/^3 ([0-3]) LIZHI /.exec(q?.state??'');
   if(m)declared.add(Number(m[1]));
  }
  if(Number.isInteger(start)){
   for(let n=1;n<GAME.players;n++){
    const seat=(start+n)%GAME.players;if(seat===round.seats.self)break;
    const p=Object.keys(round.seats).find(p=>round.seats[p]===seat);
    const a=before.rivers?.[p],b=frame.rivers?.[p];
    if(!b?.tiles?.length)continue;
    const seatCompatible=Boolean(a&&b.tiles.length>=a.tiles.length&&!a.tiles.some((t,i)=>t.tile!==b.tiles[i]?.tile));
    if(seatCompatible){
     const seatEvents=[];let ok=true;
     for(const [i,t] of b.tiles.slice(a.tiles.length).entries()){
      if(!t.color?.verified||t.tracking||typeof t.sideways!=='boolean'){ok=false;break;}
      if(i||session.requests?.at(-1)?.state!==`3 ${seat} DRAW`)seatEvents.push({state:`3 ${seat} DRAW`,validact:null,historyOrderCertain:false});
      if(GAME.sanma&&i===0){
       const now=frame.kita?.[p]?.count,old=effectivePrevKitaCount(before.kita?.[p],now);
       if(Number.isInteger(old)&&Number.isInteger(now)&&now>=old&&now<=4)
        for(let k=old;k<now;k++)seatEvents.push({state:`3 ${seat} KITA Z4`,validact:null,historyOrderCertain:false},{state:`3 ${seat} DRAW`,validact:null,historyOrderCertain:false});
      }
      seatEvents.push({state:`3 ${seat} ${t.sideways?'LIZHI':'PLAY'} ${t.tile}`,validact:null,historyOrderCertain:false});
     }
     if(ok){
      prefix.push(...seatEvents);
      if(seatEvents.some(e=>e.state.startsWith(`3 ${seat} LIZHI `)))declared.add(seat);
      continue;
     }
    }
    // Even if this seat's river prefix is partially incompatible, never drop
    // a newly verified sideways riichi declaration for an undeclared seat.
    if(!declared.has(seat)){
     const riichiTile=b.tiles.find(t=>t?.sideways===true&&t.color?.verified&&!t.tracking&&t.tile);
     if(riichiTile){
      prefix.push({state:`3 ${seat} DRAW`,validact:null,historyOrderCertain:false});
      prefix.push({state:`3 ${seat} LIZHI ${riichiTile.tile}`,validact:null,historyOrderCertain:false});
      declared.add(seat);
     }
    }
   }
  }
  const consumedMatch=consumed.every((s,i)=>prefix[i]?.state===s);
  let keptPrefix;
  if(consumedMatch){
   keptPrefix=prefix.slice(consumed.length);
  }else{
   keptPrefix=[];
   const lastCommitted=session.requests?.at(-1)?.state??null;
   const lastConsumed=consumed.at(-1)??null;
   for(const e of prefix){
    const m=/^3 ([0-3]) LIZHI /.exec(e.state);
    if(!m||consumed.includes(e.state))continue;
    const drawState=`3 ${m[1]} DRAW`;
    const prevState=keptPrefix.at(-1)?.state??lastConsumed??lastCommitted;
    if(prevState!==drawState){
     keptPrefix.push({state:drawState,validact:null,historyOrderCertain:false});
    }
    keptPrefix.push(e);
   }
  }
  return {requests:[...keptPrefix,{state:`2 ${visible.at(-1)}`,validact:'PLAY'}],estimated:true,
   assumptions:['历史观察未能完整衔接；保留已提交历史，以与账本完全一致的当前手牌和新摸牌立即决策，不重建']};
 }
 if(frame.controls?.PASS){
  if(!hasReactionActionButton(frame.controls))return null;
  try{assertVisibleHand(session.ledger,visible);}catch{return null;}
  const fresh=newDiscardEvidence(recent,frame);
  const candidates=[promptDiscard(frame),fresh,reactionEvidence].filter(e=>e&&!isStaleCommittedDiscard(session,e));
  const evidence=candidates.find(e=>matchesCallButtons(frame,e.event));
  if(evidence&&(!frame.controls.CHI||evidence.position==='left')&&JSON.stringify(evidence.round)===JSON.stringify(round)&&
     !changedMeldEvidence(evidence.melds??{},meldEvidence(frame))){
   const river=frame.rivers?.[evidence.position],t=river?.tiles?.[evidence.slot];
   if(river?.tiles.length===evidence.slot+1&&t?.tile===evidence.tile&&t.sideways===evidence.sideways&&t.color?.verified&&!t.tracking){
    const reused=before.rivers?.[evidence.position]?.tiles.length===evidence.slot+1&&session.requests?.at(-1)?.state===riichiEvents([evidence.event],session.requests?.slice(0,-1))[0].state&&session.responses?.at(-1)==='PASS';
    return {requests:[evidence.event],reuseObserved:reused,estimated:true,
     assumptions:['保留已提交历史，使用已观察到的新增弃牌响应当前按钮；无关牌河不阻塞反应决策']};
   }
  }
  const event=session.requests?.at(-1);
  if(changedMeldEvidence(meldEvidence(before),meldEvidence(frame)))return null;
  if(!/^3 [0-3] (PLAY|LIZHI|CHI|PENG|BUGANG) /.test(event?.state??''))return null;
  const seat=Number(event.state.split(' ')[1]);
  const p=Object.keys(round.seats).find(p=>round.seats[p]===seat);
  if(!matchesCallButtons(frame,event))return null;
  const previous=before.rivers?.[p],next=frame.rivers?.[p];
  if(!previous?.complete||!next?.complete||JSON.stringify(previous.tiles.map(t=>t.tile))!==JSON.stringify(next.tiles.map(t=>t.tile)))return null;
  try{assertVisibleHand(session.ledger,visible);}catch{return null;}
  return {requests:[event],reuseObserved:true};
 }
 return null;
}
