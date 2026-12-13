import { createHash,randomUUID } from 'node:crypto';
import { existsSync,lstatSync,mkdirSync,readdirSync,writeFileSync,readFileSync } from 'node:fs';
import path from 'node:path';
import type { RuntimeConfig } from '../config';
import { defaultGeneratedCacheFixture,stageGeneratedDemoCache,type StageGeneratedDemoCacheOptions } from '../backtest/demoCacheSnapshot';
import { getMarketSeries,MarketDataError,type MarketSeries } from './marketSeries';
import { getSymbolById } from './symbols';
import { FixtureCandleStore } from './fixtureCandleStore';
import { makeGeneratedFixtureArchive, validateFixtureAppendix } from './fixtureArchive';
import { fixtureRoutingSummary,describeFixtureMembership } from './fixtureRouting';

const marker = 'stragy-generated-only/v1\n';
const labName = '.stragy-fixture-lab-v1';
const database = 'generated.sqlite';
const fatal = () => new MarketDataError('FIXTURE_UNVERIFIED', 'The generated fixture store is unavailable or incomplete. Nothing was substituted.');
const sha = (value:string) => createHash('sha256').update(value).digest('hex');

/** No request field, file upload, user data or environment path is used. The
 * optional database only stores this application's pinned demo history. */
function fixturePath(create:boolean) {
  const dir=path.resolve(labName);
  const tag=path.join(dir,'owner.txt');
  const filename=path.join(dir,database);
  if (!existsSync(dir) && create) {
    mkdirSync(dir,{mode:0o700});
    writeFileSync(tag,marker,{flag:'wx',mode:0o600});
  }
  const root=lstatSync(dir);
  if (!root.isDirectory() || root.isSymbolicLink() || (root.mode & 0o077) !== 0) throw fatal();
  const allowed=['owner.txt',database,database+'-wal',database+'-shm',database+'-journal'];
  for (const name of readdirSync(dir)) {
    const info=lstatSync(path.join(dir,name));
    if (!allowed.includes(name) || !info.isFile() || info.nlink!==1 || info.size>32*1024*1024) throw fatal();
  }
  if (lstatSync(tag).size!==marker.length || readFileSync(tag,'utf8')!==marker || !create && !existsSync(filename)) throw fatal();
  return filename;
}

function recipe():StageGeneratedDemoCacheOptions {
  const base=defaultGeneratedCacheFixture();
  const ids=base.overlay!.symbolIds.filter(id=>{
    const x=getSymbolById(id);
    return x.exchange==='NSE' && !x.ticker.startsWith('^');
  });
  return {...base,overlay:{...base.overlay!,symbolIds:ids},sqlite:true};
}

export const fixtureLabAllowed = (config:RuntimeConfig) =>
  process.env.STRAGY_FIXTURE_LAB==='1' && process.env.STRAGY_LOCAL_TOOLS==='1'
  && config.NODE_ENV==='production' && config.HOST==='127.0.0.1'
  && config.PUBLIC_ORIGIN==='http://127.0.0.1:'+config.PORT
  && config.EXPOSURE_MODE==='demo-public' && config.STORAGE_MODE==='ephemeral'
  && config.AI_PROVIDER==='none' && config.MARKET_PROVIDER==='none' && config.DATA_MODE==='demo'
  && !process.env.RENDER && !process.env.RENDER_EXTERNAL_URL && process.env.TRUST_PROXY!=='1';

