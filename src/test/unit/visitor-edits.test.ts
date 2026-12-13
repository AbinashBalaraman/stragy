import { describe, expect, it } from 'vitest';
import { visitorEdit } from '../../client/visitorEdits';
import { parseStrategy } from '../../client/workspace';
import { STRATEGY_TEMPLATES } from '../../shared/strategy/templates';
import type { StrategyAST, SymbolMeta } from '../../shared/strategy/types';

const symbol=(id:number,ticker:string,name:string,exchange:'NSE'|'BSE'='NSE'):SymbolMeta=>({
  id,ticker,name,exchange,sector:'Test fixture',currentPrice:0,changePercent:0,
});
const tcs=symbol(21,'TCS','Tata Consultancy Services');
const bseTcs=symbol(22,'TCS','Tata Consultancy Services (BSE)','BSE');
const only=[tcs,symbol(61,'TCSX','TCSX Demo')];
const base=parseStrategy(STRATEGY_TEMPLATES[0].strategy);

function proposal(input:string,strategy=base,symbols:readonly SymbolMeta[]=only) {
  const result=visitorEdit(input,strategy,symbols);
  if(!result||!('next'in result))throw new Error('Expected a validated visitor edit proposal.');
  return result;
}
const message=(input:string,strategy=base,symbols:readonly SymbolMeta[]=only)=>{
  const result=visitorEdit(input,strategy,symbols);
  return result&&'clarify'in result?result.clarify:null;
};

