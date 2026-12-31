import {GAME} from './game-rules.mjs';
import {roundIdentity} from './round-boundary.mjs';
import {nineTerminalsOpening} from './nine-terminals.mjs';
import {toolbarPoint} from './toolbar-point.mjs';

const orphans='W1 W9 B1 B9 T1 T9 Z1 Z2 Z3 Z4 Z5 Z6 Z7'.split(' ');
const counts=hand=>orphans.map(t=>hand.filter(x=>x===t).length);
const progress=c=>c.filter(n=>n>0).length+Number(c.some(n=>n>=2));

export function kokushiDiscards(hand){
 const c=counts(hand),best=progress(c);
 return [...new Set(hand)].filter(t=>{
  const i=orphans.indexOf(t);
  if(i<0)return true;
  if(c[i]===1)return false;
  const next=c.slice();next[i]--;
  return progress(next)===best;
 });
}

function ownDiscardCount(frame,history,seat){
 let confirmed=0;
 if(Array.isArray(history)&&Number.isInteger(seat)){
  for(const r of history){
   const w=(r?.state??'').trim().split(/\s+/);
   if(w[0]==='0'){confirmed=0;continue;}
   if(w[0]==='3'&&Number(w[1])===seat&&(w[2]==='PLAY'||w[2]==='LIZHI'))confirmed++;
  }
 }
 const river=frame?.rivers?.self;
 const riverCount=river?.complete&&Array.isArray(river.tiles)?river.tiles.length:0;
 return Math.max(confirmed,riverCount);
}

function hasOwnMeld(frame,history,seat){
 if(frame?.own_melds?.complete&&Array.isArray(frame.own_melds.groups)&&frame.own_melds.groups.length>0)return true;
 if(Array.isArray(history)&&Number.isInteger(seat)){
  let open=false;
  for(const r of history){
   const w=(r?.state??'').trim().split(/\s+/);
   if(w[0]==='0'){open=false;continue;}
   if(w[0]==='3'&&Number(w[1])===seat&&['CHI','PENG','GANG','ANGANG'].includes(w[2]))open=true;
  }
  if(open)return true;
 }
 return false;
}

function hasOpponentDefenseThreat(frame,history,seat){
 // 1) Visual check on frame (opponent riichi or >=3 exposed/declared melds; kita is excluded).
 if(frame){
  for(const p of GAME.opponents){
   if(frame.rivers?.[p]?.tiles?.some(t=>t?.sideways===true))return true;
   if(frame.round?.riichi?.[p]===true||frame.riichi?.[p]===true)return true;
   const melds=frame.opponent_melds?.[p];
   if(Array.isArray(melds?.groups)&&melds.groups.length>=3)return true;
  }
 }
 // 2) History check (opponent LIZHI or >=3 melds from CHI/PENG/GANG/ANGANG; BUGANG and KITA do not add meld count).
 if(Array.isArray(history)){
  const meldCounts=new Map();
  let oppRiichi=false;
  for(const r of history){
   const w=(r?.state??'').trim().split(/\s+/);
   if(w[0]==='0'){meldCounts.clear();oppRiichi=false;continue;}
   if(w[0]!=='3')continue;
   const actor=Number(w[1]);
   if(!Number.isInteger(actor)||actor===seat)continue;
   if(w[2]==='LIZHI'){oppRiichi=true;continue;}
   if(w[2]==='CHI'||w[2]==='PENG'||w[2]==='GANG'||w[2]==='ANGANG'){
    meldCounts.set(actor,(meldCounts.get(actor)??0)+1);
   }
  }
  if(oppRiichi)return true;
  for(const n of meldCounts.values())if(n>=3)return true;
 }
 return false;
}

