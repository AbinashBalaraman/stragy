import { describe, expect, it } from 'vitest';
import { strategyWorkflow } from '../../client/strategyWorkflow';
import { visitorRuleEdit } from '../../client/visitorRules';
import { parseStrategy } from '../../client/workspace';
import { STRATEGY_TEMPLATES } from '../../shared/strategy/templates';
import type { SymbolMeta } from '../../shared/strategy/types';
import { validateStrategy } from '../../shared/strategy/schema';

const symbol = (id:number, ticker:string, exchange:SymbolMeta['exchange']='NSE'):SymbolMeta =>
  ({id,ticker,name:ticker,exchange,sector:'Fixture',currentPrice:0,changePercent:0});
const symbols = [symbol(11,'TCS'),symbol(220,'M&M'),symbol(17,'BAJAJ-AUTO')];
const base = parseStrategy(STRATEGY_TEMPLATES[0].strategy);
const request = 'Build a daily strategy on TCS with entry RSI(14) below 30, exit RSI(14) above 65, stop loss 2%';
function draft(input:string, prior?:typeof base) {
  const output = strategyWorkflow(input,prior ?? base,symbols,!!prior);
  if (!output || 'clarify' in output) throw new Error(output?.clarify ?? 'Not recognized');
  expect(validateStrategy(output.next).success).toBe(true);
  return output;
}
describe('review-only strategy compilation', () => {
  it('compiles every explicit field, without inheriting stale template exits, name or unrelated indicators', () => {
    const old = structuredClone(base);
    const {next,summary} = draft(request);
    expect(next.universe).toEqual({symbolId:11,instrumentId:'legacy:11',ticker:'TCS',timeframe:'1D'});
    expect(next.indicators).toEqual([{id:'rsi14',type:'RSI',params:{period:14}}]);
    expect(next.rules).toEqual({entry:[{leftIndicator:'rsi14',operator:'lt',rightValue:30}],exit:[{leftIndicator:'rsi14',operator:'gt',rightValue:65}]});
    expect(next.risk).toEqual({...base.risk,stopLoss:{type:'percent',value:2},trailingStop:null,takeProfit:null});
    expect(next.costs).toEqual(base.costs);
    expect(next.execution).toEqual(base.execution);
    expect(next.name).toContain('TCS');
    expect(summary).toContain('Builder sizing');
    expect(summary).toContain('No trailing stop');
    expect(next.id).toBeUndefined();
    expect(next.description).toBeUndefined();
    expect(base).toEqual(old);
    expect(next.costs).not.toBe(base.costs);
  });
  it('changes exactly the requested fields across four independent turns', () => {
    const a = draft(request).next;
    const b = draft('Change the exit to RSI(14) above 70',a).next;
    const c = draft('Change the stop loss to 1.5%',b).next;
    const d = draft('Modify the backtest entry threshold to 28',c).next;
    expect(b).toEqual({...a,rules:{entry:a.rules.entry, exit:[{...a.rules.exit[0],rightValue:70}]}});
    expect(c).toEqual({...b,risk:{...b.risk,stopLoss:{type:'percent',value:1.5}}});
    expect(d).toEqual({...c,rules:{entry:[{...c.rules.entry[0],rightValue:28}],exit:c.rules.exit}});
    expect(a.rules.exit[0].rightValue).toBe(65);
    expect(b.risk.stopLoss.value).toBe(2);
  });
  it('uses the registry for indicators and the same AND + lookback grammar as Builder',()=>{
    const a = draft('Create a strategy for NSE:M&M: buy when close crosses above EMA(20) and volume above VOLUME_SMA(20) and exit when close crosses below EMA(20) with a 2% stop loss and target 5%.').next;
    expect(a.universe.ticker).toBe('M&M');
    expect(a.rules.entry).toHaveLength(2);
    expect(a.rules.entry[0].operator).toBe('crossesAbove');
    expect(a.rules.exit[0].operator).toBe('crossesBelow');
    expect(a.indicators).toHaveLength(2);
    expect(a.risk.takeProfit).toEqual({type:'percent',value:5});
    expect(strategyWorkflow('Change entry to close above 99',a,symbols,true)).toHaveProperty('clarify');
    const b = visitorRuleEdit('Replace entry rule 2 with volume above volume_sma20 in any of the previous 3 bars',a);
    expect(b).toMatchObject({next:{rules:{entry:[a.rules.entry[0],{lookback:{bars:3,includeCurrent:false}}]}}});
  });
  it('resolves exact ticker and only one exchange on ambiguity',()=>{
    const both=[...symbols,symbol(122,'TCS','BSE')];
    expect(strategyWorkflow(request,base,both)).toHaveProperty('clarify');
    expect(strategyWorkflow(request.replace('TCS','NSE:TCS'),base,both)).toMatchObject({next:{universe:{symbolId:11}}});
    expect(strategyWorkflow(request,base,[...symbols,symbol(11,'OTHER')])).toHaveProperty('clarify');
    expect(draft(request.replace('TCS','BAJAJ-AUTO')).next.universe.ticker).toBe('BAJAJ-AUTO');
  });
  it.each([
    request.replace('daily','weekly'), request.replace('daily','5-minute'), 'Modify the backtest rules',
    'Do not '+request,request+' then save it', request+' or run it',request+' unless TCS has earnings',
    request.replace('TCS','TCSX'),request.replace('TCS','TCS and INFY'),request.replace('TCS','TCS on 15m'),
    request.replace('below 30','below -1'),request.replace('above 65','above 165'),request.replace('2%','2'),
    request.replace('14','253'),request.replace('14','0'),request.replace('below 30','above EMA(20)'),
    request.replace('above 65','above RSI(14)'),request.replace('2%','101%'),request+', stop loss 3%',
    request.replace('exit RSI(14) above 65, ',''),request.replace('stop loss 2%','target 4%'),
    request.replace('entry RSI(14) below 30, ',''),request.replace('exit RSI(14)','exit MACD'),
    'Create a strategy on TCS with a good return',request+' and place orders'
  ])('clarifies, never partially stages: %s',text=>{
    expect(strategyWorkflow(text,base,symbols)).toHaveProperty('clarify');
  });
  it('keeps metadata for the same verified instrument only and rejects conflicting mappings',()=>{
    const a=draft(request).next;
    a.universe.metadata={exchange:'NSE',assetClass:'EQUITY',quoteCurrency:'INR',tickSize:0.05,quantityStep:1,tradingTimezone:'Asia/Kolkata'};
    const same=strategyWorkflow(request,a,symbols);
    expect(same).toMatchObject({next:{universe:{metadata:a.universe.metadata}}});
    const other=strategyWorkflow(request.replace('TCS','M&M'),a,symbols);
    if (!other || 'clarify' in other) throw Error('Expected a proposal');
    expect(other.next.universe.metadata).toBeUndefined();
    a.universe.ticker='OTHER';
    expect(strategyWorkflow(request,a,symbols)).toHaveProperty('clarify');
  });
  it('preserves pending work on a second strategy or unsafe correction',()=>{
    const a=draft(request).next;
    for(const text of [request,'change the stop to 2% then run it','change the exit to 101','never change entry to 33'])
      expect(strategyWorkflow(text,a,symbols,true)).toHaveProperty('clarify');
  });
  it.each(['Set exit rule 1 to close > 123','Show my entry rules','Find top gainers today','Backtest this on TCS','Apply this draft','What is RSI?','/market Backtest the template'])('leaves existing route intact: %s',text=>{
    expect(strategyWorkflow(text,base,symbols)).toBeNull();
  });
});
