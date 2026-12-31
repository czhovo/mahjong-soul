import {release as osRelease} from 'node:os';
import {searchSummary} from './decision-telemetry.mjs';
import {GAME,remainingHands,waitPositions} from './game-rules.mjs';
import {reportSavedScreenshot} from './screenshot-log.mjs';
import {reportMatchResult} from './match-result-log.mjs';
import {waitDetails} from './wait-details.mjs';
import {metricsText} from './decision-metrics.mjs';
import {roundIdentity} from './round-boundary.mjs';
import {buildLiveThoughtPayload,buildActionOffers} from './ui/live-analysis.mjs';

export const UI_EVENT_PREFIX='__TINGFENG_UI_EVENT__:';
export function emitUiEvent(type,payload){
 if(process.env.MAJSOUL_UI_TELEMETRY!=='1')return;
 try{
  process.stderr.write(UI_EVENT_PREFIX+JSON.stringify({type,at:new Date().toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}),...payload})+'\n');
 }catch{}
}
const digits=['零','一','二','三','四','五','六','七','八','九'];
const honors=['','东','南','西','北','白','发','中'];
const positions=GAME.sanma?{self:'自己',right:'下家',left:'上家'}:{self:'自己',right:'下家',opposite:'对家',left:'上家'};
const actions={PLAY:'打出',PASS:'过',CHI:'吃',PENG:'碰',GANG:'明杠',ANGANG:'暗杠',BUGANG:'加杠',LIZHI:'立直',HU:'和牌',DRAW:'摸牌',KITA:'拔北'};
export function tileName(value){
 const tile=typeof value==='object'?value?.tile:value;
 if(!tile)return '未识别';
 if(/^Z[1-7]$/.test(tile))return honors[Number(tile[1])];
 if(/^[WBT][0-9]$/.test(tile))return (tile[1]==='0'?'赤五':digits[Number(tile[1])])+({W:'万',B:'筒',T:'条'}[tile[0]]);
 return '未识别';
}
const tiles=a=>Array.isArray(a)?a.map(tileName).join(' '):'未识别';
const callWaitGoldLabels=Object.freeze({
 cold_start:'开局',
 probe_cooldown:'假停顿冷却',
 short_pause:'短停',
 long_pause:'长停',
});
const formatPositionList=list=>{
 const names=(list??[]).map(p=>positions[p]).filter(Boolean);
 return names.length<=2?names.join('或'):`${names.slice(0,-1).join('、')}或${names.at(-1)}`;
};
export function callWaitNotice(event){
 if(event.kind==='fake_pause_probe'){
  const secNum=Number.isFinite(event.signal?.wait_ms)?`${(event.signal.wait_ms/1000).toFixed(1)}s`:'?s';
  const cdSec=Number.isFinite(event.signal?.cooldown_ms)?Math.round(event.signal.cooldown_ms/1000):50;
  return `假停顿：${secNum}，${cdSec}s内停顿可信`;
 }
 const who=formatPositionList(waitPositions(event));
 if(event.kind==='pair_narrowed'){
  if(event.signal?.reason==='fast_pass'){
   const excl=formatPositionList(event.excluded_positions);
   return `推断收窄：${who}≥2${tileName(event.tile)}（秒过排除${excl}）`;
  }
  const conf=Number.isFinite(event.confidence)?`（${Math.round(event.confidence*100)}%）`:'';
  return `推断锁定：${who}≥2${tileName(event.tile)}${conf}`;
 }
 if(event.kind==='evidence_revoked'){
  if(event.revoked_kind==='chi_shape')return `推断撤销：${who}吃${tileName(event.tile)}（秒过）`;
  return `推断撤销：≥2${tileName(event.tile)}（秒过）`;
 }
 const parts=[];
 if(Number.isFinite(event.signal?.wait_ms))parts.push(`${(event.signal.wait_ms/1000).toFixed(1)}s`);
 if(Number.isFinite(event.confidence))parts.push(`${Math.round(event.confidence*100)}%`);
 const goldTag=callWaitGoldLabels[event.signal?.gold_reason];
 if(goldTag)parts.push(goldTag);
 const detail=parts.length?`（${parts.join(' ')}）`:'';
 if(event.kind==='chi_shape')return `停顿推断：${who}吃${tileName(event.tile)}形${detail}`;
 if(event.kind==='pair_hold')return `停顿推断：${who}≥2${tileName(event.tile)}${detail}`;
 return `停顿推断：${who}≥2${tileName(event.tile)}`;
}
export const firstOpenReasonLabels=Object.freeze({
 value_honor_pon:'碰役牌',
 red_offer_pon:'碰赤五',
 red_offer_chi:'吃赤五',
 dora_pon:'碰宝牌',
 dora_chi:'吃宝牌',
 tenpai:'进听',
 yakuhai:'役牌刻',
 tanyao:'断幺九',
 one_suit:'一色手',
 honroutou:'混老头',
 ittsu:'一气通贯',
 sanshoku_doujun:'三色同顺',
 sanshoku_doukou:'三色同刻',
 sanankou:'三暗刻',
 toitoi:'对对和',
 sankantsu:'三杠子',
 ryuuiisou:'绿一色',
 tsuuiisou:'字一色',
 chinroutou:'清老头',
 four_winds:'四喜',
 three_dragons:'三元牌',
 two_live_value_pairs:'役牌机会',
 guest_honor_pon:'碰客风',
 // 历史日志只读回放兼容
 three_suit_pon:'三色同刻机会',
 three_suit_chi:'三色同顺机会',
});
const firstOpenReasonOrder=new Map(Object.keys(firstOpenReasonLabels).map((code,i)=>[code,i]));
export function firstOpenReasonsText(d,{isOpen=false}={}){
 if(isOpen)return '';
 const response=d?.output?.response?.trim()??'';
 const parts=response.split(/\s+/);
 const kind=parts[0];
 if(kind!=='CHI'&&kind!=='PENG')return '';
 let list=Array.isArray(d?.output?.first_open_reasons)&&d.output.first_open_reasons.length?d.output.first_open_reasons:null;
 if(!list&&Array.isArray(d?.output?.decision_options?.ranked)){
  const ranked=d.output.decision_options.ranked;
  const matched=ranked.find(r=>r?.response?.trim()===response&&Array.isArray(r.first_open_reasons)&&r.first_open_reasons.length)
   ??(parts.length===4?ranked.find(r=>typeof r?.response==='string'&&r.response.trim().startsWith(response+' ')&&Array.isArray(r.first_open_reasons)&&r.first_open_reasons.length):null);
  if(matched)list=matched.first_open_reasons;
 }
 if(!list&&Array.isArray(d?.telemetry?.first_open_reasons)&&d.telemetry.first_open_reasons.length)list=d.telemetry.first_open_reasons;
 if(!list?.length)return '';
 const seen=new Set();
 const entries=[];
 for(const raw of list){
  if(typeof raw!=='string')continue;
  const key=raw.trim();
  if(!key||seen.has(key))continue;
  seen.add(key);
  entries.push({key,order:firstOpenReasonOrder.has(key)?firstOpenReasonOrder.get(key):Infinity,idx:entries.length});
 }
 entries.sort((a,b)=>(a.order-b.order)||(a.idx-b.idx));
 const labels=[];
 for(const {key} of entries){
  const label=firstOpenReasonLabels[key]??key;
  if(!labels.includes(label))labels.push(label);
 }
 return labels[0]??'';
}
export function actionName(value=''){
 const [kind,...args]=value.trim().split(/\s+/);
 if(['CHI','PENG'].includes(kind)&&args.length===4)return `${actions[kind]} ${tiles(args.slice(0,3))}；随后打出 ${tileName(args[3])}`;
 return `${actions[kind]??'未知动作'}${args.length?' '+tiles(args):''}`;
}
export function reactionTile(request){
 const words=(request?.state??'').trim().split(/\s+/);
 if(words[0]==='2')return words[1];
 if(words[0]!=='3')return null;
 if(['CHI','PENG'].includes(words[2]))return words.length===7?words[6]:null;
 return ['PLAY','LIZHI','BUGANG','GANG','ANGANG','KITA'].includes(words[2])?words[3]:null;
}
export function passContext(request){
 const tile=reactionTile(request);
 const allowed=new Set(String(request?.validact??'').split(/[,\s]+/));
 const choices=['CHI','PENG','GANG','HU','LIZHI'].filter(a=>allowed.has(a)).map(a=>actions[a]);
 if(choices.length)return `${choices.join('／')}${tile?' '+tileName(tile):''}`;
 return eventName(request)??'';
}
function meldSource(seat,relative,tile){
 const offset=GAME.relativeOffset[relative];
 return Number.isInteger(seat)&&Number.isInteger(offset)?'（来自'+honors[(seat+offset)%GAME.players+1]+'家：'+tileName(tile)+'）':'';
}
export function eventName(event){
 const [type,seat,kind,...args]=(event?.state??'').trim().split(/\s+/);
 const label=(tile,i)=>`${tileName(tile)}${event.recognitionScores?`(${Number.isFinite(event.recognitionScores[i])?Number(event.recognitionScores[i].toFixed(2)):'未评分'})`:''}`;
 if(type==='2')return `摸牌 ${label(seat,0)}`;
 if(type==='DORA')return `新增宝牌指示牌：${label(seat,0)}`;
 if(type!=='3'||! /^[0-3]$/.test(seat)||!actions[kind])return null;
 const who=['东家','南家','西家','北家'][Number(seat)],source=['CHI','PENG','GANG'].includes(kind)?meldSource(Number(seat),event.fromRelative,event.calledTile):'';
 const mode=event.discardMode==='tedashi'||(['CHI','PENG'].includes(kind)&&args.length===4)?'手切':'摸切';
 const hasMode=!!event.discardMode&&!event.discardModeInferred||(['CHI','PENG'].includes(kind)&&args.length===4);
 const suffix=hasMode&&(['PLAY','LIZHI'].includes(kind)||(['CHI','PENG'].includes(kind)&&args.length===4))?` ${mode}`:'';
 if(kind==='ANGANG'){
  const shown=event.meldDisplayTiles??args;
  return `${who} 暗杠${shown.length?' '+shown.map((t,i)=>event.recognitionScores&&i<(event.visibleMeldFaceCount??0)?label(t,i):tileName(t)).join(' '):''}`;
 }
 if(event.recognitionScores&&args.length&&!['ANGANG','DRAW'].includes(kind)){
  if(['CHI','PENG'].includes(kind)&&args.length===4)return `${who} ${actions[kind]} ${args.slice(0,3).map(label).join(' ')}；随后打出 ${label(args[3],3)}${suffix}`;
  return `${who} ${actions[kind]} ${args.map(label).join(' ')}${source}${suffix}`;
 }
 return `${who} ${kind==='DRAW'?'摸牌':actionName([kind,...args].join(' '))}${source}${suffix}`;
}
function takeoverMeldOrder(groups,physical){
 if(!groups?.length)return groups;
 const axis=['left','right'].includes(physical)?1:0;
 const direction=['self','left'].includes(physical)?-1:1;
 const ranked=groups.map(g=>{
  const coords=(g.centers??[]).map(c=>c?.[axis]).filter(Number.isFinite);
  return {g,at:coords.length?(Math.min(...coords)+Math.max(...coords))/2:null};
 });
 if(ranked.some(x=>x.at===null))return groups;
 return ranked.sort((a,b)=>direction*(a.at-b.at)).map(x=>x.g);
}
const riverSlot=(t,i)=>Number.isInteger(t?.row)&&Number.isInteger(t?.column)?6*t.row+t.column:i;
const faceScore=t=>Number.isFinite(t?.score)?t.score:
 Number.isFinite(t?.recognition?.score)&&t?.color?.verified?
 Math.round((.9*t.recognition.score+10*Math.max(0,1-t.color.distance/.25))*100)/100:null;
