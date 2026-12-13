import {describe,expect,it} from 'vitest';
import {SimulationEvidence,SimulationQuery,SIM_SCOPE,knowledgeDays,validRevision} from '../../shared/chartSimulation';
import {approvedBatches} from '../../server/backtest/simulationTimeline';
import {studyRevisionToken} from '../../server/backtest/generatedStudyRevisions';
import {journalItem} from '../../client/researchJournal';

const seedChecksum='a'.repeat(64);
const base={universe:SIM_SCOPE,asOf:'2026-08-05',interval:'1D',window:40,trace:Array.from({length:48},(_,i)=>i/47)};
function proof(asKnownOn:typeof knowledgeDays[number]){
  const batches=approvedBatches(seedChecksum,asKnownOn);
  return {seedChecksum,asKnownOn,revision:studyRevisionToken(seedChecksum,batches),
    sequence:batches.length,publishedOn:batches.at(-1)?.publishedOn??base.asOf,
    parentRevision:batches.at(-1)?.expectedRevision??null};
}
describe('local historical simulation dates and receipts',()=>{
  it.each(knowledgeDays)('binds one of six explicit dates %s to only an already published simulated release',asKnownOn=>{
    const snapshot=proof(asKnownOn);
    expect(SimulationQuery.safeParse({...base,asKnownOn}).success).toBe(true);
    expect(validRevision(snapshot,base.asOf,asKnownOn)).toBe(true);
    expect(snapshot.publishedOn<=asKnownOn).toBe(true);
    expect(validRevision(undefined,base.asOf,asKnownOn)).toBe(false);
    expect(validRevision(snapshot,base.asOf)).toBe(false);
    expect(validRevision(snapshot,'2026-08-06',asKnownOn)).toBe(false);
    expect(SimulationQuery.safeParse({...base,asOf:'2026-08-06',asKnownOn}).success).toBe(false);
  });
  it.each([{asKnownOn:'2026-08-04'},{asKnownOn:'2026-08-14'},{asKnownOn:''},{publishedOn:'2026-08-10'},
    {historyRoot:'forbidden'},{journal:'private'},{seedChecksum},{revision:'guess'},{changes:[]}])('never accepts operator data or an unlisted cutoff: %o',extra=>{
    expect(SimulationQuery.safeParse({...base,...extra}).success).toBe(false);
  });
  it('keeps a receipt summary immutable and refuses later release metadata against an earlier date',()=>{
    const asKnownOn='2026-08-10',revisionProof=proof(asKnownOn);
    const simulation=SimulationEvidence.parse({checksum:'b'.repeat(64),projectionChecksum:'c'.repeat(64),
      historyStart:'2025-05-15',historyBars:320,reasons:{missing:0,stale:0,interval:0},revisionProof});
    const receipt={mode:'demo',source:'DETERMINISTIC_DEMO_V1',...base,latestThrough:base.asOf,simulation,
      status:'complete',coverage:{requested:2051,evaluated:2051},matches:[{ticker:'SIM0884',through:base.asOf,score:81.3}]};
    const saved=journalItem('chart',receipt,[]);
    expect(saved?.lines).toContain('Known through 2026-08-10 · release 2026-08-10 · revision '+revisionProof.revision.slice(0,12));
    const first=JSON.stringify(saved);
    expect(first).not.toMatch(/trace|seedChecksum|parentRevision/);
    const newer=proof('2026-08-13');
    for(const altered of [{...newer,asKnownOn:knowledgeDays[2]},{...revisionProof,publishedOn:'2026-08-12'},{...revisionProof,sequence:0},
      {...revisionProof,parentRevision:null},{...revisionProof,revision:seedChecksum}]){
      receipt.simulation.revisionProof=altered;
      expect(journalItem('chart',receipt,[])).toBeUndefined();
    }
    receipt.simulation.revisionProof=newer;
    expect(journalItem('chart',receipt,[])?.lines).not.toEqual(saved?.lines);
    expect(JSON.stringify(saved)).toEqual(first);
  });
});
