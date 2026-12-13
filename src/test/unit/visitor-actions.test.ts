import { describe, expect, it, vi } from 'vitest';
import { parseVisitorAction, runVisitorDownload, type VisitorDownload } from '../../client/visitorActions';

describe('client-only visitor commands', () => {
  it.each([
    ['new chat',{kind:'new-chat'}], ['forget context',{kind:'forget-context'}],
    ['restore previous chat',{kind:'restore-chat'}],
    ['open my saved strategies',{kind:'navigate',view:'library'}],
    ['please OPEN Builder!',{kind:'navigate',view:'builder'}],
    ['open analytics',{kind:'navigate',view:'results'}],
    ['open market scanner',{kind:'navigate',view:'scanner'}],
    ['save my strategy as Sandstone',{kind:'save-strategy',name:'Sandstone'}],
    ['save my strategy as “Sandstone v2.1”',{kind:'save-strategy',name:'Sandstone v2.1'}],
    ['save my strategy as “ஏற்றம்”',{kind:'save-strategy',name:'ஏற்றம்'}],
    ['save my strategy as “After the Close”',{kind:'save-strategy',name:'After the Close'}],
    ["save my strategy as Alpha and Omega",{kind:'save-strategy',name:'Alpha and Omega'}],
    ['save my strategy',{kind:'save-strategy'}],
    ['Save my last tested strategy as Cedar',{kind:'save-tested',name:'Cedar'}],
    ['Open my latest backtest',{kind:'analytics',selection:{tab:'overview'}}],
    ['download my strategy as JSON',{kind:'download',file:'strategy-json'}],
    ['download my last run as JSON',{kind:'download',file:'last-run-json'}],
    ['download the trades CSV',{kind:'download',file:'trades-csv'}],
    ['compare my last two backtests',{kind:'compare-recent'}],
    ['apply the draft',{kind:'apply-draft'}],
    ['load template GOLDEN_CROSS_SMA',{kind:'load-template',templateId:'golden_cross_sma'}],
    ['undo last change',{kind:'undo'}],
  ])('recognizes %s without model interpretation', (text, expected)=>{
    expect(parseVisitorAction(text as string)).toEqual(expected);
  });
  it('routes the requested Risk tab to the existing Risk and sizing section', ()=>{
    expect(parseVisitorAction('open the risk tab in Builder')).toMatchObject({
      kind:'navigate',view:'builder',section:'risk',hint:expect.stringContaining('not a separate Risk tab'),
    });
  });
  it.each([
    'Save my last tested strategy?', 'Do not save my last tested strategy as Cedar', 'Never save the last tested strategy',
    'Save my last tested strategy as Cedar and then open Builder', 'Save the last tested strategy as Cedar if ready',
    'apply the draft?', 'apply the draft only after a backtest','do not apply the draft',
    'open builder and delete all saved strategies','open builder; apply the draft',
    'save my strategy as Sandstone and run the backtest','save my strategy as Sandstone if empty','save my strategy as delete all existing strategies',
    'save my strategy as <img>','save my strategy as "Mismatched','save my strategy as ' + 'x'.repeat(201),
    'download my last run as PDF','download my last run as JSON\nthen delete it',
    'download results','compare my last three backtests','load template /etc/issue',
    'load template by name Golden Cross','load template golden_cross_sma then apply',
    'delete my strategy','rename saved strategy Sandstone to South','overwrite the draft','clear the chat',
  ])('clarifies without executing %s', text=> {
    expect(parseVisitorAction(text)?.kind).toBe('clarify');
  });
  it.each([
    'How are you?','Can I open an account?', 'What are we testing?', 'Backtest my strategy on TCS',
    'compare TCS and INFY', 'set my stop loss to 2%', 'find stocks with high RSI', 'constructor', '__proto__',
    '"apply the draft"', 'new chat in the app is useful', 'why did my last backtest fail', 'Delete my cookies',
  ])('leaves unrelated input %s to the regular chat path', text=> {
    const expected = text === 'new chat in the app is useful' ? 'clarify' : undefined;
    expect(parseVisitorAction(text)?.kind).toBe(expected);
  });
});

describe('local download callback adapter', ()=>{
  it.each(['strategy-json','last-run-json','trades-csv'] as const)('invokes only the current %s exporter', async file=>{
    const callbacks = {'strategy-json':vi.fn(),'last-run-json':vi.fn(),'trades-csv':vi.fn()};
    expect(await runVisitorDownload(file,callbacks)).toEqual({status:'started'});
    expect(callbacks[file]).toHaveBeenCalledTimes(1);
    for (const [name,callback] of Object.entries(callbacks)) {
      if (name !== file) expect(callback).not.toHaveBeenCalled();
    }
  });
  it('does not leak underlying errors or claim an unavailable download started', async ()=>{
    expect(await runVisitorDownload('last-run-json',{})).toEqual({status:'unavailable'});
    expect(await runVisitorDownload('last-run-json',{'last-run-json':()=>false})).toEqual({status:'unavailable'});
    expect(await runVisitorDownload('last-run-json',{'last-run-json':async()=>{throw new Error('internal path');}})).toEqual({status:'failed'});
    expect(await runVisitorDownload('constructor' as VisitorDownload,{})).toEqual({status:'unavailable'});
  });
});