/** Explicit startup step. Never import or repair missing rows during a read. */
export async function prepareFixtureLab(config:RuntimeConfig) {
  if (!fixtureLabAllowed(config)) throw fatal();
  const fixture=recipe();
  const filename=fixturePath(true);
  const db = new FixtureCandleStore({filename});
  const owner=randomUUID();
  try {
    if (!db.tryAcquireLease('fixture-build',owner,60000)) throw fatal();
    const original=db.summary();
    const reused=original.storedSessions>0;
    const append=fixture.overlay!;
    const commitments:string[]=[];
    let added=0;
    for (const id of fixture.symbolIds) {
      const source=getMarketSeries(id,{mode:'demo',asOf:fixture.baseThrough});
      if (!reused) added+=db.ingest(source).addedSessions;
      if (append.symbolIds.includes(id)) {
        const symbol=getSymbolById(id);
        const bytes=makeGeneratedFixtureArchive(symbol,source.bars.at(-1)!,{through:append.generatedSession,format:'zip'});
        const checked=validateFixtureAppendix({mode:'demo',source:'DETERMINISTIC_DEMO_V1',adjustment:'unadjusted',bars:source.bars},symbol,bytes,append.generatedSession);
        const canonical=getMarketSeries(id,{mode:'demo',asOf:append.generatedSession});
        if (checked.appendedCount!==1 || checked.seriesChecksum!==canonical.provenance.checksum) throw fatal();
        commitments.push(id+':'+checked.archiveChecksum+':'+checked.seriesChecksum);
        if (!reused) added+=db.ingest({...canonical,bars:checked.bars}).addedSessions;
      }
    }
    const summary=db.summary();
    if (summary.instruments!==fixture.symbolIds.length || fixture.symbolIds.some(id=>{
      const row=summary.series.find(item=>item.symbolId===id);
      const tail=append.symbolIds.includes(id)?append.generatedSession:fixture.baseThrough;
      return row?.latestSession!==tail || row.firstSession!==summary.fixtureStart || row.internalGapSessions>0;
    })) throw fatal();
    const stamp=Date.now();
    const report={
      storage:'sqlite', fixtureOnly:true, reused, addedSessions:added, verifiedAt:new Date(stamp).toISOString(),
      source:summary.source, adjustment:summary.adjustment, instruments:summary.instruments,
      storedSessions:summary.storedSessions, distinctSessions:summary.coveredCalendarSessions,
      baseThrough:fixture.baseThrough, through:append.generatedSession,
      missingLatest:summary.series.filter(item=>item.stale).length,
      archive:{format:'synthetic ZIP/CSV',source:'SYNTHETIC_BHAVCOPY_FIXTURE_V1',verifiedAppends:commitments.length,
        checksum:sha(commitments.join('\n')),observed:false},
      membershipExample:describeFixtureMembership('NIFTY_50',append.generatedSession),
      routingExamples:await fixtureRoutingSummary(),
    };
    const coverage=new Map(summary.series.map(row=>[row.symbolId,row]));
    return {
      report,fixture,
      coverage(id:number) {
        const row=coverage.get(id);
        return {available:!!row,lastCachedDate:row?.latestSession ?? null,coveredSessions:row?.coveredSessions ?? 0,
          stale:row?.stale ?? true,ageMs:row?.ageMs===undefined?null:row.ageMs+Math.max(0,Date.now()-stamp)};
      },
      read(id:number,start?:string,asOf?:string):MarketSeries|undefined {
        if (!coverage.has(id)) return;
        const reader=new FixtureCandleStore({filename:fixturePath(false)});
        try { return reader.read(id,{start,asOf}); } finally { reader.close(); }
      },
    };
  } finally {
    try { db.releaseLease('fixture-build',owner); } finally { db.close(); }
  }
}

export type FixtureLab=Awaited<ReturnType<typeof prepareFixtureLab>>;

/** Read only the source declared by this job. Missing or altered stored
 * snapshots fail the request; no runtime fallback to synthesized data. */
export function readFixtureSnapshot(input: StageGeneratedDemoCacheOptions) {
  const fixed=recipe();
  if (JSON.stringify(input)!==JSON.stringify(fixed)) throw fatal();
  const db=new FixtureCandleStore({filename:fixturePath(false)});
  try {
    return stageGeneratedDemoCache(input,(id,asOf)=>{
      const value=db.read(id,{asOf});
      if (!value || value.provenance.asOf!==asOf || value.provenance.actualRange.start!=='2024-01-01') throw fatal();
      return value;
    });
  } finally { db.close(); }
}
