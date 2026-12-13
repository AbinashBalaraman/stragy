import {buildGeneratedStudyRevision,studyRevisionToken} from './generatedStudyRevisions';
import type {GeneratedStudyInput} from './generatedStudyIndex';
import type {JournalBatch,JournalTimeline} from './generatedRevisionJournal';

// Explicit synthetic contrast, not an observed correction feed. A warm-up
// revision outside a 40-session window, then a revision to the last close.
const releases=[
  {publishedOn:'2026-08-10',date:'2026-06-10',previousClose:131.92,close:150},
  {publishedOn:'2026-08-12',date:'2026-08-05',previousClose:150.65,close:151.65},
] as const;
export function approvedBatches(seedChecksum:string,knownOn:string) {
  const batches:JournalBatch[]=[];
  for(const {publishedOn,...change} of releases){
    if(publishedOn>knownOn)break;
    batches.push({
      expectedRevision:studyRevisionToken(seedChecksum,batches),publishedOn,expectedChanges:1,
      changes:[{symbolId:901292,ticker:'SIM1292',...change}],
    });
  }
  return batches;
}

/** The immutable, date-specific recipe also detects a missing final release.
 * A valid shorter hash chain must not pass for the requested later date. */
export function verifiedRevision(seed:GeneratedStudyInput,timeline:JournalTimeline,knownOn:string) {
  const replay=buildGeneratedStudyRevision(seed,timeline.batches,knownOn);
  const expected=approvedBatches(replay.seedChecksum,knownOn);
  if(timeline.asOf!==seed.asOf||timeline.seedChecksum!==replay.seedChecksum||
    timeline.publishedOn!==replay.publishedOn||timeline.revision!==replay.revision||
    replay.sequence!==expected.length||replay.revision!==studyRevisionToken(replay.seedChecksum,expected)){
    throw new Error('Unverified simulated history');
  }
  return replay;
}