function outsideFromHistory(history,seat){
 const outside=new Map();
 const add=t=>{if(t)outside.set(t,(outside.get(t)??0)+1);};
 if(!Array.isArray(history))return outside;
 let snapshotDora=[],eventDora=[],lastDiscard=null;
 for(const r of history){
  const w=(r?.state??'').trim().split(/\s+/);
  if(w[0]==='0'){outside.clear();snapshotDora=[];eventDora=[];lastDiscard=null;continue;}
  if(typeof r?.doraIndicators==='string'){
   const list=r.doraIndicators.trim().split(/\s+/).filter(Boolean);
   if(list.length>=snapshotDora.length)snapshotDora=list;
  }
  if(w[0]==='DORA'){if(w[1])eventDora.push(w[1]);continue;}
  if(w[0]!=='3')continue;
  const kind=w[2];
  if(kind==='PLAY'||kind==='LIZHI'){add(w[3]);lastDiscard=w[3]||null;}
  else if(kind==='KITA'){add(w[3]||'Z4');}
  else if(kind==='CHI'||kind==='PENG'){
   // Called tile was already counted when discarded; add the 2 concealed meld tiles + optional post-call discard.
   add(w[4]);add(w[5]);
   if(w[6]){add(w[6]);lastDiscard=w[6];}else{lastDiscard=null;}
  }else if(kind==='GANG'){
   if(w[4]){add(w[4]);add(w[5]);add(w[6]);}
   else{const gt=w[3]||lastDiscard;for(let i=0;i<3;i++)add(gt);}
   lastDiscard=null;
  }else if(kind==='ANGANG'){
   if(Number(w[1])!==seat){for(let i=0;i<4;i++)add(w[3]);}
   lastDiscard=null;
  }else if(kind==='BUGANG'){
   add(w[3]);
   lastDiscard=null;
  }
 }
 // Use the longest observed dora indicator snapshot (or initial indicator + DORA events) once.
 const doraList=snapshotDora.length>=eventDora.length?snapshotDora:eventDora;
 for(const t of doraList)add(t);
 return outside;
}

function impossible(frame,hand,history=null,seat=null){
 const c=counts(hand);
 let outside;
 if(frame){
  outside=new Map();
  const add=t=>outside.set(t,(outside.get(t)??0)+1);
  for(const p of GAME.positions){
   const r=frame.rivers?.[p];
   if(r?.complete)for(const t of r.tiles)if(t.color?.verified&&!t.tracking)add(t.tile);
   const m=p==='self'?frame.own_melds:frame.opponent_melds?.[p];
   if(m?.complete)for(const g of m.groups)for(const tile of g.tiles)add(tile.tile??tile);
   const north=frame.kita?.[p]?.count;
   if(Number.isInteger(north)&&north>=0&&north<=4)for(let n=0;n<north;n++)add('Z4');
  }
  if(frame.dora?.complete)for(const t of frame.dora.tiles)add(t.tile??t);
  // Merge history-only dead tiles when frame lacks river/dora visibility.
  if(Array.isArray(history)){
   const histOut=outsideFromHistory(history,seat);
   for(const [t,n] of histOut)if(n>(outside.get(t)??0))outside.set(t,n);
  }
 }else{
  outside=outsideFromHistory(history,seat);
 }
 // Do not count a currently offered winning tile as an inaccessible fourth copy.
 if(frame?.controls?.RONG||frame?.controls?.TSUMO||frame?.controls?.HU)return false;
 if(orphans.some((t,i)=>!c[i]&&(outside.get(t)??0)>=4))return true;
 if(!c.some(n=>n>=2)&&orphans.every(t=>(outside.get(t)??0)>=3))return true;
 const wall=frame?.round?.remaining;
 if(Number.isInteger(wall?.value)&&!wall.estimated){
  const needed=14-progress(c);
  if(needed>0&&(hand.length===14?needed>wall.value:(needed>1&&needed>wall.value)))return true;
 }
 return false;
}

