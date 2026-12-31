import {GAME,remainingHands} from './game-rules.mjs';
import {roundIdentity} from './round-boundary.mjs';
import {frameScale} from './discard-target.mjs';
// Preserve identities of already observed immutable river tiles when an overlay
// hides a marker. This is temporal tracking, explicitly not fresh recognition.
export class RiverObservationCache {
 constructor(){this.sources=new Map();this.identity=null;this.callGroups=new Map();this.calledTails=new Map();this.shortenedSlots=new Map();}
 conflicts(raw){
  const r=raw.round;
  if(!r?.seat_identity?.verified||JSON.stringify([r.wind,r.hand_number?.value,r.counters?.honba,r.seat_identity.seats])!==this.identity)return [];
  const scale=frameScale(raw),nearTol=6*scale;
  return [...this.sources].flatMap(([position,source])=>(raw.rivers?.[position]?.tiles??[]).flatMap(t=>{
   const srcTiles=source.rivers[position].tiles;
   const old=srcTiles.find(v=>v.center&&t.center&&Math.hypot(v.center[0]-t.center[0],v.center[1]-t.center[1])<nearTol);
   const claim=this.calledTails.get(position);
   if(old&&claim&&claim.slot===srcTiles.length-1&&old===srcTiles.at(-1)&&claim.tile===old.tile)return [];
   const slot=t.row*6+t.column;
   const wasShortened=this.shortenedSlots.get(position)?.has(slot)===true;
   return old&&(old.tile!==t.tile||old.sideways!==t.sideways)?[{position,slot,previous:old.tile,observed:t.tile,previousSideways:old.sideways,observedSideways:t.sideways,wasShortened}]:[];
  }));
 }
 apply(raw){
  const r=raw.round;
  const valid=r&&Number.isInteger(r.wind)&&Number.isInteger(r.hand_number?.value)&&Number.isInteger(r.counters?.honba)&&r.seat_identity?.verified===true;
  const identity=valid?JSON.stringify([r.wind,r.hand_number.value,r.counters.honba,r.seat_identity.seats]):null;
  // An unreadable animation is not evidence of a new round. Keep prior
  // evidence dormant until the same identity is independently visible again.
  if(identity&&identity!==this.identity){this.sources.clear();this.callGroups.clear();this.calledTails.clear();this.shortenedSlots.clear();this.identity=identity;}
  if(!identity)return raw;
  const owners=GAME.positions;
  for(const [i,owner] of owners.entries()){
   const band=owner==='self'?raw.own_melds:raw.opponent_melds?.[owner];
   const fullComplete=Boolean(band?.complete&&!band.tracking&&!band.groups.some(g=>g.estimated||g.tracking));
   const partialGroups=!fullComplete&&!band?.tracking&&Array.isArray(band?.partial_groups)
    ?band.partial_groups.filter(g=>!g.estimated&&!g.tracking):[];
   if(!fullComplete&&!partialGroups.length)continue;
   const prior=this.callGroups.get(owner);
   const same=(a,b)=>a.kind===b.kind&&a.calledIndex===b.calledIndex&&a.tiles[a.calledIndex]===b.tiles[b.calledIndex]&&a.fromRelative===b.fromRelative&&[...a.tiles].sort().join(' ')===[...b.tiles].sort().join(' ');
   const norm=t=>t?.replace(/0$/,'5');
   const matchesPrior=(g,m)=>same(g,m)||(g.kind==='PENG'&&['BUGANG','GANG'].includes(m.kind)&&g.fromRelative===m.fromRelative&&norm(g.tiles[0])===norm(m.tiles[0]));
   if(fullComplete){
    const rest=[...band.groups];
    if(prior){
     if(!prior.every(g=>{const n=rest.findIndex(m=>matchesPrior(g,m));if(n<0)return false;rest.splice(n,1);return true;}))continue;
     for(const g of rest){
      const offset=GAME.relativeOffset[g.fromRelative];
      if(offset===undefined||!Number.isInteger(g.calledIndex)||!['CHI','PENG','GANG'].includes(g.kind))continue;
      const source=owners[(i+offset)%owners.length],tiles=this.sources.get(source)?.rivers[source].tiles;
      if(tiles?.length&&tiles.at(-1).tile===g.tiles[g.calledIndex])this.calledTails.set(source,{slot:tiles.length-1,tile:tiles.at(-1).tile});
     }
    }else if(this.sources.size>0){
     // When a seat's meld band was incomplete since hand start (no prior baseline)
     // and first becomes available (e.g. via MeldObservationCache partial_groups),
     // still allow a matching tail claim if the source river has already shortened by 1.
     for(const g of rest){
      const offset=GAME.relativeOffset[g.fromRelative];
      if(offset===undefined||!Number.isInteger(g.calledIndex)||!['CHI','PENG','GANG'].includes(g.kind))continue;
      const source=owners[(i+offset)%owners.length],tiles=this.sources.get(source)?.rivers[source].tiles;
      const curRiver=raw.rivers?.[source];
      if(tiles?.length&&tiles.at(-1).tile===g.tiles[g.calledIndex]&&curRiver?.complete&&curRiver.tiles.length===tiles.length-1){
       this.calledTails.set(source,{slot:tiles.length-1,tile:tiles.at(-1).tile});
      }
     }
    }
    this.callGroups.set(owner,structuredClone(band.groups));
   }else{
    // Even when another meld in the same band is occluded, a spatially isolated
    // complete partial group still proves its called discard left the source river.
    const known=prior??[];
    for(const g of partialGroups){
     if(known.some(k=>matchesPrior(k,g)))continue;
     const offset=GAME.relativeOffset[g.fromRelative];
     if(offset===undefined||!Number.isInteger(g.calledIndex)||!['CHI','PENG','GANG'].includes(g.kind))continue;
     const source=owners[(i+offset)%owners.length],tiles=this.sources.get(source)?.rivers[source].tiles;
     if(tiles?.length&&tiles.at(-1).tile===g.tiles[g.calledIndex])this.calledTails.set(source,{slot:tiles.length-1,tile:tiles.at(-1).tile});
    }
   }
  }
  const scale=frameScale(raw),nearTol=6*scale;
  let result=raw;
  for(const position of GAME.positions){
   let region=result.rivers?.[position];
   const source=this.sources.get(position),old=source?.rivers?.[position];
   const unchangedMelds=source?.meldSignature&&source.meldSignature===meldSignature(raw);
   const claim=this.calledTails.get(position);
   const canRemove=claim&&old&&claim.slot===old.tiles.length-1&&claim.tile===old.tiles.at(-1)?.tile;
   if(old&&region?.complete&&region.tiles.length<old.tiles.length&&!(canRemove&&region.tiles.length===claim.slot&&region.tiles.every((t,i)=>t.tile===old.tiles[i].tile&&!!t.sideways===!!old.tiles[i].sideways))){
    let slots=this.shortenedSlots.get(position);
    if(!slots){slots=new Set();this.shortenedSlots.set(position,slots);}
    for(let s=region.tiles.length;s<old.tiles.length;s++)slots.add(s);
    if(result===raw)result=structuredClone(raw);
    region=result.rivers[position];region.complete=false;
    region.tiles=old.tiles.map(t=>({...structuredClone(t),tracking:{source:source.id,reason:'no matching call on last discard'}}));continue;
   }
   const riichiCorrectedSlots=new Set();
   const shortened=this.shortenedSlots.get(position);
   const otherMeldIncomplete=GAME.positions.some(p=>{
    if(p===position)return false;
    const band=p==='self'?raw.own_melds:raw.opponent_melds?.[p];
    return !band?.complete||band.historyRetained||band.groups?.some(g=>g.tracking||g.estimated);
   });
   if(old&&region&&!canRemove&&(unchangedMelds||(!source.meldSignature&&!otherMeldIncomplete))){
    // Confirmed old identities are immutable at the same occupied location,
    // EXCEPT:
    // 1) a clear sideways false -> true riichi upgrade on the same tile when
    //    this seat had not previously declared riichi;
    // 2) a tail slot that was previously observed completely shortened/vacated
    //    and now holds a freshly verified different tile (old tail was called away
    //    while another player's meld band was briefly unreadable).
    const oldHasRiichi=old.tiles.some(v=>v?.sideways===true);
    const oldTail=old.tiles.at(-1);
    const matches=region.tiles.map((t,i)=>({t,i,known:old.tiles.find(v=>v.center&&t.center&&Math.hypot(v.center[0]-t.center[0],v.center[1]-t.center[1])<nearTol)}))
      .filter(({t,known})=>known&&(known.tile!==t.tile||known.sideways!==t.sideways));
    const conflicts=[];
    for(const item of matches){
     const {t,i,known}=item;
     if(!oldHasRiichi&&known.tile===t.tile&&known.sideways===false&&t.sideways===true&&t.color?.verified&&!t.tracking){
      riichiCorrectedSlots.add(i);
      continue;
     }
     const slot=Number.isInteger(t.row)&&Number.isInteger(t.column)?t.row*6+t.column:i;
     if(known===oldTail&&shortened?.has(slot)&&known.tile!==t.tile&&t.color?.verified&&!t.tracking){
      continue;
     }
     conflicts.push(item);
    }
    if(conflicts.length){
     if(result===raw)result=structuredClone(raw);
     region=result.rivers[position];
     for(const {i,known} of conflicts)region.tiles[i]={...region.tiles[i],tile:known.tile,sideways:known.sideways,tracking:{source:source.id,reason:'confirmed immutable discard retained over conflicting frame'}};
    }
   }
   const nearby=(a,b)=>a.center&&b.center&&Math.hypot(a.center[0]-b.center[0],a.center[1]-b.center[1])<nearTol;
   const oldTail=old?.tiles?.at(-1);
   const tailFresh=Boolean(oldTail&&region?.tiles?.some(t=>!t.tracking&&nearby(t,oldTail)&&t.tile===oldTail.tile&&!!t.sideways===!!oldTail.sideways));
   const canRetainPrefix=Boolean(old?.tiles.length&&region&&!region.complete&&!canRemove&&(unchangedMelds||tailFresh));
   if(canRetainPrefix){
    const extra=region.tiles.filter(t=>!old.tiles.some(v=>nearby(t,v)));
    // Preserve known identities independently of completeness. Unchanged
    // melds or a directly visible old tail proves the tail was not claimed.
    const candidate={...region,tiles:[...old.tiles,...extra.map((t,i)=>({...t,column:[...old.tiles,...extra.slice(0,i)].filter(v=>v.row===t.row).length}))]};
    const ordered=extra.every((t,i)=>{
     const previous=candidate.tiles[old.tiles.length+i-1];
     if(t.row>previous.row)return t.row===previous.row+1;
     if(t.row!==previous.row)return false;
     const physical=r.physical_positions?.[position]??position;
     const axis=['self','opposite'].includes(physical)?0:1,sign=['opposite','right'].includes(physical)?-1:1;
     return sign*(t.center[axis]-previous.center[axis])>0;
    });
    if(ordered&&(!extra.length||verifiedMarkerExtension(old,candidate,scale))){
     if(result===raw)result=structuredClone(raw);
     region=result.rivers[position];
     region.tiles=candidate.tiles.map(t=>{
      const fresh=region.tiles.find(v=>nearby(t,v)&&v.tile===t.tile);
      return fresh?{...fresh,row:t.row,column:t.column}:{...structuredClone(t),tracking:{source:source.id,reason:unchangedMelds?'confirmed river retained; all melds unchanged':'confirmed immutable river prefix retained; tail visible'}};
     });
     region.complete=verifiedMarkerExtension(old,region,scale);
     region.completeness_source=region.complete?'confirmed-prefix-and-accounted-visible-tail':'known-prefix-only-tail-unverified';
    }
   }
   if(old&&region&&!region.complete&&verifiedMarkerExtension(old,region,scale)){
    if(result===raw)result=structuredClone(raw);
    region=result.rivers[position];region.complete=true;
    region.completeness_source='unchanged-prefix-and-contiguous-decoded-markers';
   }
   const freshFull=Boolean(region?.complete&&!region.temporally_tracked&&!region.tiles.some(t=>t.tracking));
   const freshTailAdvance=Boolean(old&&region?.complete&&region.tiles.length>old.tiles.length&&region.tiles.slice(old.tiles.length).every(t=>!t.tracking&&t.color?.verified));
   if(freshFull||freshTailAdvance){
    // Keep direct visual evidence independently of the decision anchor. Never
    // promote a reconstructed tail into a new recognition source; an occluded
    // immutable prefix may still advance when every appended tail tile is fresh.
    if(claim&&(region.tiles.length!==claim.slot+1||region.tiles.at(-1)?.tile!==claim.tile))this.calledTails.delete(position);
    const savedRegion=structuredClone(region);
    if(freshTailAdvance){
     delete savedRegion.temporally_tracked;
     savedRegion.tiles=savedRegion.tiles.map(t=>{const copy={...t};delete copy.tracking;return copy;});
    }
    // Do not overwrite unconfirmed sideways false->true upgrades in this.sources
    // until live-cycle completes 2-frame reviseOlderDiscard confirmation and calls patch().
    for(const idx of riichiCorrectedSlots){
     if(savedRegion.tiles[idx])savedRegion.tiles[idx].sideways=false;
    }
    this.sources.set(position,{id:raw.id,round:structuredClone(r),meldSignature:meldSignature(raw),rivers:{[position]:savedRegion}});
   }else if(this.sources.has(position))result=trackOccludedRivers(this.sources.get(position),result);
  }
  return result;
 }
}

