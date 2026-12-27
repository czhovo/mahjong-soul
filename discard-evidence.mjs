import {GAME,remainingHands} from './game-rules.mjs';
const positions=GAME.positions;
const roundKey=f=>JSON.stringify([f.round?.wind,f.round?.hand_number?.value,f.round?.counters?.honba,f.round?.seat_identity?.seats]);
const isConfirmedEvidence=ev=>Boolean(ev&&!ev.inferred&&['tedashi','tsumogiri'].includes(ev.mode));
const MAX_RETIRED_PER_SEAT=16;

export class DiscardEvidence {
 constructor(){this.round=null;this.players={};this.used=new Set();this.motions=new Map();this.frameSeq=0;}
 update(frame,motions=[]){
  if(!frame.round?.seat_identity?.verified)return;
  const hasRoundIdentity=Number.isInteger(frame.round?.wind)&&Number.isInteger(frame.round?.hand_number?.value);
  if(hasRoundIdentity){
   const key=roundKey(frame);
   if(key!==this.round){this.round=key;this.players={};this.used.clear();this.motions.clear();this.frameSeq=0;}
  }else if(!this.round){
   return;
  }
  this.frameSeq++;
  for(const raw of motions){
   if(!['tedashi','tsumogiri'].includes(raw.mode))continue;
   const map=frame.round.physical_positions;
   const position=GAME.sanma&&map?GAME.opponents.find(p=>map[p]===raw.position):raw.position;
   if(!positions.includes(position))continue;
   const e=position===raw.position?raw:{...raw,position,physicalPosition:raw.position};
   this.motions.set(`${position}:${e.drawAt}:${e.id}`,e);
  }
  // Retain animation evidence while a tile identity is temporarily unread.
  while(this.motions.size>256)this.motions.delete(this.motions.keys().next().value);
  const retiredSummary=[];
  const appendRetiredSummary=(pos,list)=>{
   for(const r of list){
    if(r?.entry?.evidence&&isConfirmedEvidence(r.entry.evidence)){
     retiredSummary.push({position:pos,index:r.index,tile:r.tile,evidence:r.entry.evidence});
    }
   }
  };
  for(const pos of positions.slice(1)){
   const river=frame.rivers?.[pos];if(!river)continue;
   const old=this.players[pos];
   const retiredEntries=Array.isArray(old?.retiredEntries)?old.retiredEntries.slice():(old?.retired?[old.retired]:[]);
   // Once past the immediate next frame, seal retired entries as read-only archives
   // so a later discard of the same tile in the same slot can never inherit old evidence.
   for(const r of retiredEntries){
    if(r&&!r.sealed&&Number.isInteger(r.retiredSeq)&&this.frameSeq>r.retiredSeq+1)r.sealed=true;
   }
   const physical=river.tiles.every(t=>Number.isInteger(t.row)&&Number.isInteger(t.column));
   if(!river.complete&&!physical){
    appendRetiredSummary(pos,retiredEntries);
    continue;
   }
   const observed=new Map(river.tiles.map((t,i)=>[physical?t.row*6+t.column:i,t]));
   // Preserve physical holes: compacting readable tiles shifts every later
   // motion to the wrong discard. Incomplete frames cannot remove old slots.
   const length=Math.max(0,...[...observed.keys()].map(i=>i+1),...(!river.complete?[old?.tiles.length??0]:[]));
   const tiles=Array.from({length},(_,i)=>observed.get(i)?.tile??(!river.complete?old?.tiles[i]:null)??null);
   // A single incomplete-looking decode must not erase a committed suffix.
   // A real called-away discard can be accepted on the next matching frame.
   if(old&&tiles.length<old.tiles.length){
    const shrink=JSON.stringify(tiles);
    if(old.shrink!==shrink){
     old.shrink=shrink;
     appendRetiredSummary(pos,retiredEntries);
     continue;
    }
    if(tiles.length===old.tiles.length-1&&old.tiles.at(-1)!=null){
     retiredEntries.push({
      index:old.tiles.length-1,
      tile:old.tiles.at(-1),
      entry:old.entries.at(-1),
      retiredAt:frame.capturedAt,
      retiredSeq:this.frameSeq,
      sealed:false,
     });
     while(retiredEntries.length>MAX_RETIRED_PER_SEAT)retiredEntries.shift();
    }
   }else if(old)delete old.shrink;
   let entries=[];
   if(old){
    let prefix=0;while(prefix<old.tiles.length&&prefix<tiles.length&&old.tiles[prefix]===tiles[prefix])prefix++;
    entries=old.entries.slice(0,prefix);
    // Only a preserved prefix or one called-away final tile is unambiguous.
    if(tiles.length>old.tiles.length){
     // Correcting an older decoded face while appending a discard does not
     // create two new discards competing for the same motion evidence.
     for(let i=prefix;i<old.tiles.length;i++)entries[i]=old.tiles[i]===tiles[i]?old.entries[i]:old.tiles[i]===null?{...old.entries[i],tile:tiles[i]}:{tile:tiles[i]};
     for(let i=old.tiles.length;i<tiles.length;i++){
      // Never reuse a sealed called-away archive for a new discard; only an
      // unsealed immediate-next-frame glitch recovery may restore its own entry.
      const ri=retiredEntries.findIndex(r=>r&&!r.sealed&&r.retiredSeq===this.frameSeq-1&&r.index===i&&tiles[i]===r.tile);
      if(ri>=0){
       entries[i]=retiredEntries.splice(ri,1)[0].entry;
       continue;
      }
      entries[i]=tiles[i]===null&&river.complete?{tile:null}:{tile:tiles[i],from:old.at,to:frame.capturedAt};
     }
    }else if(prefix===old.tiles.length-1&&old.tiles[prefix]!==null){
     for(let i=prefix;i<tiles.length;i++)entries[i]={tile:tiles[i],from:old.at,to:frame.capturedAt};
    }
   }
   for(let i=0;i<tiles.length;i++)entries[i]??=old&&old.tiles[i]===null?{...old.entries[i],tile:tiles[i]}:old&&old.tiles[i]===tiles[i]?old.entries[i]:{tile:tiles[i]};
   const candidates=[...this.motions.values()].filter(e=>e.position===pos&&!this.used.has(`${pos}:${e.drawAt}:${e.id}`));
   // River appearance precedes hand consolidation. Associate the completed
   // animation, not just events ending within 300 ms of river appearance.
   const compatible=(e,t)=>t&&Number.isFinite(t.from)&&!t.evidence&&e.at>=t.from-1500&&e.at<=t.to+1500&&e.drawAt<=t.to+1500;
   const matchTargets=[...entries,...retiredEntries.map(r=>r.entry).filter(Boolean)];
   for(const e of candidates){
    const hits=matchTargets.filter(t=>compatible(e,t));
    if(hits.length!==1||candidates.filter(other=>compatible(other,hits[0])).length!==1)continue;
    hits[0].evidence={...e};this.used.add(`${pos}:${e.drawAt}:${e.id}`);
   }
   // When several discards arrive together, pair complete motion sequences
   // in order. Never guess when the number of motions and discards differs.
   const pending=entries.filter(t=>Number.isFinite(t.from)&&!t.evidence);
   const remaining=candidates.filter(e=>!this.used.has(`${pos}:${e.drawAt}:${e.id}`)&&pending.some(t=>compatible(e,t))).sort((a,b)=>a.drawAt-b.drawAt);
   if(pending.length>1&&remaining.length===pending.length&&remaining.every((e,i)=>compatible(e,pending[i]))){
    remaining.forEach((e,i)=>{pending[i].evidence={...e};this.used.add(`${pos}:${e.drawAt}:${e.id}`);});
   }
   for(let i=0;i<tiles.length;i++){
    // Keep confirmed motion evidence separate from the visual fallback so
    // downstream request annotation never mistakes an unconfirmed fallback for
    // a confirmed DiscardOrigin.
    const evidence=entries[i].evidence??{mode:'tsumogiri',source:'no-original-hand-gap-observed',inferred:true};
    const face=observed.get(i);if(!face)continue;
    face.discardMode=evidence.mode;
    face.discardEvidence=evidence;
   }
   appendRetiredSummary(pos,retiredEntries);
   this.players[pos]={tiles,entries,at:frame.capturedAt,retired:retiredEntries.at(-1)??null,retiredEntries};
  }
  frame.retiredDiscardEvidence=retiredSummary;
 }
}

