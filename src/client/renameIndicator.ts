import {legacyOutputNames, RESERVED_SERIES} from '../shared/strategy/registry';
import type {RuleNode, StrategyAST} from '../shared/strategy/types';

type Change = {ok:false;error:string}|{ok:true;patch:Pick<StrategyAST,'indicators'|'rules'>};

/** Map only the exact old outputs of this one indicator. Both bare IDs and named
 * outputs may refer to the same series, so preserve their suffix verbatim. */
export function renameIndicator(strategy:StrategyAST, index:number, id:string):Change {
  const old=strategy.indicators[index];
  if(!old || !/^[A-Za-z][A-Za-z0-9_]*$/.test(id))
    return {ok:false,error:'Start the ID with a letter. Use letters, numbers or _.'};
  const taken=new Set<string>(RESERVED_SERIES);
  strategy.indicators.forEach((indicator,i)=>{
    if(i!==index)for(const name of Object.keys(legacyOutputNames(indicator)))taken.add(name);
  });
  const next={...old,id};
  const aliases=Object.keys(legacyOutputNames(old));
  if(aliases.some(name=>taken.has(name)) || Object.keys(legacyOutputNames(next)).some(name=>taken.has(name)))
    return {ok:false,error:'This ID or one of its outputs is already in use. Choose another.'};
  const rewrite=(name:string)=>aliases.includes(name)?id+name.slice(old.id.length):name;
  const remap=(r:RuleNode):RuleNode=>({
    ...r,
    leftIndicator:r.leftValue===undefined?rewrite(r.leftIndicator):r.leftIndicator,
    ...(r.rightIndicator?{rightIndicator:rewrite(r.rightIndicator)}:{}),
  });
  return {ok:true,patch:{
    indicators:strategy.indicators.map((ind,i)=>i===index?next:ind),
    rules:{entry:strategy.rules.entry.map(remap),exit:strategy.rules.exit.map(remap)},
  }};
}