function meldSignature(frame){
 const groups=[frame.own_melds,...GAME.opponents.map(p=>frame.opponent_melds?.[p])];
 return groups.every(g=>g?.complete&&!g.historyRetained&&g.recognitionComplete!==false&&!g.groups?.some(m=>m.tracking||m.estimated))?JSON.stringify(groups.map(g=>g.groups.map(m=>({kind:m.kind,tiles:m.tiles,calledIndex:m.calledIndex,fromRelative:m.fromRelative})))):null;
}

export function verifiedMarkerExtension(old,next,scale=1){
 if(!old.complete||!old.tiles.length||next.tiles.length<old.tiles.length)return false;
 const nearTol=6*scale,pad=2*scale;
 // Failed reads at known occupied locations do not revoke past evidence.
 // A rejection at a new location still leaves the new event unresolved.
 if(next.rejected?.some(t=>!t.center||!old.tiles.some(v=>v.center&&Math.hypot(v.center[0]-t.center[0],v.center[1]-t.center[1])<nearTol)))return false;
 // An undecoded occupied outline may be a NEW tail tile. Old history cannot
 // fill it. A non-growing prefix also needs direct outline coverage.
 const boxes=next.face_boxes;
 const inside=(t,b)=>t.center&&t.center[0]>=b[0]-pad&&t.center[0]<=b[0]+b[2]+pad&&t.center[1]>=b[1]-pad&&t.center[1]<=b[1]+b[3]+pad;
 if(Number.isInteger(next.face_count)&&next.face_count>next.tiles.length)return false;
 if(boxes?.some(b=>!next.tiles.some(t=>inside(t,b))))return false;
 const distance=(a,b)=>Math.hypot(a.center[0]-b.center[0],a.center[1]-b.center[1]);
 if(old.tiles.some((t,i)=>t.tile!==next.tiles[i]?.tile||t.sideways!==next.tiles[i]?.sideways||distance(t,next.tiles[i])>nearTol))return false;
 // All new identities must be directly decoded, in consecutive row/column
 // slots, with normal spacing. A missing new marker cannot pass this check.
 const tiles=next.tiles;
 // The prefix was already verified. Requiring it to be freshly decoded
 // defeats temporal tracking and blocks a decision behind an old overlay.
 // Only new events require fresh color/identity evidence.
 if(tiles.slice(old.tiles.length).some(t=>t.tracking||!t.color?.verified))return false;
 if(tiles.some(t=>!Number.isInteger(t.row)||!Number.isInteger(t.column)))return false;
 for(let i=0;i<tiles.length;i++)if(tiles[i].row*6+tiles[i].column!==i)return false;
 if(tiles.length===old.tiles.length)return true;
 const gaps=old.tiles.slice(1).flatMap((t,i)=>t.row===old.tiles[i].row?[distance(t,old.tiles[i])]:[]).sort((a,b)=>a-b);
 let pitch=gaps.length?gaps[Math.floor(gaps.length/2)]:null;
 if(!pitch&&old.tiles.length===1&&boxes?.length){
  const spans=boxes.map(([, ,w,h])=>Math.min(w,h)).filter(v=>Number.isFinite(v)&&v>0).sort((a,b)=>a-b);
  if(spans.length)pitch=spans[Math.floor(spans.length/2)];
 }
 if(!pitch)return false;
 for(let i=old.tiles.length;i<tiles.length;i++){
  const a=tiles[i-1],b=tiles[i];
  if(a.row===b.row&&(distance(a,b)<pitch*.55||distance(a,b)>pitch*1.65))return false;
  if(a.row!==b.row){
   const priorRowStart=tiles[(b.row-1)*6];
   if(!priorRowStart||distance(priorRowStart,b)<pitch*.45||distance(priorRowStart,b)>pitch*2.5)return false;
  }
 }
 return true;
}