// Align the visible river with surviving public discard events, removing only
// discards explicitly consumed by a call. Repeated tile names remain separate.
// Never clear an already-confirmed boolean playDrawnTile, backfill called-away
// discards from retiredEntries (consuming each archive entry at most once),
// and omit playDrawnTile when there is no confirmed visual evidence.
export function annotateDiscardRequests(requests,frame,{discardEvidence=null}={}){
 if(!frame?.round?.seat_identity?.verified)return requests;
 const alive=[[],[],[],[]];const calledAway=[];const afterCall=[false,false,false,false];let last=null;
 for(let i=0;i<requests.length;i++){
  const w=requests[i].state?.split(/\s+/)??[];
  if(w[0]==='0'){for(const a of alive)a.length=0;calledAway.length=0;afterCall.fill(false);last=null;continue;}
  if(w[0]!=='3')continue;const seat=Number(w[1]);if(!alive[seat])continue;
  if(['CHI','PENG','GANG'].includes(w[2])&&last){
   const a=alive[last.seat];
   if(a.at(-1)?.index===last.index){
    const popped=a.pop();
    calledAway.push({...popped,riverIndex:a.length});
   }
   last=null;
  }
  if(['CHI','PENG'].includes(w[2])&&!w[6]){afterCall[seat]=true;continue;}
  if(['GANG','ANGANG','BUGANG','KITA','DRAW'].includes(w[2])){afterCall[seat]=false;continue;}
  const tile=['PLAY','LIZHI'].includes(w[2])?w[3]:['CHI','PENG'].includes(w[2])?w[6]:null;
  if(tile){
   const isCall=['CHI','PENG'].includes(w[2])||afterCall[seat];
   afterCall[seat]=false;
   last={seat,index:i,tile,call:isCall};
   alive[seat].push(last);
  }
 }
 const out=requests.map(r=>{
  const copy={...r};
  // Backward-compatibility invariant: omit playDrawnTile instead of sending null.
  if(copy.playDrawnTile===null)delete copy.playDrawnTile;
  return copy;
 });
 const retiredPool=[];
 if(Array.isArray(frame.retiredDiscardEvidence)&&frame.retiredDiscardEvidence.length){
  for(const item of frame.retiredDiscardEvidence){
   if(item&&isConfirmedEvidence(item.evidence))retiredPool.push(item);
  }
 }else if(discardEvidence?.players){
  for(const pos of positions.slice(1)){
   const list=discardEvidence.players[pos]?.retiredEntries??[];
   for(const r of list){
    if(r?.entry?.evidence&&isConfirmedEvidence(r.entry.evidence)){
     retiredPool.push({position:pos,index:r.index,tile:r.tile,evidence:r.entry.evidence});
    }
   }
  }
 }
 // 1) Backfill called-away discards from retiredEntries using consumptive matching
 //    so two called-away discards of the same tile in the same slot never bind the same archive entry.
 for(const item of calledAway){
  const target=out[item.index];
  const pos=positions.find(p=>frame.round.seat_identity.seats[p]===item.seat);
  const hitIdx=pos?retiredPool.findIndex(r=>r.position===pos&&r.index===item.riverIndex&&r.tile===item.tile):-1;
  const hit=hitIdx>=0?retiredPool.splice(hitIdx,1)[0]:null;
  if(typeof target.playDrawnTile==='boolean')continue;
  if(item.call){
   if(target.state?.includes(' PLAY '))target.playDrawnTile=false;
   continue;
  }
  if(hit){
   target.playDrawnTile=hit.evidence.mode==='tsumogiri';
   target.discardOriginEvidence=hit.evidence;
  }
 }
 // 2) Annotate surviving river discards. Allow prefix match when the frame's
 //    river already contains 1 extra uncommitted trigger discard (e.g. before a call window).
 for(const pos of positions){
  const r=frame.rivers?.[pos],seat=frame.round.seat_identity.seats[pos],a=alive[seat];
  if(!r?.complete||!a||!a.length||a.length>r.tiles.length||a.some((x,i)=>x.tile!==r.tiles[i]?.tile))continue;
  for(let i=0;i<a.length;i++){
   const t=r.tiles[i];
   const target=out[a[i].index];
   if(a[i].call){
    if(target.state?.includes(' PLAY '))target.playDrawnTile=false;
    continue;
   }
   if(isConfirmedEvidence(t.discardEvidence)&&t.discardMode===t.discardEvidence.mode){
    if(typeof target.playDrawnTile!=='boolean'){
     target.playDrawnTile=t.discardMode==='tsumogiri';
    }
    target.discardOriginEvidence=t.discardEvidence;
   }
  }
 }
 return out;
}
