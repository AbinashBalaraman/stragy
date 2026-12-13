import React from 'react';
import { ArrowDownRight, ArrowUpRight, PencilLine, ShieldCheck, Eye } from 'lucide-react';
import type { StrategyAST } from '../../shared/strategy/types';
import { renderRuleInPlainLanguage } from '../../shared/strategy/renderPlainLanguage';

const showPercent = (value:number) => Number((100*value).toFixed(4))+'%';
const distance = (value:number,unit:string) => {
  switch(unit){
    case 'percent':return value+'%';
    case 'atr':return value+' × ATR';
    case 'rr':return value+' × stop distance';
    default:return value+' points';
  }
};

/** This is a dimensioned sketch of the draft's orders, never a mock price chart. */
function ExitMap({stop,target}:{stop:number;target:number}) {
  const pivot=12+296*stop/(stop+target);
  const multiple=target/stop;
  return <div className="exit-map">
    <div><span>Stop distance</span><span>Target distance</span></div>
    <div className="exit-readouts"><strong>−{stop}%</strong><strong>+{target}%</strong></div>
    <svg viewBox="0 0 320 34" width="100%" aria-hidden="true">
      {Array.from({length:33},(_,i)=><path key={i} d={'M'+(12+i*9.25)+' 13v'+(i%4===0?15:9)} stroke="#526076" />)}
      <path d={'M12 13H'+pivot} stroke="#ff906e" strokeWidth="6" strokeLinecap="round"/>
      <path d={'M'+pivot+' 13H308'} stroke="#60cfb6" strokeWidth="6" strokeLinecap="round"/>
      <path d={'M'+pivot+' 3v23'} stroke="white" strokeWidth="2"/>
      <circle cx={pivot} cy="13" r="4.5" stroke="#152437" strokeWidth="2" fill="white"/>
    </svg>
    <p>Target / stop <b>{multiple>=.01?Number(multiple.toFixed(2)):'<0.01'}×</b><span>Before gaps and costs</span></p>
  </div>;
}

export function DraftOverview({ strategy, valid, jump, ticker, capital }: {
  strategy:StrategyAST; valid:boolean; jump:(key:string)=>void; ticker?:string; capital?:number;
}) {
  const {risk,costs,rules,indicators}=strategy;
  const {stopLoss,takeProfit,trailingStop,positionSizing}=risk;
  const sizing=positionSizing.type==='fixedQty'?positionSizing.quantity+' units'
    :positionSizing.type==='fixedRisk'?showPercent(positionSizing.riskPerTrade??0)+' cash risk'
    :showPercent(positionSizing.fraction??0)+' of cash';
  const allocation=capital&&positionSizing.type==='fixedFraction'?capital*(positionSizing.fraction??0):undefined;
  const percentMap=stopLoss.type==='percent'&&takeProfit?.type==='percent';
  return <section className="draft-overview" aria-label="Strategy preview">
    <div className="preview-cover ink-surface">
      <div className="draft-preview-head">
        <h2><Eye size={17} aria-hidden/>Strategy preview</h2><span>{valid?'Draft':'Check inputs'}</span>
      </div>
      <p className="preview-ticker">{ticker??'Instrument #'+strategy.universe.symbolId} <span>· {strategy.universe.timeframe}</span></p>
      {valid&&percentMap&&takeProfit&&<ExitMap stop={stopLoss.value} target={takeProfit.value}/>}
    </div>
    {!valid?<p role="status">Resolve the highlighted inputs to see a reliable rule summary.</p>:<>
      {(['entry','exit'] as const).map(group=>
        <div className="draft-rule-block" key={group} data-rule={group}>
          <button type="button" onClick={()=>jump(group)}>
            {group==='entry'?<ArrowUpRight size={16} aria-hidden/>:<ArrowDownRight size={16} aria-hidden/>}
            <span className="sr-only">Edit </span>{group==='entry'?'Entry':'Exit'}
            {rules[group].length>1&&<span>All {rules[group].length} rules</span>}
            <PencilLine size={14} aria-hidden/>
          </button>
          {rules[group].length?<ul>{rules[group].map((rule,i)=>
            <li key={i}>{renderRuleInPlainLanguage(rule,indicators)}</li>
          )}</ul>:<p>No {group} conditions configured.</p>}
        </div>)}
      <div className="draft-risk">
        <button type="button" onClick={()=>jump('risk')} aria-label="Edit risk settings and sizing">
          <ShieldCheck size={16} aria-hidden/> Risk settings <PencilLine size={14} aria-hidden/>
        </button>
        <dl>
          {!percentMap&&<>
            <div><dt>Stop</dt><dd>{distance(stopLoss.value,stopLoss.type)}</dd></div>
            <div><dt>Target</dt><dd>{takeProfit?distance(takeProfit.value,takeProfit.type):'Off'}</dd></div>
          </>}
          <div><dt>Position size</dt><dd>{sizing}</dd></div>
          {allocation!==undefined&&<div><dt>On starting capital</dt><dd>₹{allocation.toLocaleString('en-IN',{maximumFractionDigits:2})}</dd></div>}
          <div><dt>Trailing stop</dt><dd>{trailingStop?distance(trailingStop.value,trailingStop.type):'Off'}</dd></div>
          <div><dt>Drawdown cutoff</dt><dd>{risk.maxDrawdownCutoff==null?'Off':risk.maxDrawdownCutoff+'%'}</dd></div>
        </dl>
      </div>
      <button type="button" className="draft-costs" onClick={()=>jump('costs')}><span className="sr-only">Edit cost assumptions. </span>
        <span>Per fill: ₹{costs.brokerageFlat} brokerage, {costs.slippageBps} bps slippage. {costs.applyIndianTaxes?'Illustrative taxes included.':'Taxes excluded.'}</span>
        <PencilLine size={14} aria-hidden/>
      </button>
    </>}
  </section>;
}