// Confirmed melds are monotone within a hand, including our own melds.
// Pixel completeness is not a precondition for retaining confirmed history.
export class MeldObservationCache {
 constructor(){this.round=null;this.sources=new Map();}
 apply(raw){
  const identity=roundIdentity(raw);if(!identity)return raw;
  const key=JSON.stringify(identity);
  if(key!==this.round){this.round=key;this.sources.clear();}
  let out=raw;
  const norm=t=>t.replace(/0$/,'5');
  const same=(a,b)=>a.kind===b.kind&&a.fromRelative===b.fromRelative&&a.calledIndex===b.calledIndex&&a.tiles[a.calledIndex]===b.tiles[b.calledIndex]&&
   [...a.tiles].sort().join(' ')===[...b.tiles].sort().join(' ');
  const kong=(a,b)=>a.kind==='PENG'&&['BUGANG','GANG'].includes(b.kind)&&
   a.fromRelative===b.fromRelative&&a.calledIndex===b.calledIndex&&b.tiles.length===4&&
   a.tiles.every(t=>norm(t)===norm(b.tiles[0]))&&b.tiles.every(t=>norm(t)===norm(a.tiles[0]));
  const meldOverlapTol=12*frameScale(raw);
  const overlap=(a,b)=>a.centers?.some(c=>b.centers?.some(d=>Math.hypot(c[0]-d[0],c[1]-d[1])<meldOverlapTol));
  for(const p of GAME.positions){
   const group=p==='self'?raw.own_melds:raw.opponent_melds?.[p];
   const old=this.sources.get(p);
   // Never promote an inferred concealed kong or retained pixels to a new
   // confirmed meld. Fresh exact groups (including spatially isolated complete
   // partial groups when another meld in the band is occluded) can extend known history.
   const fresh=group?.complete&&!group.tracking
    ?(group.groups??[]).filter(g=>!g.estimated&&!g.tracking)
    :(!group?.tracking&&Array.isArray(group?.partial_groups)
      ?group.partial_groups.filter(g=>!g.estimated&&!g.tracking):[]);
   if(!old){
    if(group?.complete&&!group.tracking&&fresh.length===(group.groups??[]).length){
     this.sources.set(p,{id:raw.id,groups:structuredClone(fresh)});
     continue;
    }
    if(!fresh.length)continue;
    this.sources.set(p,{id:raw.id,groups:structuredClone(fresh)});
    if(out===raw)out=structuredClone(raw);
    const merged={...group,complete:true,groups:structuredClone(fresh),reason:null,
     historyRetained:true,recognitionComplete:false};
    delete merged.tracking;
    if(p==='self')out.own_melds=merged;
    else {out.opponent_melds??={};out.opponent_melds[p]=merged;}
    continue;
   }
   const rest=[...fresh],groups=[];
   for(const known of old.groups){
    let i=rest.findIndex(g=>same(known,g)||kong(known,g));
    if(i>=0)groups.push(rest.splice(i,1)[0]);
    else groups.push(known);
   }
   for(const g of rest)if(!groups.some(o=>overlap(o,g))&&groups.length<4)groups.push(g);
   const retained=old.groups.some(g=>!fresh.some(n=>same(g,n)||kong(g,n)));
   const complete=group?.complete&&groups.length===(group.groups??[]).length&&groups.every((g,i)=>same(g,group.groups[i]));
   this.sources.set(p,{id:raw.id,groups:structuredClone(groups)});
   if(complete)continue;
   // With no prior melds an unread band might contain a NEW call: do not
   // declare it empty. With known melds, preserve them while new faces retry.
   if(!groups.length)continue;
   if(out===raw)out=structuredClone(raw);
   const merged={...group,complete:true,groups:structuredClone(groups),reason:null,
    historyRetained:retained,recognitionComplete:!retained&&group?.complete===true};
   delete merged.tracking;
   if(p==='self')out.own_melds=merged;
   else {out.opponent_melds??={};out.opponent_melds[p]=merged;}
  }
  return out;
 }
}

