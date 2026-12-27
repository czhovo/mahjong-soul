// Consume diagnostics from the same engine invocation that selected the action.
// The score is utility relative to its noten-draw reference, with heuristics;
// it is neither expected raw points nor a margin over the runner-up.
export function decisionMetrics(stderr,response,input,original=response){
 const [kind,tile]=response.trim().split(/\s+/);
 const matchesAction=action=>action===response.trim()||(['CHI','PENG'].includes(kind)&&response.trim().split(/\s+/).length===4&&typeof action==='string'&&action.startsWith(response.trim()+' '));
 const metrics={value:null,off:null,pRon:null,pWin:null,foldProbability:null,evasiveDefense:false,basis:'未听流局基准评分'};
 // Modern engines identify the final root action explicitly, after nested
 // kong searches, parallel layers and policy overrides. Use this authoritative
 // row instead of legacy heuristics intended for engines without final traces.
 let retained=null;
 for(const line of stderr.split(/\r?\n/)){
  let q;try{q=JSON.parse(line);}catch{continue;}
  if(q.retention_decision===true&&(q.final_action===original||original===response&&matchesAction(q.final_action)))retained=q;
 }
 if(retained){
  const rows=retained.candidates?.filter(c=>(original!==response||c.selected===true)&&matchesAction(c.action))??[];
  if(rows.length===1){
   const row=rows[0];
   metrics.policy=row.policy??null;
   metrics.value=Number.isFinite(row.score)?row.score:null;
   metrics.off=Number.isFinite(row.off)?row.off:null;
   metrics.pWin=probability(row.win);
   metrics.pRon=probability(row.current_p_ron);
   metrics.foldProbability=probability(row.fold_probability);
   const readShanten=c=>Number.isInteger(c?.sh)?c.sh:(Number.isInteger(c?.shanten)?c.shanten:null);
   const selW=metrics.pWin,selR=metrics.pRon,selSh=readShanten(row);
   if(selW!==null&&selR!==null&&Array.isArray(retained.candidates)){
    metrics.evasiveDefense=retained.candidates.some(c=>{
     const cw=probability(c?.win),cr=probability(c?.current_p_ron),csh=readShanten(c);
     return cr!==null&&cr>selR+0.005&&cw!==null&&((selSh!==null&&csh!==null&&csh<selSh&&cw>selW+0.005)||cw>=Math.max(selW*1.35,selW+0.008));
    });
   }
  }
  return metrics;
 }
 if(original!==response)return metrics;
 let off=null,winRow=null;
 let risk=null,final=null,layerWin=null,call=null,kan=null;
 const matches=c=>c.tile===tile&&(typeof c.riichi!=='boolean'||c.riichi===(kind==='LIZHI'));
 const readDiscard=c=>{
  if(Number.isFinite(c.score))final=c.score;
  if(Number.isFinite(c.off))off=c.off;
  if(probability(c.p_ron)!==null)risk=c.p_ron;
  if(probability(c.win)!==null)layerWin=c.win;
 };
 for(const line of stderr.split(/\r?\n/)){
  let q;try{q=JSON.parse(line);}catch{continue;}
  if(q.match_context){risk=null;final=null;off=null;winRow=null;layerWin=null;}
  if(Number.isFinite(q.selected_value)&&Number.isInteger(q.fair_call_choice))call=q;
  if(q.kan===kind&&q.tile===tile&&Number.isFinite(q.value)&&q.candidate_status!=='filtered')kan=q;
  if(q.decision_probabilities==='discard'&&Array.isArray(q.candidates)){
   winRow=q.candidates.find(c=>c.tile===tile&&c.selected===true&&c.riichi===(kind==='LIZHI'))??null;
  }
  if(matches(q)&&Number.isFinite(q.depth)&&probability(q.p_ron)!==null)risk=q.p_ron;
  if(['PLAY','LIZHI'].includes(kind)){
   if(matches(q)&&Number.isFinite(q.score))readDiscard(q);
   if(Array.isArray(q.committed)&&('search_layer_complete' in q||q.adaptive_layer==='discard'||q.parallel_layer==='discard')){
    const c=q.committed.find(matches);if(c)readDiscard(c);
   }
  }
  // These records follow committed depth and optional-upgrade passes.
  if(q.tile===tile&&q.fold_option)final=q.selected?q.fold_score:q.attack_score;
  // A fold override changes offense without emitting the new off field.
  if(q.tile===tile&&q.fold_option&&q.selected&&!q.already_fold)off=null;
 }
 if(call&&['PASS','CHI','PENG'].includes(kind)){
  const c=call.all_candidates?.find(c=>c.index===call.fair_call_choice);
  // Older traces lacked action fields. New traces must match the selected
  // call and its follow-up discard, never a competing candidate's risk.
  if(c?.action&&(c.action!==kind||(kind!=='PASS'&&c.tile!==response.trim().split(/\s+/).at(-1))))return metrics;
  metrics.value=call.selected_value;
  readDiagnostics(metrics,c);
  return metrics;
 }
 if(kan!==null){metrics.value=kan.value;readDiagnostics(metrics,kan);return metrics;}
 if(!['PLAY','LIZHI'].includes(kind))return metrics;
 metrics.pWin=winRow?probability(winRow.win):probability(layerWin);
 metrics.pRon=probability(risk);
 metrics.value=Number.isFinite(final)?final:null;
 metrics.off=Number.isFinite(off)?off:null;
 return metrics;
}
function probability(value){return Number.isFinite(value)&&value>=0&&value<=1?value:null;}
function readDiagnostics(metrics,row){
 if(row?.policy)metrics.policy=row.policy;
 metrics.pWin=probability(row?.win);
 if(Number.isFinite(row?.off)&&(!row.off_status||row.off_status==='evaluated'))metrics.off=row.off;
 if(Number.isFinite(row?.p_ron)&&row.p_ron>=0&&row.p_ron<=1&&
    (!row.p_ron_status||['estimated','proxy'].includes(row.p_ron_status))){
  metrics.pRon=row.p_ron;
  metrics.pRonScope=row.p_ron_scope??null;
  metrics.pRonStatus=row.p_ron_status??null;
 }
}
const yakumanNames={kokushi:'国士无双',kokushi_13:'国士无双十三面',suuankou:'四暗刻',suuankou_tanki:'四暗刻单骑',daisangen:'大三元',shousuushii:'小四喜',daisuushii:'大四喜',tsuuiisou:'字一色',chinroutou:'清老头',ryuuiisou:'绿一色',chuuren:'九莲宝灯',junsei_chuuren:'纯正九莲宝灯',suukantsu:'四杠子'};
export function isDefenseRoute(m,telemetry){
 if(m?.policy==='nagashi')return false;
 const foldProb=probability(m?.foldProbability)??probability(telemetry?.selected_fold_probability);
 const pWin=Number.isFinite(m?.pWin)?m.pWin:null;
 return Boolean(
  m?.policy==='defense'||
  (foldProb!==null&&foldProb>0.50&&(pWin===null||pWin<0.002))||
  (foldProb!==null&&foldProb>0.50&&m?.evasiveDefense===true)||
  (telemetry?.selected_fold_on_miss===true&&(pWin===null||pWin<0.01))
 );
}
export function metricsText(m,telemetry){
 const parts=[];
 const delta=Number.isFinite(m?.valueDelta)?m.valueDelta:m?.offDelta;
 if(Number.isFinite(delta))parts.push(`预期价值提升：${delta>=0?'+':''}${delta.toFixed(1)}`);
 const pWin=Number.isFinite(m?.pWin)?m.pWin:null;
 if(m?.policy==='nagashi')parts.push('流局满贯路线');
 else if(isDefenseRoute(m,telemetry))parts.push('防守路线');
 else if(pWin!==null)parts.push(`和牌率：${(100*pWin).toFixed(2)}%`);
 if(Number.isFinite(m?.pRon))parts.push(`放铳率：${(100*m.pRon).toFixed(2)}%`);
 if(telemetry?.selected_yakuman_preference===true&&telemetry.selected_yakuman_names?.length)
  parts.push('役满机会：'+telemetry.selected_yakuman_names.map(name=>yakumanNames[name]??name).join('、'));
 return parts.join('；');
}