export function scoredEvents(events,frame){
 const seats=frame?.round?.seat_identity?.seats??{};
 const pools={};
 for(const [position,seat] of Object.entries(seats))pools[seat]={
  river:[...(frame.rivers?.[position]?.tiles??[])],
  meld:[...(position==='self'?frame.meld_faces??[]:frame.opponent_meld_faces?.[position]?.tiles??[])]};
 const take=(pool,tile)=>{for(let i=pool.length-1;i>=0;i--)if(pool[i].tile===tile)return pool.splice(i,1)[0];return null;};
 return events.map(e=>({...e})).reverse().map(e=>{
  const [type,seat,kind,...args]=(e.state??'').split(/\s+/);
  if(type==='DORA'){
   const face=frame?.dora?.tiles?.[Number(kind)];e.recognitionScores=[face?.tile===seat?faceScore(face):null];
  }else if(type==='2'){
   const draw=frame?.hand?.tiles?.at(-1);e.recognitionScores=[draw?.tile===seat?faceScore(draw):null];
  }else if(type==='3'&&args.length){
   const p=pools[seat]??{river:[],meld:[]};
   if(!e.fromRelative&&['CHI','PENG','GANG'].includes(kind)){
    const position=Object.keys(seats).find(pos=>seats[pos]===Number(seat));
    const groups=(position==='self'?frame?.own_melds:frame?.opponent_melds?.[position])?.groups??[];
    const matching=groups.filter(g=>g.fromRelative&&Number.isInteger(g.calledIndex)&&
      g.kind===kind&&
      (kind==='CHI'?JSON.stringify([...g.tiles].sort())===JSON.stringify(args.slice(0,3).sort()):g.tiles.some(t=>t===args[0])));
    if(matching.length===1){const g=matching[0];e.fromRelative=g.fromRelative;e.calledTile=g.tiles[g.calledIndex];}
   }
   if(kind==='KITA'){
    const pos=Object.keys(seats).find(p=>seats[p]===Number(seat)),strip=frame?.kita?.[pos];
    e.recognitionScores=[faceScore(strip?.tiles?.[e.kitaIndex??(strip.count-1)])];return e;
   }
   if(kind==='ANGANG'){
    const normal=t=>t?.replace(/^([WBT])0$/,'$15');
    const faces=[];
    for(let i=0;i<p.meld.length&&faces.length<2;){
     if(normal(p.meld[i].tile)===normal(args[0]))faces.push(p.meld.splice(i,1)[0]);else i++;
    }
    const rest=args.length===4?[...args]:Array(4).fill(normal(args[0]));
    for(const f of faces){let i=rest.indexOf(f.tile);if(i<0)i=rest.findIndex(t=>normal(t)===normal(f.tile));if(i>=0)rest.splice(i,1);}
    e.meldDisplayTiles=[...faces.map(f=>f.tile),...rest];
    e.visibleMeldFaceCount=faces.length;
    e.recognitionScores=faces.map(faceScore);
    return e;
   }
   e.recognitionScores=args.map((t,i)=>{
    const discard=['PLAY','LIZHI'].includes(kind)||(['CHI','PENG'].includes(kind)&&i===3);
    const indexed=discard&&Number.isInteger(e.riverIndex)?frame?.rivers?.[Object.keys(seats).find(pos=>seats[pos]===Number(seat))]?.tiles?.find((v,i)=>riverSlot(v,i)===e.riverIndex):null;
    const face=indexed?.tile===t?indexed:take(discard?p.river:p.meld,t);
    if(discard){
     // A discard after chi/pung comes from the concealed hand, not a draw.
     e.discardMode=['CHI','PENG'].includes(kind)?'tedashi':face?.discardMode??e.discardMode;
     e.discardModeInferred=face?.discardEvidence?.inferred??!e.discardMode;
    }
    return faceScore(face);
   });
  }
  return e;
 }).reverse();
}
const observed=(o,body)=>`${body}${o?.complete?'':'（识别未完整）'}`;
export function frameLines(f){
 const r=f.round??{},lines=[];
 lines.push(`局面：${Number.isInteger(r.wind)?honors[r.wind+1]:'未知场风'}${r.hand_number?.value??'?'}局 / ${r.counters?.honba??'?'}本场 / 供托 ${r.counters?.riichi_sticks??'?'} / 余牌 ${r.remaining?.value??'?'}`);
 lines.push(`手牌：${observed(f.hand,tiles(f.hand?.tiles))}`);
 lines.push(`宝牌指示牌：${observed(f.dora,tiles(f.dora?.tiles))}`);
 const meld=f.own_melds;
 const groups=meld?.groups?.map(g=>`${actions[g.kind]??'副露'}[${tiles(g.tiles)}]`).join('；');
 lines.push(`自己副露：${observed(meld,Array.isArray(meld?.groups)?groups||'无':'未识别')}`);
 if(f.settlement?.complete)lines.push('结算点数：'+Object.entries(positions).map(([p,n])=>`${n} ${f.settlement.scores?.[p]?.value??'未识别'}`).join(' / '));
 return lines;
}
const ms=n=>Number.isFinite(n)?`${n.toFixed(0)}毫秒`:'未记录';
export function discardWaits(frame,history,response,request){
 const [kind,...args]=response.trim().split(/\s+/);
 if(!['PLAY','LIZHI','CHI','PENG'].includes(kind))return undefined;
 if(!frame?.hand?.complete||!frame.own_melds?.complete)return null;
 const f=structuredClone(frame),h=structuredClone(history??{});
 f.round??={};
 if(Number.isInteger(h.wind))f.round.wind=h.wind;
 if(Number.isInteger(h.seat)){f.round.seat_identity??={seats:{}};f.round.seat_identity.seats??={};f.round.seat_identity.seats.self=h.seat;}
 const remove=tile=>{const i=f.hand.tiles.findLastIndex(t=>t.tile===tile);if(i<0)return false;f.hand.tiles.splice(i,1);return true;};
 if(['CHI','PENG'].includes(kind)){
  if(args.length!==4)return null;
  const called=reactionTile(request),owned=args.slice(0,3),i=owned.indexOf(called);
  if(i<0)return null;owned.splice(i,1);
  if(!owned.every(remove))return null;
  f.own_melds.groups.push({kind,tiles:args.slice(0,3)});
  // The called tile has moved from the river into our meld.
  const seat=Number((request.state??'').split(/\s+/)[1]);
  const pos=Object.keys(f.round?.seat_identity?.seats??{}).find(p=>f.round.seat_identity.seats[p]===seat);
  const river=f.rivers?.[pos]?.tiles;
  if(river?.at(-1)?.tile===called)river.pop();else return null;
 }
 const discard=args.at(-1);if(!remove(discard))return null;
 f.rivers??={};f.rivers.self??={complete:false,tiles:[]};f.rivers.self.tiles.push({tile:discard});
 h.discards=[...(h.discards??[]),discard];if(kind==='LIZHI')h.riichi=true;
 return waitDetails(f,h);
}
function waitsText(waits){
 if(waits===null)return '听牌：暂无法确认';
 if(!waits.length)return '听牌：未听牌';
 const describe=names=>names.length?names.map(a=>a.join('＋')).join(' 或 '):'无役';
 const key=names=>JSON.stringify([...new Set(names.map(group=>JSON.stringify([...group].sort())))].sort());
 return '听牌：'+waits.map(w=>{
  const yaku=key(w.ron)===key(w.tsumo)?describe(w.ron):'荣和：'+describe(w.ron)+'；自摸：'+describe(w.tsumo);
  return `${tileName(w.tile)}（${yaku}；剩余${w.remaining}张${w.furiten?'；'+w.furiten:''}${w.windsKnown?'':'；风位待确认'}）`;
 }).join('，');
}
export const logColors={opening:97,opponent:94,draw:92,decision:96,tenpai:95,recovery:93,settlement:97,win:91,ptGain:91,ptLoss:31};
// Windows Terminal default "Campbell" palette RGB & nearest xterm-256 fallback
// so macOS terminals render identical hues/luminance to Windows Terminal.
export const campbellRgb=Object.freeze({
 31:[197,15,31],   // Red (#C50F1F)
 91:[255,68,68],   // Vivid Bright Red (#FF4444) for win / ptGain
 92:[22,198,12],   // Bright Green (#16C60C)
 93:[249,241,165], // Bright Yellow (#F9F1A5)
 94:[59,120,255],  // Bright Blue (#3B78FF)
 95:[180,0,158],   // Bright Magenta (#B4009E)
 96:[97,214,214],  // Bright Cyan (#61D6D6)
 97:[242,242,242], // Bright White (#F2F2F2)
});
const campbell256=Object.freeze({31:160,91:196,92:40,93:229,94:69,95:127,96:80,97:255});
export function ansiColorSequence(code,{platform=process.platform,env=process.env,darwinMajor=null}={}){
 if(!code)return '';
 const forced=String(env?.MAJSOUL_COLOR_MODE??'').trim().toLowerCase();
 if(forced==='ansi16')return `\x1b[${code}m`;
 const rgb=campbellRgb[code];
 if(forced==='256'&&campbell256[code]!=null)return `\x1b[38;5;${campbell256[code]}m`;
 if(forced==='truecolor'&&rgb)return `\x1b[38;2;${rgb[0]};${rgb[1]};${rgb[2]}m`;
 if(platform==='win32'||!rgb)return `\x1b[${code}m`;
 const colorTerm=String(env?.COLORTERM??'').toLowerCase();
 const termProg=String(env?.TERM_PROGRAM??'');
 const major=Number.isInteger(darwinMajor)?darwinMajor:Number.parseInt(String(osRelease()).split('.')[0],10);
 const legacyAppleTerminal=platform==='darwin'&&termProg==='Apple_Terminal'&&!colorTerm.includes('truecolor')&&!colorTerm.includes('24bit')&&Number.isFinite(major)&&major<25;
 if(legacyAppleTerminal&&campbell256[code]!=null)return `\x1b[38;5;${campbell256[code]}m`;
 return `\x1b[38;2;${rgb[0]};${rgb[1]};${rgb[2]}m`;
}
export function logCategory(text){
 if(/^(?:接管)?手牌：/.test(text))return 'draw';
 if(/^[东南西北][\d?]+局 [\d?]+本场 自风：|^(?:估计)?点数：/.test(text))return 'opening';
 if(/^操作已发送/.test(text)&&/总计 /.test(text))return null;
 if(/^和牌，/.test(text))return 'win';
 if(/^终局结算，|^终局结果：/.test(text)){
  const pt=/积分([+-]?\d+)/.exec(text);
  if(pt&&Number(pt[1])>0)return 'ptGain';
  if(pt&&Number(pt[1])<0)return 'ptLoss';
 }
 if(/^听牌[：提]/.test(text))return 'tenpai';
 if(/^(摸牌 |等待决策：)/.test(text))return 'draw';
 if(/^[东南西北]家 |^停顿推断：|^假停顿：|^推断(?:锁定|收窄|撤销)：|^新增宝牌指示牌：/.test(text))return 'opponent';
 if(/^决策 |^操作已发送/.test(text))return 'decision';
 if(/^本局结算：/.test(text))return 'settlement';
 if(/^(?:鸣牌未执行：|已纠正|鸣牌组合已纠正|未识别到目标按钮|检测到手动操作：|检测到疑似|强制重识手牌|自动和牌已开启且全量重识|自动拔北超时未生效|默听摸北|提示：当前未连接电源)/.test(text)||/恢复|重建|已修复局面历史顺序|异常|中断|未生效|失效|尚未确认|漏读|已降低搜索预算|请求动作已被替代|静默挂机/.test(text))return 'recovery';
 return null;
}
export class TerminalLog{
 constructor(write=s=>process.stdout.write(s),{color=process.env.NO_COLOR===undefined,now=()=>new Date(),account=null}={}) {this.now=now;this.resetEventRefs();this.write=write;this.color=color;this.signature=null;this.lastLines=[];this.messages=new Map();this.account=typeof account==='string'&&account.trim()?account.trim():null;}
 setAccount(name,{announce=true}={}){
  const clean=typeof name==='string'&&name.trim()?name.trim():null;
  if(!clean||clean===this.account)return false;
  this.account=clean;
  if(announce)this.line(`已识别账号：${clean}`,true,'account');
  return true;
 }
 resetEventRefs(){this.autoRiichiLog=false;this.kongDecisionLog=false;this.riichiWaitHandled=false;this.waitPlan=null;this.waitProof=null;this.discardRefs=new Map();this.decisionsById=new Map();this.publicCounts=new Map();this.printedLedger=new Map();this.handRef=null;this.scoreRef=null;this.includedDraw=null;this.lastAction=null;this.lastDecisionInput=null;this.callWaitNotices=new Map();}
 cited(time){return time?'['+time+']':'（原事件未打印）';}
 handLine(frame,hand,label='手牌'){
  const r=frame.round,key=JSON.stringify([r.wind,r.hand_number?.value,r.counters?.honba]);
  if(this.printedOpeningHand===key&&label==='手牌')return;
  this.printedOpeningHand=key;this.handRef=this.line(label+'：'+tiles(hand),true);
 }
 baseline(frame,hand,context,{takeover=false}={}){
  this.selfSeat=frame.round?.seat_identity?.seats?.self;this.scoreFrame=frame;
  const seats=frame.round?.seat_identity?.seats??{},points=context?.scores;
  const scores=Array.isArray(points)?Object.entries(seats).sort((a,b)=>a[1]-b[1]).map(([,seat])=>honors[seat+1]+'家 '+points[seat]).join(' / '):null;
  const r=frame.round??{},status=[scores?(context?.estimated?'估计点数：':'点数：')+scores:'点数：未识别',Number.isInteger(r.remaining?.value)?'牌山 '+r.remaining.value+' 张':null,Number.isInteger(r.counters?.riichi_sticks)?'供托 '+r.counters.riichi_sticks+' 根':null].filter(Boolean);
  this.scoreRef=this.line(status.join('；'),true);
  this.openingPointsRound=JSON.stringify([r.wind,r.hand_number?.value,r.counters?.honba]);
  if(takeover&&hand?.length)this.handLine(frame,hand,'接管手牌');
  else if(!takeover)this.openingHand(frame);
 }
 rememberAction(d,text,phase='call'){
  const time=this.line(text,true,this.kongDecisionLog?'kong':null),id=d?.input?.call_search?.id;
  const prior=this.decisionsById.get(id)??{};
  if(id)this.decisionsById.set(id,{...prior,[phase]:time});
  this.lastAction=time;
  if(/^(PLAY|LIZHI|CHI|PENG|GANG|ANGANG|BUGANG)\b/.test(d?.output?.response??''))this.handRef=time;
  return time;
 }
 actionTime(e,phase){const ref=this.decisionsById.get(e.decisionId);return ref?.[phase]??ref?.call??(!e.decisionId?this.lastAction:null);}
 handCorrection(previous,current){this.handRef=this.line('已纠正手牌（上一手牌状态 '+this.cited(this.handRef)+'）：'+tiles(previous)+' → '+tiles(current),true);}
 startRound(frame,{confirmed=true}={}){
  if(!frame?.hand?.complete||!frame.hand.tiles?.length)return;
  if(!roundIdentity(frame))return;
  const r=frame?.round,seat=r?.seat_identity?.seats?.self;
  if(!r?.seat_identity?.verified||!Number.isInteger(r.wind)||r.wind<0||r.wind>3||!Number.isInteger(seat)||seat<0||seat>=GAME.players)return;
  const key=JSON.stringify([r.wind,r.hand_number?.value,r.counters?.honba,seat]);
  if(this.announcedRound===key){this.openingHand(frame);return;}
  if(this.announcedRound!==undefined&&!confirmed)return;
  this.flushKongs();this.resetEventRefs();this.openingPointsRound=null;this.announcedRound=key;
  this.lastLine=null;this.line(`${honors[r.wind+1]}${r.hand_number?.value??'?'}局 ${r.counters?.honba??'?'}本场 自风：${honors[seat+1]} 宝牌指示牌：${frame.dora?.complete&&frame.dora.tiles?.length&&!frame.dora.rejected?.length?tiles(frame.dora.tiles):'未识别'}`);
  this.openingHand(frame);
 }
 openingHand(frame){
  const h=frame?.hand,r=frame?.round;
  const key=JSON.stringify([r?.wind,r?.hand_number?.value,r?.counters?.honba]);
  if(this.printedOpeningHand===key)return;
  const reject=()=>{this.openingHandCandidate=null;};
  if(!h?.complete||h.outline_verified===false||h.rejected?.length||!r?.seat_identity?.verified)return reject();
  if(frame.rivers?.self?.tiles?.length||frame.own_melds?.melds?.length)return reject();
  const all=h.tiles??[],ts=all.slice(0,13);
  if(![13,14].includes(all.length))return reject();
  const rank=t=>{const m=/^([WBTZ])([0-9])$/.exec(t.tile??'');return m? 'WBTZ'.indexOf(m[1])*10+(Number(m[2])||5):NaN;};
  if(ts.some((t,i)=>!Number.isFinite(rank(t))||(i&&rank(t)<rank(ts[i-1]))))return reject();
  const gaps=ts.slice(1).map((t,i)=>t.center?.[0]-ts[i].center?.[0]);
  const pitch=[...gaps].sort((a,b)=>a-b)[6];
  if(!Number.isFinite(pitch)||pitch<=0||gaps.some(g=>!Number.isFinite(g)||Math.abs(g-pitch)>pitch*.2))return reject();
  if(all.length===14&&!(all[13].center?.[0]-ts[12].center[0]>pitch*1.2))return reject();
  const signature=JSON.stringify([key,ts.map(t=>t.tile)]),at=frame.capturedAt;
  const old=this.openingHandCandidate;
  if(!Number.isFinite(at))return reject();
  // Hovering lifts a tile vertically without changing its sorted slot.
  const xs=ts.map(t=>t.center[0]);
  if(old?.signature!==signature||xs.some((x,i)=>Math.abs(x-old.xs[i])>Math.max(2,pitch*.04))){this.openingHandCandidate={signature,at,xs};return;}
  if(at-old.at<100)return;
  if(this.openingPointsRound===key)this.handLine(frame,ts);
 }
 takeover(frame,context,pendingEvent){
  if(this.takeoverFrame===frame.id&&frame.id!=null)return;
  this.takeoverFrame=frame.id;this.baseline(frame,frame.hand?.tiles??[],context,{takeover:true});
  if(pendingEvent?.state?.startsWith('2 ')){this.includedDraw=pendingEvent.state;this.handRef=this.line('接管手牌已包含本次摸牌：'+tileName(pendingEvent.state.split(' ')[1]),true);}
  const seats=frame.round?.seat_identity?.seats??{};
  for(const seat of GAME.seats){
   const position=Object.keys(seats).find(p=>seats[p]===seat);
   if(!position)continue;
   const who=`${honors[seat+1]}家${position==='self'?'（自己）':''}`;
   const river=frame.rivers?.[position];
   const riverText=river?.tiles?.map(t=>tileName(t)+(t.sideways?'（立直）':'')).join(' ');
   const riverTime=this.line(`${who} 牌河：${riverText||(river?.complete?'无':'未识别')}${river?.complete?'':'（识别未完整）'}`);
   for(const [i,t] of (river?.tiles??[]).entries()){const slot=riverSlot(t,i),k=seat+':'+slot,state='3 '+seat+' '+(t.sideways?'LIZHI':'PLAY')+' '+t.tile;this.discardRefs.set(k,{time:riverTime,state});}
   const melds=position==='self'?frame.own_melds:frame.opponent_melds?.[position];
   const meldText=takeoverMeldOrder(melds?.groups,frame.round?.physical_positions?.[position]??position)?.map(g=>`${actions[g.kind]??g.kind} [${tiles(g.tiles)}]${['CHI','PENG','GANG'].includes(g.kind)&&g.fromRelative&&Number.isInteger(g.calledIndex)?meldSource(seat,g.fromRelative,g.tiles[g.calledIndex]):''}`).join('；');
   this.line(`${who} 副露：${meldText||(melds?.complete?'无':'未识别')}${melds?.complete?'':'（识别未完整）'}`);
  }
 }
 line(text,force=false,scope=null){
  if(this.autoRiichiLog&&!scope)return;
  if(!force&&text===this.lastLine)return this.lastTime;this.lastLine=text;const code=logColors[scope==='own-action'?'draw':scope==='public'?'opponent':logCategory(text)];const time=this.now().toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}),line=`[${time}] ${text}`;const prefix=this.color&&code?ansiColorSequence(code):'';this.write(prefix?`${prefix}${line}\x1b[0m\n`:line+'\n');this.lastTime=time;return time;}
 seatActionScope(seat){return Number(seat)===this.selfSeat?'own-action':'public';}
 observeButtons(frame){
  const c=frame.controls??{};
  const labels={CHI:'吃',PENG:'碰',GANG:'杠',ANGANG:'暗杠',BUGANG:'加杠',LIZHI:'立直',RONG:'荣和',TSUMO:'自摸',HU:'和牌',KYUSHU:'九种九牌',KITA:'拔北'};
  const choices=Object.keys(labels).filter(k=>c[k]&&!(k==='HU'&&(c.RONG||c.TSUMO)));
  const ownOnly=!!(!c.CHI&&!c.PENG&&!c.RONG&&!c.GANG&&(c.KYUSHU||c.TSUMO||c.HU||c.LIZHI||c.ANGANG||c.BUGANG||c.KITA));
  if(!choices.length||(!c.PASS&&!ownOnly)){
   if(this._uiButtonsSig){this._uiButtonsSig='';emitUiEvent('frame_buttons',{actionOffers:[]});}
   this.buttonNotice=null;return;
  }
  const text='等待决策：'+(c.PASS?[...choices.map(k=>labels[k]),'跳过']:choices.map(k=>labels[k])).join(' / ');
  if(this.buttonNotice?.text!==text)this.buttonNotice={text,ownOnly};
  const sig=choices.join(',')+(c.PASS?'|PASS':'');
  if(this._uiButtonsSig!==sig){
   this._uiButtonsSig=sig;
   emitUiEvent('frame_buttons',{actionOffers:buildActionOffers({controls:c})});
  }
 }
 printButtonNotice(ownTurn=false){
  const n=this.buttonNotice;if(!n||n.printed)return;
  if(!ownTurn){
   const ref=this.discardRefs.get(n.key);
   if(!ref?.time||ref.state!==n.state)return;
   if(ref.buttons===n.text){n.printed=true;return;}
   ref.buttons=n.text;
  }
  n.printed=true;this.line(n.text,true,ownTurn&&this.kongDecisionLog?'kong':null);
 }
 bindButtons(e){
  if(!e?.event||!this.buttonNotice||this.buttonNotice.ownOnly||!Number.isInteger(e.slot))return;
  const key=e.event.state.split(' ')[1]+':'+e.slot,n=this.buttonNotice;
  if(n.key!==key||n.state!==e.event.state)n.printed=false;
  n.key=key;n.state=e.event.state;this.printButtonNotice();
 }
 beforeButtonDecision(request){
  this.updateDiscardModes(this.scoreFrame,true);
  this.kongDecisionLog=(request?.validact??'').split(',').some(a=>a.trim().split(' ')[0]==='ANGANG');
  if(!this.buttonNotice)return;
  const parts=(request?.state??'').split(' ');
  if(parts[0]==='2'){this.printButtonNotice(true);return;}
  if(parts[0]!=='3'||this.buttonNotice.ownOnly)return;
  const call=['CHI','PENG'].includes(parts[2])&&parts.length===7;
  if(!call&&!['PLAY','LIZHI'].includes(parts[2])){this.printButtonNotice(true);return;}
  const tile=call?parts[6]:parts[3],state=call?'3 '+parts[1]+' PLAY '+tile:request.state;
  const pos=Object.entries(this.scoreFrame?.round?.seat_identity?.seats??{}).find(([,v])=>v===Number(parts[1]))?.[0];
  const river=this.scoreFrame?.rivers?.[pos]?.tiles??[],last=river.at(-1);
  if(last?.tile!==tile){this.printButtonNotice(true);return;}
  const slot=riverSlot(last,river.length-1),event={state,riverIndex:slot};
  this.bindButtons({slot,event});
  if(this.buttonNotice.printed)return;
  this.pendingDiscardModes=this.pendingDiscardModes?.filter(p=>!(p.position===pos&&p.index===slot));
  this.discardLine(scoredEvents([event],this.scoreFrame)[0],slot,true);
  if(!this.buttonNotice.printed)this.printButtonNotice(true);
 }
 observe(frame,history={}, {deferDraw=false}={}){
  reportMatchResult(frame,text=>this.line(text,false,'result'));
  reportSavedScreenshot(frame.result_page?.screenshot,text=>this.line(text,false,'result'));
  for(const path of frame.result_page?.additional_screenshots??[])reportSavedScreenshot(path,text=>this.line(text,false,'result'));
  this.scoreFrame=frame;this.waitHistory=history;
  this.updateDiscardModes(frame);
  // inspect() can emit the first draw before the runner accepts an opening.
  // Initial attachment may announce once. Later frame-level OCR changes
  // cannot announce a new round before the runner accepts its opening.
  this.startRound(frame,{confirmed:false});
  const seat=frame.round?.seat_identity;
  if(seat?.verified)this.selfSeat=seat.seats.self;
  if(history.riichi&&frame.auto_win?.verified&&frame.auto_win.enabled)this.autoRiichiLog=true;
  if(this.waitProof)this.flushConfirmedWaits(frame);
  // State is used only for deduplication; never print the full table/hand.
  const r=frame.round;
  if(!frame.hand?.complete||!r)return;
  const signature=JSON.stringify([r.wind,r.hand_number?.value,r.counters,r.remaining?.value,frame.hand.tiles.map(t=>t.tile)]);
  if(signature!==this.signature){this.signature=signature;this.messages.clear();}
  // A separated, fully decoded drawn tile is observable before history repair
  // and before the bot request. Do not mistake a post-call discard hand for a draw.
  const ts=frame.hand.tiles,n=ts.length;
  if(!deferDraw&&frame.hand.phase==='discard'&&n>=2&&!frame.selection?.verified&&!frame.call_choices?.verified){
   const gap=ts[n-1].center?.[0]-ts[n-2].center?.[0];
   const pitches=ts.slice(1,-1).map((t,i)=>t.center?.[0]-ts[i].center?.[0]).filter(x=>x>0).sort((a,b)=>a-b);
   // Four melds leave only one concealed tile, so there is no neighbouring
   // concealed pair to measure. Use the independently detected face width,
   // in the same restored screen coordinates as the tile centers.
   const widths=n===2?(frame.hand.face_boxes??[]).filter(([x,y,w,h])=>w>0&&ts.some(t=>t.center?.[0]>=x&&t.center?.[0]<=x+w&&t.center?.[1]>=y&&t.center?.[1]<=y+h)).map(b=>b[2]).sort((a,b)=>a-b):[];
   const pitch=pitches.length?pitches[Math.floor(pitches.length/2)]:widths.length===2?widths[1]:null;
   if(pitch!==null&&gap>1.2*pitch)this.publicEvent({state:`2 ${ts[n-1].tile}`});
  }
 }

 callWaitConfirmed(event){
  if(event.discard.seat===this.selfSeat){
   this.line(callWaitNotice(event));
   return;
  }
  const key=`${event.discard.seat}:${event.discard.river_index}`;
  if(this.discardRefs?.has(key)){
   this.line(callWaitNotice(event));
   return;
  }
  this.callWaitNotices??=new Map();
  const list=this.callWaitNotices.get(key)??[];
  list.push(event);
  this.callWaitNotices.set(key,list);
 }
 discardLine(event,index,force=false){
  const seat=event.state?.split(/\s+/)[1],key=`${seat}:${index}`;
  if(Number(seat)===this.selfSeat&&!this.autoRiichiLog)return;
  const display=event.discardMode==='tsumogiri'&&event.discardModeInferred?{...event,discardModeInferred:false}:event;
  force||=this.buttonNotice?.key===key&&this.buttonNotice?.state===event.state&&!this.buttonNotice.printed;
  const name=eventName(display),printed=force||this.lastLine!==name;const time=this.line(name,force,this.seatActionScope(seat));if(index>=0)this.discardRefs.set(key,{time:printed?time:null,state:event.state});
  if(this.buttonNotice?.key===key)this.printButtonNotice();
  const notices=this.callWaitNotices?.get(key);
  if(notices?.length){
   for(const notice of notices)this.line(callWaitNotice(notice));
   this.callWaitNotices.delete(key);
  }
 }
 updateDiscardModes(frame,force=false){
  const r=frame?.round,key=JSON.stringify([r?.wind,r?.hand_number?.value,r?.counters?.honba,r?.seat_identity?.seats]);
  if(this.modeRound!==key){
   for(const p of this.pendingDiscardModes??[])this.discardLine(p.event,p.index);
   this.modeRound=key;this.pendingDiscardModes=[];this.pendingCallDiscardSeats?.clear();
  }
  this.pendingDiscardModes??=[];
  let blocked=false;
  this.pendingDiscardModes=this.pendingDiscardModes.filter(p=>{
   if(blocked)return true;
   if(!force&&p.position===this.callWaitPending?.position&&this.callWaitPending?.slot===p.index){blocked=true;return true;}
   const tile=frame?.rivers?.[p.position]?.tiles?.find((t,i)=>riverSlot(t,i)===p.index);
   if(tile?.tile===p.tile&&tile.discardMode&&!tile.discardEvidence?.inferred){
    this.discardLine({...p.event,discardMode:tile.discardMode,discardModeInferred:false},p.index);return false;
   }
   if(force||(Number.isFinite(frame?.capturedAt)&&frame.capturedAt-p.at>=650)){this.discardLine(p.event,p.index);return false;}
   blocked=true;return true;
  });
 }
 trackDiscardMode(event){
  const [type,seat,kind,tile]=(event.state??'').split(/\s+/);
  if(type!=='3'||!['PLAY','LIZHI'].includes(kind))return;
  const f=this.scoreFrame,position=Object.keys(f?.round?.seat_identity?.seats??{}).find(p=>f.round.seat_identity.seats[p]===Number(seat));
  const ts=f?.rivers?.[position]?.tiles??[],index=event.riverIndex??ts.findLastIndex(t=>t.tile===tile);
  if(index<0)return;
  // 同一座位已出现更晚巡目的弃牌时，立刻按时间顺序刷新之前所有待定弃牌，杜绝跨巡倒序打印。
  if(this.pendingDiscardModes?.some(p=>p.position===position&&p.index<index)){
   this.updateDiscardModes(f,true);
  }
  if(this.buttonNotice&&!this.buttonNotice.printed&&this.buttonNotice.key===seat+':'+index){
   this.pendingDiscardModes=this.pendingDiscardModes?.filter(p=>!(p.position===position&&p.index===index));return false;
  }
  const waiting=(position===this.callWaitPending?.position&&this.callWaitPending?.slot===index)||this.callWaitNotices?.has(`${seat}:${index}`);
  if(position==='self'&&!waiting)return;
  if(!waiting&&event.discardMode&&!event.discardModeInferred&&!this.pendingDiscardModes?.length)return;
  this.pendingDiscardModes??=[];
  if(!Number.isFinite(f?.capturedAt))return false;
  if(!this.pendingDiscardModes.some(p=>p.position===position&&p.index===index))this.pendingDiscardModes.push({position,index,tile,at:f.capturedAt,event:{...event}});
  return true;
 }

 unique(channel,text){if(this.messages.get(channel)===text)return;this.messages.set(channel,text);this.line(text);}
 decision(d,history={},request,frame=this.scoreFrame){
  const action=actionName(d.output.response),discard=/^(PLAY|LIZHI|CHI|PENG)\s/.test(d.output.response);
  this.printedDecisions??=new WeakSet();
  if(this.printedDecisions.has(d))return;
  const suppress=!d.input?.call_search?.id&&!discard&&!(d.output.response==='PASS'&&request)&&this.messages.get('decisionAction')===action;
  this.printedDecisions.add(d);this.messages.set('decisionAction',action);
  if(!suppress)this.updateDiscardModes(this.scoreFrame,true);
  const roundKey=JSON.stringify([history.wind,history.handIndex,history.honba,history.seat]);
  // Start at the engine's zero reference; missing diagnostics must not erase
  // the last comparable decision within this hand.
  if(this.valueRound!==roundKey){this.valueRound=roundKey;this.previousValue=0;}
  const value=d.metrics?.value;
  const valueDelta=Number.isFinite(value)&&Number.isFinite(this.previousValue)?value-this.previousValue:null;
  if(Number.isFinite(value))this.previousValue=value;
  if(suppress)return;
  const isOpen=!!(frame?.own_melds?.complete&&frame.own_melds.groups?.some(m=>m.kind!=='ANGANG'));
  const reasons=firstOpenReasonsText(d,{isOpen});
  const text=metricsText({...d.metrics,valueDelta},d.telemetry);
  const suffix=[reasons,text].filter(Boolean).join('；');
  this.rememberAction(d,`决策 ${action}${suffix?'；'+suffix:''}`);
  this.waitPlan=discard?{frame,history,request,action:d.output.response}:null;
  this.lastDecisionInput=d?.input??null;
  if(process.env.MAJSOUL_UI_TELEMETRY==='1'){
   let uiWaits=null;
   if(discard&&frame){try{const w=discardWaits(frame,history,d.output.response,request);if(Array.isArray(w))uiWaits=w;}catch{}}
   const thought=buildLiveThoughtPayload({decision:d,frame,request,offDelta:valueDelta,waits:uiWaits,sanma:GAME.sanma});
   emitUiEvent('decision_rich',{thought});
  }
 }
 confirmedDiscard(action,plan=this.waitPlan){
  const parts=action?.split(/\s+/)??[];
  if(!(['PLAY','LIZHI'].includes(parts[0])&&parts.length===2||['CHI','PENG'].includes(parts[0])&&parts.length===5))return;
  this.waitPlan=null;
  if(this.riichiWaitHandled)return;
  if(this.waitProof?.riichi)return;
  if(parts[0]!=='LIZHI'&&(this.waitHistory?.riichi||plan?.history?.riichi||this.scoreFrame?.rivers?.self?.tiles?.some(t=>t.sideways===true)))return;
  this.waitProof={tile:parts.at(-1),riichi:parts[0]==='LIZHI',plan,action};
  this.flushConfirmedWaits(this.scoreFrame);
 }
 flushConfirmedWaits(frame){
  const proof=this.waitProof;if(!proof)return;
  const {tile,riichi,plan,action}=proof;
  const history={...(plan?.history??{}),...this.waitHistory};
  history.riichi=riichi||history.riichi;history.discards=[...(history.discards??[]),tile];
  let waits;
  if(frame?.hand?.complete&&!frame.hand.rejected?.length&&frame.own_melds?.complete){
   const n=13-3*frame.own_melds.groups.length;
   if(frame.hand.tiles.length===n)waits=waitDetails(frame,history);
   else if(frame.hand.tiles.length===n+1&&frame!==plan?.frame&&(!plan?.frame?.id||frame.id!==plan.frame.id))
    waits=waitDetails({...frame,hand:{...frame.hand,tiles:frame.hand.tiles.slice(0,-1)}},history);
  }
  if((waits==null||(riichi&&!waits.length))&&plan){
   if(plan.action?.split(' ').at(-1)===tile&&plan.waits!=null)waits=plan.waits;
   else if(plan.frame)waits=discardWaits(plan.frame,plan.history,action,plan.request);
  }
  if(waits==null||(riichi&&!waits.length))return;
  if(riichi)this.riichiWaitHandled=true;
  this.waitProof=null;this.showWaits(waits);
 }
 showWaits(all){
  const waits=all?.filter(w=>w.remaining>0);
  if(waits?.length)this.line(waitsText(waits),true,'declaration');
 }
 settlement(result,context,key){
  if(!result?.scores||!result?.seats)return;
  key=JSON.stringify([key,result.scores]);
  if(this.settlementKey===key)return;this.settlementKey=key;
  this.updateDiscardModes(this.scoreFrame,true);
  this.flushKongs();const parts=Object.entries(positions).map(([p,name])=>{const seat=result.seats[p],score=result.scores[seat],before=context?.scores?.[seat];const delta=Number.isInteger(before)&&!context?.estimated?score-before:null;return `${name} ${score}${delta===null?'':`（${delta>=0?'+':''}${delta}）`}`;});
  this.lastLine=null;this.line(`本局结算：${parts.join(' / ')}`,false,'result');
 }
 ledgerEvents(requests,firstIndex){
  this.printedLedger??=new Map();
  for(const [offset,q] of requests.entries()){
   const index=firstIndex+offset;if(this.printedLedger.get(index)===q.state)continue;
   this.printedLedger.set(index,q.state);
   const w=q.state?.split(/\s+/)??[];
   if(w[0]==='2'){
    // Historical draws inside a committed batch (e.g. `2 Z4` followed by `3 seat KITA Z4`)
    // occurred before the subsequent own kita/kong/discard in the same batch. Offset the
    // dedupe counters back so an already-printed draw is never echoed again as "(未评分)".
    let kitaOffset=0,kongOffset=0,discardOffset=0;
    for(const later of requests.slice(offset+1)){
     const lw=later?.state?.split(/\s+/)??[];
     if(lw[0]!=='3'||Number(lw[1])!==this.selfSeat)continue;
     if(lw[2]==='KITA')kitaOffset++;
     else if(['ANGANG','BUGANG'].includes(lw[2]))kongOffset++;
     else if(['PLAY','LIZHI'].includes(lw[2]))discardOffset++;
    }
    this.publicEvent(q,{kitaOffset,kongOffset,discardOffset});
    continue;
   }
   if(w[0]!=='3'||Number(w[1])===this.selfSeat||['DRAW','PLAY','LIZHI'].includes(w[2]))continue;
   // A bundled call includes a discard in the engine protocol. Its discard
   // is announced only by the visible river, just like an ordinary discard.
   const meld=['CHI','PENG'].includes(w[2])&&w.length===7?{...q,state:w.slice(0,6).join(' ')}:q;
   this.event({kind:'ledger_public_events',requests:[meld]});
  }
 }
 publicEvent(e,{kitaOffset=0,kongOffset=0,discardOffset=0}={}){
  const [type,seat,kind]=(e?.state??'').split(/\s+/);
  if(type==='2'){
   if(this.autoRiichiLog)return;
   this.updateDiscardModes(this.scoreFrame,true);
   const f=this.scoreFrame,r=f?.round;
   const roundKey=JSON.stringify([r?.wind,r?.hand_number?.value,r?.counters?.honba]);
   if(this.drawRound!==roundKey){this.drawRound=roundKey;this.printedDraws=new Set();}
   const riverLen=Number.isInteger(f?.rivers?.self?.tiles?.length)?Math.max(0,f.rivers.self.tiles.length-discardOffset):f?.rivers?.self?.tiles?.length;
   const rawKongs=f?.own_melds?.groups?.filter(g=>['GANG','ANGANG','BUGANG'].includes(g.kind)).length;
   const kongs=Number.isInteger(rawKongs)?Math.max(0,rawKongs-kongOffset):rawKongs;
   const rawKita=f?.kita?.self?.count;
   const kita=Number.isInteger(rawKita)?Math.max(0,rawKita-kitaOffset):0;
   const key=JSON.stringify([riverLen,kongs,...(GAME.sanma?[kita]:[]),seat]);
   if(this.printedDraws.has(key))return;
   this.printedDraws.add(key);
   if(this.includedDraw===e.state){this.includedDraw=null;return;}this.includedDraw=null;
   this.handRef=this.line(eventName(scoredEvents([e],f)[0]),true);return;
  }
  if(type==='3'&&(kind==='DRAW'||Number(seat)===this.selfSeat))return;
  const scored=scoredEvents([e],this.scoreFrame)[0],name=eventName(scored);if(name){const key=e.state;if(this.messages.get('publicEventState')===key)return;this.messages.set('publicEventState',key);if(!this.trackDiscardMode(scored))this.unique('publicEvent',name);}
 }

 budgetNotice(message){
  if(message.startsWith('已降低搜索预算'))this.pendingLowerBudget=message;
  else{
   this.pendingLowerBudget=null;
   if(message.startsWith('已恢复搜索预算')&&!this.lowerBudgetAnnounced)return;
   if(message.startsWith('已恢复搜索预算'))this.lowerBudgetAnnounced=false;
   this.line(message);
  }
 }
 flushBudgetNotice(){
  if(this.pendingLowerBudget){
   this.line(this.pendingLowerBudget);
   this.pendingLowerBudget=null;
   this.lowerBudgetAnnounced=true;
  }
 }
 event(e){

  if(e.kind==='visible_public_events'||e.kind==='ledger_public_events'){
   for(const request of scoredEvents(e.requests,this.scoreFrame)){
    const words=request.state?.split(' ')??[],kind=words[2];
    if(this.autoRiichiLog&&Number(words[1])===this.selfSeat&&kind==='LIZHI'&&e.kind==='visible_public_events'&&e.source!=='visible-opening-rivers'&&!this.waitPlan)this.confirmedDiscard(words.slice(2).join(' '),null);
    if(words[0]==='3'&&Number(words[1])===this.selfSeat&&['PLAY','LIZHI'].includes(kind)&&!this.autoRiichiLog){
     if(e.kind==='visible_public_events'&&e.source!=='visible-opening-rivers'&&!this.waitPlan)this.confirmedDiscard(words.slice(2).join(' '),null);
     continue;
    }
    if(kind==='KITA'&&(this.autoRiichiLog||Number(words[1])===this.selfSeat)){
     if(e.kind==='visible_public_events'){this.updateDiscardModes(this.scoreFrame,true);this.line(eventName(request),true,this.seatActionScope(words[1]));}
     continue;
    }
    if(kind==='DRAW')continue;
    if(['PLAY','LIZHI'].includes(kind)){
     const actor=Number(words[1]);
     if(this.pendingCallDiscardSeats?.delete(actor)){
      request.discardMode='tedashi';
      request.discardModeInferred=false;
     }
     if(e.kind==='visible_public_events'&&!this.trackDiscardMode(request)){
      const pos=Object.keys(this.scoreFrame?.round?.seat_identity?.seats??{}).find(p=>this.scoreFrame.round.seat_identity.seats[p]===actor);
      this.discardLine(request,request.riverIndex??this.scoreFrame?.rivers?.[pos]?.tiles?.findLastIndex(t=>t.tile===words[3])??-1,true);
     }
     continue;
    }
    const identity=['CHI','PENG'].includes(kind)?[...words.slice(0,3),...words.slice(3,6).sort()].join(' '):['GANG','ANGANG','BUGANG'].includes(kind)?words.slice(0,4).join(' '):request.state;
    const counts=this.publicCounts.get(identity)??{visible_public_events:0,ledger_public_events:0};
    const previous=Math.max(...Object.values(counts));counts[e.kind]++;this.publicCounts.set(identity,counts);
    if(counts[e.kind]<=previous)continue;
    // 打印任何非弃牌公开事件（吃/碰/杠/拔北/新宝牌）前，先刷新之前排队的弃牌，防止跨巡乱序。
    this.updateDiscardModes(this.scoreFrame,true);
    if(words[0]==='3'){
     const actor=Number(words[1]);
     if(['CHI','PENG'].includes(kind)&&words.length===6){
      this.pendingCallDiscardSeats??=new Set();
      this.pendingCallDiscardSeats.add(actor);
     }else if(['GANG','ANGANG','BUGANG','KITA'].includes(kind)){
      this.pendingCallDiscardSeats?.delete(actor);
     }
    }
    if(words[0]==='DORA'||['GANG','ANGANG','BUGANG'].includes(kind)){this.kongDoraLine(request);continue;}
    const name=eventName(request);if(name)this.line(name,true,'public');

   }
  }
  else if(e.kind==='kong_confirmation'){
   if(e.action.startsWith('KITA '))return;
   const seat=this.selfSeat??this.scoreFrame?.round?.seat_identity?.seats?.self;
   if(Number.isInteger(seat)){const event=scoredEvents([{state:`3 ${seat} ${e.action}`}],this.scoreFrame)[0];this.kongDoraLine(event);}
  }
  else if(e.kind==='post_call_discard_decision'){
   this.updateDiscardModes(this.scoreFrame,true);
   const value=e.metrics?.value;
   const valueDelta=Number.isFinite(value)&&Number.isFinite(this.previousValue)?value-this.previousValue:null;
   if(Number.isFinite(value))this.previousValue=value;
   const text=metricsText({...e.metrics,valueDelta},e.telemetry);
   this.rememberAction({input:{call_search:{id:e.decisionId}},output:{response:e.action}},'决策 '+actionName(e.action)+(text?'；'+text:''),'discard');
   this.waitPlan={action:e.action,waits:e.waits,frame:this.scoreFrame,history:this.waitHistory};
   if(process.env.MAJSOUL_UI_TELEMETRY==='1'){
    const synthetic={
     input:this.lastDecisionInput??{},
     output:{response:e.action,decision_options:e.decision_options},
     metrics:e.metrics,
     telemetry:e.telemetry,
     visibleHand:this.scoreFrame?.hand?.tiles?.map(t=>t.tile)??[],
    };
    emitUiEvent('decision_rich',{thought:buildLiveThoughtPayload({decision:synthetic,frame:this.scoreFrame,offDelta:valueDelta,waits:e.waits,sanma:GAME.sanma})});
   }
  }
  else if(['input','staged_input'].includes(e.kind))this.line(`操作已发送；识别 ${ms(e.recognitionMs)} / 决策 ${ms(e.decisionMs)}${searchSummary(e.telemetry,e.action)} / 操作 ${ms(e.operationMs)} / 总计 ${ms(e.totalMs)}`,false,this.kongDecisionLog?'kong':null);
  else if(['confirmation','discard_confirmed_by_next_hand'].includes(e.kind)){
   if(this.waitPlan||e.action?.startsWith('LIZHI '))this.confirmedDiscard(e.action);
  }else if(e.kind==='win_confirmation')return;
  else if(e.kind==='auto_win_enable_sent')this.line('自动和牌：开启操作已发送',false,'auto-toggle');
  else if(e.kind==='auto_win_confirmed')this.line('自动和牌：已确认开启',false,'auto-toggle');
  else if(e.kind==='auto_win_waiting_settlement')return;
  else if(e.kind==='auto_win_hand_corrected'){this.handRef=this.line(`强制重识手牌已纠偏：${tiles(e.previous)} → ${tiles(e.current)}，恢复正常决策`,true);}
  else if(e.kind==='auto_win_idle_until_next_round')return;
  else if(e.kind==='auto_kita_enable_sent')this.line('自动拔北：开启操作已发送',false,'auto-toggle');
  else if(e.kind==='auto_kita_confirmed')this.line('自动拔北：已确认开启',false,'auto-toggle');
  else if(e.kind==='auto_kita_fallback_click')this.line('自动拔北超时未生效，已回退手动点击拔北按钮',true);
  else if(e.kind==='dama_north_tsumo_click'){this.printButtonNotice(true);this.line('默听摸北检测到自摸按钮，已直接点击自摸和牌（跳过决策程序）',true);}
  else if(e.kind==='dama_north_kita_click'){this.printButtonNotice(true);this.line('默听摸北不会自动拔北，已直接点击拔北按钮（跳过决策程序）',true);}
  else if(e.kind==='discard_prompt_dismissed')this.line('操作提示仍在：已点击过，等待提示关闭');
  else if(e.kind==='unconfirmed_prompt_timeout_pass')this.line(`按钮持续 ${(e.waitedMs/1000).toFixed(1)} 秒仍未确认触发牌，已自动跳过（过）兜底`,true,'recovery');
  else if(e.kind==='blocked_call_timeout_pass')this.line(`鸣牌窗口持续阻塞 ${(e.waitedMs/1000).toFixed(1)} 秒，已自动点击过（PASS）兜底`,true,'recovery');
  else if(e.kind==='blocked_discard_timeout_tsumogiri')this.line(`弃牌窗口持续阻塞 ${(e.waitedMs/1000).toFixed(1)} 秒，已自动摸切${e.tile?' '+tileName(e.tile):''}兜底`,true,'recovery');
  else if(['input_rejected_before_down','input_outcome_unconfirmed'].includes(e.kind))this.line((e.kind==='input_rejected_before_down'?'动作未发送：':'动作执行结果未确认：')+this.cited(this.actionTime(e,'discard'))+' '+actionName(e.action)+'；'+e.reason,true);
  else if(e.kind==='verified_unchanged_discard_retry')this.line(`新画面仍显示原手牌，已重试出牌：${e.decisionId?this.cited(this.actionTime(e,'discard'))+' ':''}${actionName(e.action)}`);
  else if(e.kind==='verified_unchanged_riichi_retry')this.line('动作未执行，已重试：'+actionName(e.action));
  else if(e.kind==='verified_unchanged_pass_retry')this.line('跳过未执行，已重试（第'+e.retryCount+'次）');
  // Transient recognition transitions belong in events.jsonl, not gameplay output.
  else if(e.kind==='evidence_blocked')this.line('持续未推进：'+({
   'Declarations disagree with paid deposits':'供托变化与已记录的立直付款不一致',
   'Opening prefix incomplete':'开局牌河或副露区域未读全',
   'Not an own first draw':'首巡摸牌与已记录的动作、牌山数不一致',
   'Incomplete river':'牌河识别不完整',
   'Incomplete own river':'本方牌河识别不完整',
   'Incomplete or changed river':'牌河识别不完整或与已记录的弃牌不一致',
   'Not an opening reaction':'首巡弃牌、操作按钮与牌山数尚未一致'
  }[e.reason]??e.reason));
  else if(e.kind==='missing_riichi_offer')this.line('手牌可立直，尚未识别立直按钮，重新采集');
  else if(e.kind==='evidence_wait'||e.kind==='evidence_recovered')return;
  else if(e.kind==='recoverable_runtime_wait')this.unique('runtimeWait',e.reason.startsWith('Frozen game image')?'游戏画面连续60秒无变化，已暂停识别和点击，每秒检查画面恢复':`正在自动恢复采集和窗口状态：${e.reason}`);
  else if(e.kind==='default_action_replacement')this.handRef=this.line('请求动作已被替代：'+this.cited(this.actionTime(e,'discard'))+' '+actionName(e.requested)+' → '+actionName(e.actual),true);
  else if(e.kind==='action_degraded_no_button'){
   const target=e.actual==='AUTO_WIN'?'开启自动和牌':e.actual==='AUTO_KITA'?'开启自动拔北':actionName(e.actual);
   const time=this.line(`未识别到目标按钮，已退化执行：${actionName(e.requested)} → ${target}${e.reason?'（'+e.reason+'）':''}`,true);
   if(e.actual?.startsWith('PLAY ')){this.handRef=time;this.waitPlan=this.waitPlan?{...this.waitPlan,action:e.actual}:null;}
  }
  else if(e.kind==='manual_own_action'){
   this.waitPlan=null;
   const fmt=part=>{const m=/^(.*?)\s+(×\d+)$/.exec(part.trim());return m?actionName(m[1])+m[2]:actionName(part);};
   const label=String(e.action??'').split(' → ').map(fmt).join(' → ');
   this.handRef=this.line(`检测到手动操作：${label}，已增量衔接`,true);
  }
  else if(e.kind==='kita_discard_observed')this.line('已确认拔北，补摸 '+(e.draws?.length?e.draws.map(t=>tileName(t)).join('、')+(e.orderKnown===false?'（先后未确认）':''):tileName(e.draw))+'，'+actionName(e.action),true);
  else if(e.kind==='observed_own_kita_discard'){
   this.waitPlan=null;
   this.handRef=this.line('纠正：'+this.cited(this.actionTime(e,'discard'))+' '+actionName(e.requested)+'未按请求执行；实际拔北，补牌 '+(e.draws?.length?e.draws.map(t=>tileName(t)).join('、')+(e.orderKnown===false?'（先后未确认）':''):tileName(e.draw))+'，'+actionName(e.actual),true);
  }
  else if(e.kind==='observed_discard_corrected'){
   const a=e.previous.split(' '),b=e.state.split(' '),key=a[1]+':'+e.slot;
   const queued=this.pendingDiscardModes?.find(p=>p.index===e.slot&&p.event.state===e.previous);
   this.callWaitNotices.delete(key);
   if(queued){this.pendingDiscardModes=this.pendingDiscardModes.filter(p=>p!==queued);this.discardLine(queued.event,queued.index);}
   const ref=this.discardRefs.get(key),original=ref?.state===e.previous?ref.time:null;
   const time=this.line((e.historical?'已纠正弃牌：':'已纠正最近弃牌：')+this.cited(original)+' '+honors[Number(a[1])+1]+'家牌河第'+(e.slot+1)+'张 '+actionName(a.slice(2).join(' '))+' → '+actionName(b.slice(2).join(' ')),true);
   this.discardRefs.set(key,{time,state:e.state});
  }
  else if(e.kind==='call_combination_corrected')this.line('鸣牌组合已纠正：'+this.cited(this.actionTime(e,'call'))+' '+actionName(e.expected.split(' ').slice(0,4).join(' '))+' → '+actionName(e.actual)+'；旧弃牌结果已作废',true);
  else if(e.kind==='unexecuted_call_closed'){this.waitPlan=null;
   const [kind,tile]=e.action.split(' ');
   this.line(`鸣牌未执行：${actions[kind]}${tileName(tile)}`+(e.decisionId?'（原决策 '+this.cited(this.actionTime(e,'call'))+'）':''));
  }
  else if(e.kind==='abnormal_match_end'){
   this.waitPlan=null;
  }
  else if(e.kind==='round_boundary'&&e.abnormal){
   this.waitPlan=null;
   if(e.sameRoundReset)this.line('检测到同局重开/途中流局，切换至新一局',true);
  }
  else if(e.kind==='stale_action_recovery')this.line(`旧操作确认已失效，接管当前回合：${e.reason}`);
  else if(['estimated_history','transaction_snapshot_recovery','initial_snapshot_recovery'].includes(e.kind)){
   this.line('已重建估计局面；原因：'+(e.reason??'从当前画面建立接续历史'));
  }
  else if(e.kind==='local_history_repair'&&e.reordered)this.line('已修复局面历史顺序；原因：'+e.reason);
  else if(e.kind==='unresolved')this.line(`尚未确认：${e.reason??e.status??'需要核对局面'}`);
  if(['input','staged_input','input_rejected_before_down','input_outcome_unconfirmed','verified_unchanged_discard_retry'].includes(e.kind))this.flushBudgetNotice();
 }
 flushKongs(){
  for(const e of this.displayKongs??[])this.line(eventName(e)+'；新增宝牌指示牌未识别',true,'public');
  for(const e of this.displayDora??[])this.line(eventName(e),true);
  this.displayKongs=[];this.displayDora=[];
 }
 kongDoraLine(event){
  const r=this.scoreFrame?.round,key=JSON.stringify([r?.wind,r?.hand_number?.value,r?.counters?.honba,r?.seat_identity?.seats]);
  if(this.kongDoraRound!==key){this.kongDoraRound=key;this.kongDisplayIds=new Set();this.displayKongs=[];this.displayDora=[];}
  if(event.state.startsWith('DORA '))this.displayDora.push(event);else{
   const id=event.state.split(' ').slice(0,4).join(' ');
   if(this.kongDisplayIds.has(id))return;this.kongDisplayIds.add(id);this.displayKongs.push(event);
  }
  while(this.displayKongs.length&&this.displayDora.length){
   const kong=this.displayKongs.shift(),dora=this.displayDora.shift();
   this.lastLine=null;this.line(`${eventName(kong)}；${eventName(dora)}`,false,'public');
  }
 }
}
