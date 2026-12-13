/** Operator-only, idempotent fixture setup. No HTTP route imports this entry.
 * Never regenerate or repair a journal on a web read. */
import {parseConfig} from '../config';
import {simulationEnabled} from './simulation';
import {studySeedChecksum} from '../backtest/generatedStudyRevisions';
import {approvedBatches,verifiedRevision} from '../backtest/simulationTimeline';
import {appendGeneratedRevision,prepareGeneratedJournal} from '../backtest/generatedRevisionJournal';
import {studySeed} from '../backtest/chartSimulation';
import {knowledgeDays} from '../../shared/chartSimulation';

function prepare(){
  const root=process.env.STRAGY_SIMULATION_HISTORY_ROOT;
  const cfg=parseConfig();
  if(!root||!simulationEnabled(cfg)||cfg.DATA_MODE!=='demo'||cfg.MARKET_PROVIDER!=='none'||
    cfg.STORAGE_MODE!=='ephemeral'||cfg.HOST!=='127.0.0.1'||process.env.STRAGY_LOCAL_TOOLS!=='1'||
    process.env.RENDER||process.env.RENDER_EXTERNAL_URL)throw new Error('Local simulation setup only');
  const seed=studySeed(40);
  const baseline=studySeedChecksum(seed);
  let state=prepareGeneratedJournal(root,baseline);
  verifiedRevision(seed,state,state.publishedOn);
  const releases=approvedBatches(baseline,knowledgeDays.at(-1)!);
  for(const batch of releases.slice(state.batches.length)){
    state=appendGeneratedRevision(root,batch,next=>verifiedRevision(seed,next,next.publishedOn));
  }
  const review=verifiedRevision(seed,state,knowledgeDays.at(-1)!);
  console.log(JSON.stringify({scope:'generated-only',asOf:seed.asOf,publishedOn:review.publishedOn,
    sequence:review.sequence,revision:review.revision,seedChecksum:review.seedChecksum}));
}
if(require.main===module)prepare();