export const OPPONENT_KOKUSHI_NORTH_RON_THRESHOLD = 0.005;

// Parse rich hidden engine diagnostics from stderr (opponent tenpai probabilities,
// expected payouts, fold/noten references, candidate ukeire, forecast deal-in, etc.)
// for WebUI deep-thinking display without polluting terminal logs.
export function parseEngineInsights(stderr, response = '', original = response) {
  const opponents = {};
  const candidateUke = {};
  const kokushiSeats = {};
  let maxKokushiPursuit = null;
  let maxKokushiJointReady = null;
  let maxKokushiNorthRon = null;
  let foldReference = null;
  let notenDrawValue = null;
  let readyReward = null;
  let horizon = null;
  let opponentsRefReady = null;
  let selectedUke = null;
  let forecastDealIn = null;
  let winAfterRisk = null;
  let winCompletionUtility = null;
  let retained = null;

  const targetAction = String(response ?? '').trim();
  const [kind] = targetAction.split(/\s+/);
  const matchesAction = action => action === targetAction || (['CHI', 'PENG'].includes(kind) && targetAction.split(/\s+/).length === 4 && typeof action === 'string' && action.startsWith(targetAction + ' '));

  for (const line of String(stderr ?? '').split(/\r?\n/)) {
    if (!line || line[0] !== '{') continue;
    let q;
    try { q = JSON.parse(line); } catch { continue; }
    if (Number.isInteger(q.opponent_payout)) {
      const seat = q.opponent_payout;
      opponents[seat] = {
        seat,
        readyProb: probability(q.ready_probability),
        meanPoints: Number.isFinite(q.public_mean) ? Math.round(q.public_mean) : (Number.isFinite(q.distribution_mean) ? Math.round(q.distribution_mean) : null),
        expectedLoss: Number.isFinite(q.expected_loss_value) ? Math.round(q.expected_loss_value) : null,
        riichi: q.riichi === true,
      };
    }
    if (q.draw_value_breakdown === true) {
      if (Number.isFinite(q.fold_reference)) foldReference = Number(q.fold_reference.toFixed(1));
      if (Number.isFinite(q.noten_draw_value)) notenDrawValue = Number(q.noten_draw_value.toFixed(1));
      if (Number.isFinite(q.ready_reward)) readyReward = Number(q.ready_reward.toFixed(1));
      if (Number.isInteger(q.horizon)) horizon = q.horizon;
      if (Array.isArray(q.opponents_reference_ready)) {
        opponentsRefReady = q.opponents_reference_ready.map(v => probability(v));
      }
    }
    if (typeof q.action === 'string' && Number.isInteger(q.uke)) {
      candidateUke[q.action] = q.uke;
    }
    if (Number.isInteger(q.kokushi_model)) {
      const seat = q.kokushi_model;
      const pursuit = probability(q.pursuit);
      const jointReady = probability(q.joint_ready);
      const northRon = Array.isArray(q.ron_probability) ? probability(q.ron_probability[30]) : null;
      kokushiSeats[seat] = {seat, pursuit, jointReady, northRon};
      if (pursuit !== null && (maxKokushiPursuit === null || pursuit > maxKokushiPursuit)) maxKokushiPursuit = pursuit;
      if (jointReady !== null && (maxKokushiJointReady === null || jointReady > maxKokushiJointReady)) maxKokushiJointReady = jointReady;
      if (northRon !== null && (maxKokushiNorthRon === null || northRon > maxKokushiNorthRon)) maxKokushiNorthRon = northRon;
    }
    if (q.retention_decision === true && (q.final_action === original || (original === response && matchesAction(q.final_action)))) {
      retained = q;
    }
  }

  if (retained && Array.isArray(retained.candidates)) {
    for (const c of retained.candidates) {
      if (typeof c?.action === 'string' && Number.isInteger(c.uke)) {
        candidateUke[c.action] = c.uke;
      }
    }
    const sel = retained.candidates.find(c => (original !== response || c.selected === true) && matchesAction(c.action));
    if (sel) {
      if (Number.isInteger(sel.uke)) selectedUke = sel.uke;
      if (probability(sel.forecast_deal_in) !== null) forecastDealIn = sel.forecast_deal_in;
      if (probability(sel.win_after_current_risk) !== null) winAfterRisk = sel.win_after_current_risk;
      if (Number.isFinite(sel.win_completion_utility)) winCompletionUtility = Number(sel.win_completion_utility.toFixed(1));
    }
  }

  if (selectedUke === null && Number.isInteger(candidateUke[targetAction])) {
    selectedUke = candidateUke[targetAction];
  }

  return {
    opponents,
    opponentsRefReady,
    foldReference,
    notenDrawValue,
    readyReward,
    horizon,
    selectedUke,
    forecastDealIn,
    winAfterRisk,
    winCompletionUtility,
    candidateUke,
    opponentKokushi: {
      threat: maxKokushiNorthRon !== null && maxKokushiNorthRon >= OPPONENT_KOKUSHI_NORTH_RON_THRESHOLD,
      maxPursuit: maxKokushiPursuit,
      maxJointReady: maxKokushiJointReady,
      maxNorthRon: maxKokushiNorthRon,
      seats: kokushiSeats,
    },
  };
}
