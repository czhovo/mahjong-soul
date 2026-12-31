import {
 searchSummary as existingSearchSummary,
 displayEvalCount,
 computeSearchHealth,
 startupAnomalySuffix,
} from './sanma-telemetry.mjs';
export {displayEvalCount,computeSearchHealth,startupAnomalySuffix};
// Preserve the engine's own termination reason and logical evaluation count.
export function parseDecisionTelemetry(stderr,response){
 let result=null;
 for(const line of String(stderr??'').split(/\r?\n/)){
  try{const item=JSON.parse(line);if(item.type==='decision_telemetry'&&item.response===response)result=item;}catch{}
 }
 return result;
}
function drawMaskCount(mask){
 if(!Number.isSafeInteger(mask)||mask<0||mask>=2**34)return null;
 return mask.toString(2).replaceAll('0','').length;
}
function layerCount(t,kind,count){
 const {completed,target}=count;
 const plain=`${completed}/${target}`;
 if(!Number.isSafeInteger(completed)||completed>=target||!Array.isArray(t.parallel?.layers))return plain;
 const layer=t.parallel.layers.findLast(l=>l?.[`shared_${kind}_policy`]?.[`target_${kind}_depth`]===completed+1);
 if(!layer||layer.committed!==false)return plain;
 const m=layer[`shared_${kind}_policy`];
 if(m?.policy_published_at_exit!==true)return plain;
 let done=0,total=0;
 if(kind==='progress'){
  if(!Array.isArray(m.required_units)||!Array.isArray(m.coverage_units))return plain;
  const typed=m.required_units.filter(x=>/^(own|offer):/.test(x));
  const required=new Set(typed.length?typed:m.required_units);
  total=required.size;done=new Set(m.coverage_units.filter(x=>required.has(x))).size;
 }else{
  total=drawMaskCount(m.required_draw_mask);
  if(total===null||!Number.isSafeInteger(m.coverage_mask)||m.coverage_mask<0||m.coverage_mask>=2**34)return plain;
  const bits=x=>x.toString(2).replaceAll('0','').length;
  done=bits(BigInt(m.coverage_mask)&BigInt(m.required_draw_mask));
 }
 if(!total||!done)return plain;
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
 if(process.env.MAJSOUL_CONTROLLER_GAME==='sanma'||/^tingyuan-/.test(t?.version??''))return existingSearchSummary(t,response,{includeStartupAnomalies});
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
 const layers=valid?`，${layerCount(t,'progress',counts[0])}，${layerCount(t,'shape',counts[1])}`:'';
 const anomaly=includeStartupAnomalies?startupAnomalySuffix(t):'';
 const evalCount=displayEvalCount(t);
 return `（${reason} ${evalCount!==null?evalCount:'未知'}${layers}${anomaly}）`;
}
