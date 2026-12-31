// Preserve the engine's own termination reason and logical evaluation count.
export function parseDecisionTelemetry(stderr,response){
 let result=null;
 for(const line of String(stderr??'').split(/\r?\n/)){
  try{const item=JSON.parse(line);if(item.type==='decision_telemetry'&&item.response===response)result=item;}catch{}
 }
 return result;
}
export function displayEvalCount(t){
 for(const v of [t?.main_eval_calls,t?.eval_calls,t?.nodes]){
  if(Number.isSafeInteger(v)&&v>=0)return v;
 }
 return null;
}
export function computeSearchHealth(t){
 if(!t||typeof t!=='object')return {cpuRealization:null,effectiveParallelism:null,nonSearchOverheadSeconds:null};
 const parallel=t.parallel;
 const wallSum=Number.isFinite(parallel?.thread_search_wall_sum)&&parallel.thread_search_wall_sum>0?parallel.thread_search_wall_sum:null;
 let cpuRealization=Number.isFinite(t.cpu_realization)&&t.cpu_realization>=0?t.cpu_realization:null;
 if(cpuRealization===null&&wallSum!==null&&Array.isArray(parallel?.workers)){
  let cpuSum=0,valid=0;
  for(const w of parallel.workers){
   if(w&&w.used!==false&&Number.isFinite(w.cpu_seconds)&&w.cpu_seconds>=0){cpuSum+=w.cpu_seconds;valid++;}
  }
  if(valid>0)cpuRealization=cpuSum/wallSum;
 }
 let effectiveParallelism=Number.isFinite(t.effective_parallelism)&&t.effective_parallelism>=0?t.effective_parallelism:null;
 if(effectiveParallelism===null&&wallSum!==null&&Number.isFinite(t.search_seconds)&&t.search_seconds>0){
  effectiveParallelism=wallSum/t.search_seconds;
 }
 let nonSearchOverheadSeconds=Number.isFinite(t.non_search_overhead_seconds)&&t.non_search_overhead_seconds>=0?t.non_search_overhead_seconds:null;
 if(nonSearchOverheadSeconds===null&&Number.isFinite(t.decision_seconds)&&Number.isFinite(t.search_seconds)){
  nonSearchOverheadSeconds=Math.max(0,t.decision_seconds-t.search_seconds);
 }
 return {cpuRealization,effectiveParallelism,nonSearchOverheadSeconds};
}
export function startupAnomalySuffix(t){
 const {cpuRealization,nonSearchOverheadSeconds}=computeSearchHealth(t);
 const parts=[];
 if(cpuRealization!==null&&cpuRealization<0.85)parts.push(`CPU受限 ${Math.round(cpuRealization*100)}%`);
 if(nonSearchOverheadSeconds!==null&&nonSearchOverheadSeconds>0.3)parts.push(`非搜索阻塞 ${nonSearchOverheadSeconds.toFixed(2)}s`);
 return parts.length?`，${parts.join('，')}`:'';
}
function drawMaskCount(mask){
 if(!Number.isSafeInteger(mask)||mask<0||mask>=2**34)return null;
 return mask.toString(2).replaceAll('0','').length;
}
function layerLabel(t,kind,count){
 const {completed,target}=count;
 const plain=`${completed}/${target}`;
 if(completed===target||!Array.isArray(t.parallel?.layers))return plain;
 const layer=t.parallel.layers.findLast(l=>l?.[`shared_${kind}_policy`]?.[`target_${kind}_depth`]===completed+1);
 if(!layer||layer.committed!==false)return plain;
 const m=layer[`shared_${kind}_policy`];
 if(m?.policy_published_at_exit!==true)return plain;
 let done,total;
 if(kind==='progress'){
  if(!Array.isArray(m.required_units)||!Array.isArray(m.coverage_units))return plain;
  const typed=m.required_units.filter(x=>/^(own|offer):/.test(x));
  const draws=new Set(typed.length?typed:m.required_units);
  total=draws.size;done=new Set(m.coverage_units.filter(x=>draws.has(x))).size;
 }else{
  total=drawMaskCount(m.required_draw_mask);
  const rawDone=drawMaskCount(m.coverage_mask);
  if(total===null||rawDone===null||(BigInt(m.coverage_mask)&~BigInt(m.required_draw_mask))!==0n)return plain;
  done=rawDone;
 }
 if(!total||!done)return plain;
 // Complete event coverage can precede final reduction. Only the engine
 // increments the integer part when the entire layer commits.
 const hundredths=Math.max(1,Math.min(99,Math.round(100*done/total)));
 return `${completed}.${String(hundredths).padStart(2,'0')}/${target}`;
}
function isPolicyFilteredPass(t,response){
 if(!t||response?.trim()!=='PASS')return false;
 const r=t.exit_reason??'';
 if(['completed_search','time_limit','deadline_fallback','memory_limit','out_of_memory','memory_exhausted'].includes(r)||t.stop_flags?.time_limit)return false;
 if(/bad_alloc|out of memory/i.test([t.exception,t.parallel_error].filter(Boolean).join(' ')))return false;
 if(t.search_executed===false)return true;
 const count=displayEvalCount(t);
 return (count===0||count===null)&&/filtered.*call|no_eligible_call|no_legal_call|forced_pass|policy_pass/i.test(r);
}
export function searchSummary(t,response,{includeStartupAnomalies=false}={}){
 if(isPolicyFilteredPass(t,response))return '（PASS by policy）';
 let reason='其他';
 if(t){
  const r=t.exit_reason;
  if(r==='completed_search')reason='搜索完成';
  else if(r==='time_limit'||r==='deadline_fallback'||t.stop_flags?.time_limit)reason='时间用尽';
  else if(['memory_limit','out_of_memory','memory_exhausted'].includes(r)||/bad_alloc|out of memory/i.test([t.exception,t.parallel_error].filter(Boolean).join(' ')))reason='内存用尽';
  else if(r==='kita_wins_joint_candidate_comparison'&&t.search_executed===true)reason='搜索完成';
 }
 const counts=[t?.layer_completion?.progress,t?.layer_completion?.shape];
 const valid=counts.every(x=>x&&Number.isSafeInteger(x.completed)&&Number.isSafeInteger(x.target)&&x.completed>=0&&x.completed<=x.target);
 const layers=valid?`，${layerLabel(t,'progress',counts[0])}，${layerLabel(t,'shape',counts[1])}`:'';
 const anomaly=includeStartupAnomalies?startupAnomalySuffix(t):'';
 const evalCount=displayEvalCount(t);
 return `（${reason} ${evalCount!==null?evalCount:'未知'}节点${layers}${anomaly}）`;
}