export class KokushiRoute {
 active=false;
 openingTrial='unused';
 _syncRoundKey(frame){
  const id=frame?roundIdentity(frame):null;
  if(!id)return null;
  const key=JSON.stringify(id);
  if(this.key&&this.key!==key){
   this.active=false;this.finished=false;this.toggleAt=null;this.openingTrial='unused';
  }
  this.key=key;
  return id;
 }
 _evaluate({frame=null,hand=null,history=null,seat=null,checkThird=false}={}){
  if(this.finished){this.active=false;return false;}
  if(hasOwnMeld(frame,history,seat)){
   this.active=false;this.finished=true;return false;
  }
  if(!Array.isArray(hand)||![13,14].includes(hand.length))return this.active;
  const kinds=orphans.filter(t=>hand.includes(t)).length;
  // 1) Permanent termination (dead wait / no pair possible / insufficient wall)
  if((this.active||kinds>=10)&&impossible(frame,hand,history,seat)){
   this.active=false;this.finished=true;return false;
  }
  // 2) Reversible defense release: after 6 own discards, exactly 10 orphan kinds,
  //    and at least one opponent has riichi or >=3 melds (excluding sanma kita / bugang double-count).
  if(kinds===10&&ownDiscardCount(frame,history,seat)>=6&&hasOpponentDefenseThreat(frame,history,seat)){
   this.active=false;
   this.openingTrial='closed';
   return false;
  }
  // 3) >=11 kinds locks (or re-locks after defense release) whenever not permanently impossible.
  if(kinds>=11){
   this.active=true;this.openingTrial='closed';return true;
  }
  // 4) 10 kinds without defense release condition locks the route.
  if(kinds===10){
   this.active=true;this.openingTrial='closed';return true;
  }
  // 5) Opening 9-kind trial and 3-draw expiration.
  if(this.openingTrial==='unused'&&kinds===9&&frame){
   const opening=frame.controls?.KYUSHU||nineTerminalsOpening(frame)===true||
    (hand.length===13&&GAME.positions.every(p=>{
     const meld=p==='self'?frame.own_melds:frame.opponent_melds?.[p];
     return frame.rivers?.[p]?.complete&&frame.rivers[p].tiles.length===0&&meld?.complete&&!meld.groups.length;
    }));
   if(opening){this.active=true;this.openingTrial='pending';}
  }
  if(this.openingTrial==='pending'&&checkThird){
   this.checkThirdDraw(frame,history,seat,hand);
  }
  if(this.openingTrial==='closed'&&kinds<10){
   this.active=false;
  }
  if(this.active&&impossible(frame,hand,history,seat)){
   this.active=false;this.finished=true;
  }
  return this.active;
 }
 observe(frame,session){
  const id=this._syncRoundKey(frame);
  if(this.finished||!frame?.hand?.complete||frame.hand.rejected?.length)return;
  const hand=frame.hand.tiles.map(t=>t.tile);
  const sameHand=Boolean(id&&session?.discardObservation&&
   this.key===JSON.stringify(roundIdentity(session.discardObservation)));
  const history=sameHand?session.requests:null;
  const seat=sameHand?session?.seat:null;
  const checkThird=hand.length===14&&
   (frame.round?.turn?.position==='self'||frame.hand.phase==='discard'||Boolean(frame.controls?.KITA));
  this._evaluate({frame,hand,history,seat,checkThird});
 }
 syncDecision({frame=null,hand=null,history=null,seat=null,ownDraw=false}={}){
  this._syncRoundKey(frame);
  return this._evaluate({frame,hand,history,seat,checkThird:ownDraw&&Array.isArray(hand)&&hand.length===14});
 }
 checkThirdDraw(frame,history,seat,verifiedHand){
  if(this.openingTrial!=='pending')return;
  if(verifiedHand&&orphans.filter(t=>verifiedHand.includes(t)).length>=10){
   this.openingTrial='closed';return;
  }
  // Each completed discard starts the next regular draw. Replacement draws
  // and retries add no discard; a called-away discard remains in the ledger.
  if(ownDiscardCount(frame,history,seat)>=3){
   this.active=false;this.openingTrial='closed';
  }
 }
 async disableAutoNorth(frame,adapter){
  if(!GAME.sanma||!this.active||!frame.auto_kita?.verified||!frame.auto_kita.enabled)return false;
  const fresh=Number.isFinite(frame.captureStartedMono)?frame.captureStartedMono>this.toggleAt:frame.id!==this.toggleFrame;
  if(this.toggleAt==null||(fresh&&performance.now()-this.toggleAt>1200)){
   this.toggleAt=performance.now();this.toggleFrame=frame.id;
   await adapter.sendClick(frame,toolbarPoint(frame,'kita3'),'toggle');
   delete adapter.autoKitaOutput;
  }
  return true;
 }
 filter(actions,hand,event,{kitaAllowed=true}={}){
  if(!this.active||event.observedCallBeforeDiscard)return actions;
  const state=(event.state??'').trim();
  const own=state.startsWith('2 ');
  if(!own)return ['PASS'];
  const kinds=actions.map(a=>a.trim().split(/\s+/)[0]);
  if(kinds.length>0&&kinds.every(k=>k==='PASS'))return ['PASS'];
  const rawDiscards=kokushiDiscards(hand);
  const discards=GAME.sanma?rawDiscards.filter(t=>t!=='Z4'):rawDiscards;
  const allowed=(action,tiles)=>{
   const parts=action.trim().split(/\s+/);
   return parts.length===1?tiles:tiles.filter(t=>parts.slice(1).includes(t));
  };
  const filtered=actions.flatMap(action=>{
   const kind=action.trim().split(/\s+/)[0];
   if(kind==='KITA'&&GAME.sanma&&kitaAllowed&&hand.filter(t=>t==='Z4').length>1)return [action];
   if(kind!=='PLAY')return [];
   const tiles=allowed(action,discards);
   return tiles.length?[[kind,...tiles].join(' ')]:[];
  });
  if(!filtered.length&&GAME.sanma&&rawDiscards.includes('Z4')&&kinds.includes('PLAY'))return ['PLAY Z4'];
  if(!filtered.length&&!kinds.includes('PLAY')&&kinds.includes('PASS'))return ['PASS'];
  return filtered;
 }
}