export function trackOccludedRivers(previous,current){
 const a=previous.round,b=current.round;
 if(!a||!b||a.wind!==b.wind||a.hand_number?.value!==b.hand_number?.value||a.counters?.honba!==b.counters?.honba||JSON.stringify(a.seat_identity?.seats)!==JSON.stringify(b.seat_identity?.seats))return current;
 const scale=frameScale(current?.clientHeight||current?.clientWidth||current?.state||current?.window||current?.height?current:previous);
 const nearTol=6*scale,boxTol=3*scale,orderTol=4*scale;
 const out=structuredClone(current);let changed=false;
 for(const position of GAME.positions){
  const old=previous.rivers?.[position],next=out.rivers?.[position];
  const near=(a,b)=>a.center&&b.center&&Math.hypot(a.center[0]-b.center[0],a.center[1]-b.center[1])<nearTol;
  const oldTail=old?.tiles?.at(-1);
  const tailFresh=Boolean(oldTail&&next?.tiles?.some(t=>!t.tracking&&near(t,oldTail)&&t.tile===oldTail.tile&&!!t.sideways===!!oldTail.sideways));
  const unchangedMelds=Boolean(meldSignature(previous)&&meldSignature(previous)===meldSignature(current));
  if(old?.complete&&old.tiles.length&&next&&!next.complete&&(unchangedMelds||tailFresh)){
   const candidate={...next,tiles:[...old.tiles.map(t=>{
    const fresh=next.tiles.find(n=>near(n,t)&&n.tile===t.tile&&n.sideways===t.sideways);
    return fresh??{...t,tracking:{source:previous.id,reason:'confirmed history; current old face occluded'}};
   }),...next.tiles.filter(t=>!old.tiles.some(v=>near(t,v)))]};
   if(verifiedMarkerExtension(old,candidate,scale)){
    next.tiles=candidate.tiles;next.complete=true;
    next.completeness_source='confirmed-history-and-current-new-events';
    changed=true;continue;
   }
  }
  if(!old?.complete||!next||next.complete||next.rejected?.length||!next.face_boxes||next.face_count!==next.face_boxes.length)continue;
  const inside=(t,box)=>t.center[0]>=box[0]&&t.center[0]<=box[0]+box[2]&&t.center[1]>=box[1]&&t.center[1]<=box[1]+box[3];
  const missing=[];let valid=true,retained=0;
  for(const box of next.face_boxes){
   const found=next.tiles.filter(t=>inside(t,box));
   if(found.length>1){valid=false;break;}
   const known=old.tiles.filter(t=>inside(t,box));
   if(found.length){
    if(known.length===1&&known[0].tile!==found[0].tile){valid=false;break;}
    if(found[0].tracking){
     const priorBox=known.length===1&&old.face_boxes?.find(v=>inside(known[0],v));
     if(!priorBox||known[0].tracking||found[0].tracking.source!==previous.id||Math.abs(box[0]-priorBox[0])>boxTol||Math.abs(box[1]-priorBox[1])>boxTol||Math.abs(box[2]-priorBox[2])>boxTol){valid=false;break;}
     retained++;
    }
    continue;
   }
   if(known.length!==1||known[0].tracking){valid=false;break;}
   const priorBox=old.face_boxes?.find(v=>inside(known[0],v));
   if(!priorBox||Math.abs(box[0]-priorBox[0])>boxTol||Math.abs(box[1]-priorBox[1])>boxTol||Math.abs(box[2]-priorBox[2])>boxTol){valid=false;break;}
   missing.push({...known[0],tracking:{source:previous.id,reason:'previously decoded tile at unchanged occupied river location'}});
  }
  if(!valid||!(missing.length+retained)||missing.length+next.tiles.length!==next.face_count)continue;
  const candidates=[...next.tiles,...missing];
  // Restore established order, then append newly visible tiles in their
  // recognizer order. No newly obscured discard may be invented.
  const ordered=[];
  for(const t of old.tiles){const match=candidates.find(v=>Math.hypot(v.center[0]-t.center[0],v.center[1]-t.center[1])<orderTol&&v.tile===t.tile);if(!match){valid=false;break;}ordered.push(match);}
  if(!valid)continue;
  next.tiles=[...ordered,...candidates.filter(t=>!ordered.includes(t))];
  next.complete=true;next.temporally_tracked=missing.length+retained;changed=true;
 }
 return changed?out:current;
}