describe('explicit local Builder visitor edits',()=>{
  it('renames only the current draft with exact text and treats the result as detached',()=>{
    const source=structuredClone(base);
    const prepared=proposal('Please rename my current strategy to “Morning & Evening!”',source);
    expect(prepared.next).toEqual({...source,name:'Morning & Evening!'});
    expect(prepared.next).not.toBe(source);
    expect(prepared.next.rules).not.toBe(source.rules);
    expect(source).toEqual(base);
    expect(prepared.summary).toContain('Rename the Builder draft');
  });
  it('keeps case/place punctuation at the user’s request and handles ordinary polite phrasing',()=>{
    expect(proposal('Could you set the strategy name to Chennai Trend Lab?').next.name).toBe('Chennai Trend Lab');
    expect(proposal('Change my draft name to “And Hold: Morning”').next.name).toBe('And Hold: Morning');
    expect(proposal('Set Builder strategy name to தமிழ்').next.name).toBe('தமிழ்');
  });
  it.each(['Rename my strategy to Morning and run it','Rename my strategy to Alpha; set fees to 10',
    'Rename my strategy to "Alpha" and rename it to "Beta"','Rename my strategy to ""','Rename my strategy to '+('A'.repeat(201))])('does not stage an invalid or multi-action name: %s', input=>{
    expect(message(input)).toBeTruthy();
  });
  it.each([['Set slippage to 4 basis points',4],['Change the slippage to 1.5 bps per fill',1.5],['Set slippage to 0 bps',0]] as const)(
    'sets only the quoted slippage basis-points field: %s', (input,amount)=>{
      expect(proposal(input).next).toEqual({...base,costs:{...base.costs,slippageBps:amount}});
    });
  it.each(['Set slippage to 101 bps','Set slippage to -1 basis point','Set slippage to 1%','Set slippage to 4 bps and run it',
    'Set slippage to 4','Set fees to ₹4'])('asks for precise cost units or rejects mixed commands: %s',input=>{
     expect(message(input)).toBeTruthy();
  });
  it.each([['Set brokerage to ₹10 per fill',10],['Set flat brokerage to 17.50 INR',17.5],['Set brokerage per fill to 50',50]] as const)(
    'updates only the named flat fee: %s',(input,amount)=>{
      expect(proposal(input).next).toEqual({...base,costs:{...base.costs,brokerageFlat:amount}});
    });
  it('allows only an explicit illustrative tax toggle with honest wording',()=>{
    const source={...base,costs:{...base.costs,applyIndianTaxes:false}};
    const enabled=proposal('Include illustrative, unverified Indian cash-fee rates',source);
    expect(enabled.next).toEqual({...source,costs:{...source.costs,applyIndianTaxes:true}});
    expect(enabled.summary).toContain('unverified');
    expect(proposal('Disable Indian taxes',enabled.next).next.costs.applyIndianTaxes).toBe(false);
    expect(message('Set brokerage to 25')).toMatch(/INR per fill/);
    expect(message('Set brokerage to ₹-5')).toMatch(/INR per fill/);
  });
  it.each(['Add RSI(14)','Add a 14-period RSI indicator','Add RSI with period 14','Add an RSI indicator with a period of 14 to the Builder'])(
    'adds one explicit RSI and leaves entry and exit rules unchanged: %s',input=>{
      const result=proposal(input);
      expect(result.next.indicators.at(-1)).toEqual({id:'rsi14',type:'RSI',params:{period:14}});
      expect(result.next.rules).toEqual(base.rules);
      expect(result.next.indicators.slice(0,-1)).toEqual(base.indicators);
    });
  it('avoids duplicate IDs and does not guess period or a rule',()=>{
    const occupied=parseStrategy({...base,indicators:[...base.indicators,{id:'rsi14',type:'SMA',params:{period:7}}]});
    expect(proposal('Add RSI(14)',occupied).next.indicators.at(-1)?.id).toBe('rsi14_2');
    const hasRsi=proposal('Add RSI(14)').next;
    for(const input of ['Add RSI','Add RSI(253)','Add RSI(0)','Add RSI(14) and replace my first entry rule'])
      expect(message(input)).toBeTruthy();
    expect(message('Add RSI(14)',hasRsi)).toMatch(/already has/);
  });
  it('picks exact ticker or exact full company name and drops only the prior instrument description',()=>{
    const source=parseStrategy({...base,universe:{...base.universe,ticker:'RELIANCE'}});
    for(const input of ['Change my strategy symbol to TCS','Use Tata Consultancy Services in the Builder','Switch the Builder to #21']){
      const result=proposal(input,source);
      expect(result.next).toEqual({...source,universe:{symbolId:tcs.id,instrumentId:'legacy:21',ticker:'TCS',timeframe:'1D'}});
    }
  });
  it('preserves exact catalog name punctuation and permits sentence punctuation after a ticker',()=>{
    const dot=symbol(42,'DOT','Example Manufacturing Ltd.');
    const noDot=symbol(43,'BARE','Example Manufacturing Ltd');
    expect(proposal('Set instrument to Example Manufacturing Ltd.',base,[noDot,dot]).next.universe.symbolId).toBe(42);
    expect(proposal('Set instrument to Example Manufacturing Ltd',base,[noDot,dot]).next.universe.symbolId).toBe(43);
    expect(proposal('Switch the Builder to TCS.',base).next.universe.symbolId).toBe(21);
  });
  it('requires singleton catalog identity and offers exact exchange qualification on ambiguity',()=>{
    expect(message('Set the instrument to TCS', base, [tcs,bseTcs])).toMatch(/More than one/);
    expect(proposal('Set the instrument to BSE:TCS', base, [tcs,bseTcs]).next.universe.symbolId).toBe(22);
    expect(message('Set the instrument to T',base)).toMatch(/No exact/);
    expect(message('Set the instrument to TCS and TCSX',base)).toMatch(/No exact|Give one/);
    expect(message('Set the instrument to TCS',base,[])).toMatch(/No exact/);
  });
  it('validates the entire resulting AST, not only the requested field',()=>{
    const invalid={...base,rules:{...base.rules,entry:[]}} as StrategyAST;
    expect(message('Rename the strategy to New name',invalid)).toMatch(/valid daily strategy/);
    expect(message('Set slippage to 4 basis points',invalid)).toMatch(/valid daily strategy/);
  });
  it.each(['Set stop loss to 2.75%','Use a stop loss of 2% in the Builder','Change take profit to 8%', 'Switch to TCS',
    'Should I rename my strategy to Morning?', 'What is RSI(14)?','Find stocks with RSI above 55','Open the Strategy Builder','Backtest my strategy on TCS',
    'Show my fees','Load the RSI template','Could I set brokerage to ₹10?','Use delivery in the Builder'])('leaves the existing research and other routes untouched: %s',input=>{
    expect(visitorEdit(input,base,only)).toBeNull();
  });
});
