// @vitest-environment jsdom
import React from 'react';
import { JSDOM } from 'jsdom';
import { beforeEach,afterEach,expect,it,vi } from 'vitest';
import { cleanup,render,screen,waitFor,fireEvent } from '@testing-library/react';
import { validStrategy } from '../../server/ai/testFixtures';
import { appendJournal, journalItem, readJournal, JOURNAL_PREFIX, JOURNAL_LIMIT } from '../../client/researchJournal';
import { ResearchJournal } from '../../components/chat/ResearchJournal';

const day='2026-07-15',source='DETERMINISTIC_DEMO_V1',demo={mode:'demo',source,asOf:day};
const proposal={status:'draft',validatedCandidate:validStrategy({description:'sk-untrusted-value'}),prompt:'my message',rationale:'private reasoning'};
const chart={...demo,universe:'NIFTY_50',interval:'1W',window:20,latestThrough:day,status:'partial',
  coverage:{requested:50,evaluated:15},matches:[{ticker:'TCS',through:day,score:87.3,trace:[5]}],trace:[42],image:'data:image/png'};
const tool=(name:string,data:unknown,ev=demo)=>JSON.stringify({tool:name,status:'ok',data,evidence:ev});
const sim={ticker:'TCS',start:'2026-07-01',through:day,metrics:{totalReturnPercent:0,totalTrades:0,maxDrawdownPercent:0},backtestId:'run-88'};
const movers={...demo,universe:'NSE',coverage:{catalog:2000,evaluated:50},topGainers:[{ticker:'M&M',changePercent:1.2}],topLosers:[]};
let dom:JSDOM;
beforeEach(()=>{dom=new JSDOM('',{url:'https://test.invalid'});vi.stubGlobal('localStorage',dom.window.localStorage);});
afterEach(()=>{cleanup();dom.window.close();});
it('archives structured drafts, not prompts, credentials or informal fields',()=>{
  const draft=journalItem('proposal',proposal)!;
  expect(draft.strategy?.risk.stopLoss.value).toBe(2);
  expect(JSON.stringify(draft)).not.toMatch(/description|untrusted|prompt|rationale|my message/);
  expect(journalItem('proposal',{...proposal,validatedCandidate:validStrategy({name:'sk-123456789'})})).toBeUndefined();
});
it('keeps chart window, date and score but no image or trace',()=>{
  const entry=journalItem('chart',chart)!;
  expect(entry.title).toContain('1W');
  expect(entry.through).toBe(day);
  expect(entry.lines[0]).toContain('87.30');
  expect(JSON.stringify(entry)).not.toMatch(/trace|data:image/);
});
it('keeps exact scope and partial coverage, rejecting bad provenance',()=>{
  const row=journalItem('toolEvidence',tool('market_movers',movers))!;
  expect(row.detail).toContain('50/2000');
  expect(row.lines[0]).toContain('M&M');
  expect(journalItem('toolEvidence',tool('market_movers',movers,{...demo,mode:'real'}))).toBeUndefined();
  expect(journalItem('toolEvidence','{"status":"error"}')).toBeUndefined();
  expect(journalItem('toolEvidence','not-json')).toBeUndefined();
  expect(journalItem('toolEvidence',tool('market_status',{}))).toBeUndefined();
});
it('keeps historical data date distinct from journal save date',()=>{
  const row=journalItem('toolEvidence',tool('market_series',{...demo,matchedBars:2,instrument:{ticker:'TCS'},bars:[{date:day,close:111}]}))!;
  const saved=appendJournal(localStorage,row,crypto.randomUUID(),new Date('2026-12-13T00:30:00Z'));
  expect(saved.through).toBe(day);
  expect(saved.savedAt).toContain('2026-12-13');
});
it('keeps compact and full simulation references with zero closed trades',()=>{
  const full=journalItem('run',{...sim,provenance:demo,bars:[{date:sim.start},{date:day}],symbol:{ticker:'TCS'},strategy:validStrategy()})!;
  const small=journalItem('toolEvidence',tool('market_backtest',sim))!;
  expect(full.lines).toEqual(small.lines);
  expect(full.detail).toContain('0 simulated trades');
});
it('keeps scans, including valid no-match results but not wholly unavailable scans',()=>{
  const a={universe:'NIFTY_50',matched:0,requested:50};
  expect(journalItem('scan',{...a,mode:'demo',succeeded:49,sourceCoverage:{[source]:49},matches:[]})?.detail).toContain('0 matches');
  expect(journalItem('toolEvidence',tool('market_scan',{...a,evaluated:49,rows:[]}))?.detail).toContain('49/50');
  expect(journalItem('toolEvidence',tool('market_scan',{...a,evaluated:0,rows:[]}))).toBeUndefined();
});
it('never overwrites a collision, malformed record, other key or saturated journal',()=>{
  const item=journalItem('proposal',proposal)!;
  const id=crypto.randomUUID();
  localStorage.setItem('strategies','untouched');
  appendJournal(localStorage,item,id,new Date('2026-08-18'));
  appendJournal(localStorage,item,crypto.randomUUID(),new Date('2026-08-19'));
  expect(()=>appendJournal(localStorage,item,id)).toThrow();
  for(let i=2;i<JOURNAL_LIMIT;i++)localStorage.setItem(JOURNAL_PREFIX+i,'broken');
  expect(()=>appendJournal(localStorage,item)).toThrow();
  const {records,unreadable}=readJournal(localStorage);
  expect(records[1].id).toBe(id); expect(unreadable).toBe(JOURNAL_LIMIT-2);
  expect(localStorage.getItem('strategies')).toBe('untouched');
});
it('writes only once after presentation, remains searchable across remounts and does not run jobs',async()=>{
  const tree=render(<React.StrictMode><ResearchJournal enabled proposal={proposal}/></React.StrictMode>);
  expect(localStorage.length).toBe(0);
  await waitFor(()=>expect(localStorage.length).toBe(1));
  tree.rerender(<React.StrictMode><ResearchJournal enabled proposal={proposal} chart={chart}/></React.StrictMode>);
  await waitFor(()=>expect(localStorage.length).toBe(2));
  tree.unmount();
  render(<ResearchJournal enabled/>);
  const dialog=document.querySelector('dialog')!;
  dialog.showModal=()=>dialog.setAttribute('open','');
  fireEvent.click(screen.getByRole('button',{name:'Research journal'}));
  expect(screen.getByText(/After display, eligible demo summaries and draft snapshots/)).toBeTruthy();
  expect(screen.getByText('Fixture SMA cross')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Filter journal'),{target:{value:'TCS'}});
  expect(screen.queryByText('Fixture SMA cross')).toBeNull();
  expect(screen.getByText(/Shape comparison/)).toBeTruthy();
});
it('hides outside the isolated demo and surfaces quota failures',async()=>{
  const tree=render(<ResearchJournal enabled={false} proposal={proposal}/>);
  expect(screen.queryByLabelText('Research journal')).toBeNull();
  vi.spyOn(dom.window.Storage.prototype,'setItem').mockImplementation(()=>{throw new Error('Quota');});
  tree.rerender(<ResearchJournal enabled proposal={proposal}/>);
  expect(await screen.findByText(/Not saved to the journal/)).toBeTruthy();
  expect(screen.getByText('Journal · 0 saved')).toBeTruthy();
  expect(localStorage.length).toBe(0);
});
it('persists the shown ranking side and can search a spaced index label',async()=>{
  const receipt=tool('market_movers',{...movers,universe:'NIFTY_IT',topLosers:[{ticker:'TCS',changePercent:-1.1}]});
  render(<ResearchJournal enabled toolEvidence={receipt} direction="gainers"/>);
  await waitFor(()=>expect(localStorage.length).toBe(1));
  expect(readJournal(localStorage).records[0].title).toBe('Gainers');
  expect(readJournal(localStorage).records[0].lines).toEqual([expect.stringContaining('M&M')]);
  const dialog=document.querySelector('dialog')!;
  dialog.showModal=()=>dialog.setAttribute('open','');
  fireEvent.click(screen.getByRole('button',{name:'Research journal'}));
  fireEvent.change(screen.getByLabelText('Filter journal'),{target:{value:'nifty it'}});
  expect(screen.getByText('Gainers')).toBeTruthy();
  expect(journalItem('toolEvidence',receipt,[],'losers')?.lines).toEqual([expect.stringContaining('TCS')]);
});
