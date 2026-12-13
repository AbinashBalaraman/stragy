import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FixtureCandleStore } from '../../server/data/fixtureCandleStore';
import { configureMarketProvider, getMarketSeries, type MarketSeries } from '../../server/data/marketSeries';
import { getSymbolByTicker } from '../../shared/data/symbols';

const symbol = getSymbolByTicker('TCS')!.id;
const other = getSymbolByTicker('RELIANCE')!.id;
const prior='2026-09-29', final='2026-09-30';
const generated=(id=symbol,start?:string,asOf=final)=>getMarketSeries(id,{mode:'demo',start,asOf});
const checksum=(rows:MarketSeries['bars'])=>createHash('sha256').update(JSON.stringify(rows)).digest('hex');
const provider=vi.fn();
let home:string,filename:string,opened:FixtureCandleStore[],clock:number;

beforeEach(()=>{
  home=fs.mkdtempSync(path.join(os.tmpdir(),'stragy-fixture-store-'));
  filename=path.join(home,'fixtures.sqlite');opened=[];
  clock=Date.parse('2026-12-12T00:00:00Z');
  provider.mockClear();configureMarketProvider({name:'MUST_NOT_BE_USED',load:provider});
});
afterEach(()=>{
  for(const store of opened)store.close();
  fs.rmSync(home,{recursive:true,force:true});
  configureMarketProvider();expect(provider).not.toHaveBeenCalled();
});
const reopen=()=>{const store=new FixtureCandleStore({filename,now:()=>clock});opened.push(store);return store;};

describe('local generated SQLite candle store',()=>{
  it('persists canonical base and one-row append, with exact checksums after reopen',()=>{
    let db=reopen();
    const base=generated(symbol,undefined,prior), append=generated(symbol,final,final);
    expect(db.ingest(base)).toMatchObject({addedSessions:base.bars.length,lastDate:prior});
    expect(db.ingest(append)).toMatchObject({addedSessions:1,lastDate:final});
    const finalRows=generated();
    db.close();
    clock+=5000;
    db=reopen();
    expect(db.read(symbol)?.bars).toEqual(finalRows.bars);
    expect(db.read(symbol)?.provenance.checksum).toBe(finalRows.provenance.checksum);
    expect(db.read(symbol,{start:final,asOf:final})?.provenance.checksum).toBe(append.provenance.checksum);
    expect(db.inspect(symbol)).toMatchObject({status:'complete',stale:false,ageMs:5000,coveredSessions:finalRows.bars.length});
    expect(db.ingest(base)).toMatchObject({addedSessions:0,lastDate:final});
    expect(db.ingest(append)).toMatchObject({addedSessions:0,storedSessions:finalRows.bars.length});
    expect(db.inspect(symbol).ageMs).toBe(5000);
    expect(db.summary()).toMatchObject({mode:'demo',instruments:1,coveredCalendarSessions:finalRows.bars.length,storedSessions:finalRows.bars.length});
  });
  it('loads the identical durable candle history in a fresh Node process',()=>{
    const source=generated(), writer=reopen();
    writer.ingest(generated(symbol,undefined,prior));
    writer.ingest(generated(symbol,final,final));
    writer.close();
    const script=[
      "import {FixtureCandleStore} from './src/server/data/fixtureCandleStore.ts';",
      'const store=new FixtureCandleStore(process.argv[1]);',
      'const observed=store.read(Number(process.argv[2]));',
      'const report=store.summary();',
      'process.stdout.write(JSON.stringify({digest:observed?.provenance.checksum,rows:report.storedSessions,last:observed?.provenance.asOf}));',
      'store.close();',
    ].join('\n');
    const child=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',script,filename,String(symbol)],
      {cwd:process.cwd(),env:{PATH:'/usr/bin:/bin',TZ:'Etc/UTC'},encoding:'utf8',timeout:7500});
    expect(child.status).toBe(0);
    expect(JSON.parse(child.stdout)).toEqual({digest:source.provenance.checksum,rows:source.bars.length,last:final});
  });
  it('can reopen the same coverage from another connection and count distinct sessions separately from rows',()=>{
    const writer=reopen(), reader=reopen(), series=generated(symbol,'2026-09-28',final);
    writer.ingest(series);
    writer.ingest(generated(other,'2026-09-28',final));
    expect(reader.summary()).toMatchObject({instruments:2,storedSessions:2*series.bars.length,coveredCalendarSessions:series.bars.length});
    expect(reader.inspect(symbol,{start:'2026-09-28'})).toMatchObject({status:'complete',coveredSessions:3});
  });
  it('fails closed on a source or canonical content mismatch, even with an attacker-supplied valid new digest',()=>{
    const db=reopen(), valid=generated(symbol,prior,final);
    const clone=structuredClone(valid);
    clone.bars[0].volume+=1;
    clone.provenance.checksum=checksum(clone.bars);
    expect(()=>db.ingest(clone)).toThrow(expect.objectContaining({code:'FIXTURE_CONTENT_MISMATCH'}));
    expect(()=>db.ingest({...valid,provenance:{...valid.provenance,checksum:'0'.repeat(64)}})).toThrow(expect.objectContaining({code:'FIXTURE_CHECKSUM_MISMATCH'}));
    for(const patch of [{mode:'real' as const},{source:'NSE_BHAVCOPY'},{adjustment:'split-adjusted'},{providerSymbol:'EXTERNAL'},{calendarVersion:'official'}]){
      expect(()=>db.ingest({...valid,provenance:{...valid.provenance,...patch}})).toThrow(expect.objectContaining({code:'INVALID_FIXTURE_SOURCE'}));
    }
    expect(db.summary()).toMatchObject({instruments:0,storedSessions:0});
  });
  it('does not silently join gaps or claim a missing session is covered',()=>{
    const db=reopen();
    db.ingest(generated(symbol,'2026-09-24','2026-09-24'));
    db.ingest(generated(symbol,prior,final));
    expect(db.inspect(symbol,{start:'2026-09-24'})).toMatchObject({status:'gapped',coveredSessions:3,missingSessions:2,internalGapSessions:2});
    expect(db.read(symbol,{start:'2026-09-24'})).toBeUndefined();
    expect(db.read(symbol,{start:prior})?.bars).toHaveLength(2);
    expect(db.inspect(other)).toMatchObject({status:'missing',coveredSessions:0,stale:true});
    expect(db.read(other)).toBeUndefined();
  });
  it('reports older cached data without minting bars, bounds cutoffs after expiry, and preserves requested dates',()=>{
    const db=reopen();
    db.ingest(generated(symbol,undefined,prior));
    expect(db.inspect(symbol)).toMatchObject({stale:true,status:'partial',latestSession:prior,expectedLatestSession:final,missingSessions:1});
    const allowed=db.read(symbol,{start:prior,asOf:'2026-10-03'});
    expect(allowed?.provenance).toMatchObject({asOf:prior,requestedRange:{start:prior,end:'2026-10-03'},freshness:'stale-fixture-cache'});
    expect(db.inspect(symbol,{asOf:'2026-10-03'})).toMatchObject({aheadOfFixture:true,stale:true});
    expect(()=>db.read(symbol,{asOf:'2026-10-04'})).toThrow(expect.objectContaining({code:'FIXTURE_CUTOFF_OUT_OF_RANGE'}));
    expect(()=>db.inspect(symbol,{start:final,asOf:prior})).toThrow(expect.objectContaining({code:'INVALID_RANGE'}));
    const saturday=db.inspect(symbol,{start:'2026-09-25',asOf:'2026-09-26'});
    expect(saturday).toMatchObject({stale:false,status:'complete',latestSession:'2026-09-25',expectedLatestSession:'2026-09-25'});
  });
  it('does not overwrite or partially merge a conflicting stored candle, or silently trust corrupted SQLite contents',()=>{
    const db=reopen();
    const old=generated(symbol,'2026-09-28',prior);
    db.ingest(old);
    const raw=new DatabaseSync(filename);
    raw.prepare('UPDATE fixture_candle SET volume=volume+1 WHERE symbol_id=? AND date=?').run(symbol,prior);
    expect(()=>db.ingest(generated(symbol,'2026-09-28',final))).toThrow(expect.objectContaining({code:'FIXTURE_CONTENT_CONFLICT'}));
    expect(raw.prepare('SELECT count(*) AS n FROM fixture_candle WHERE symbol_id=?').get(symbol)?.n).toBe(old.bars.length);
    expect(()=>db.read(symbol,{start:'2026-09-28'})).toThrow(expect.objectContaining({code:'FIXTURE_STORE_INTEGRITY'}));
    raw.close();
  });
  it('does not adopt an unrelated SQLite file and refuses relative filenames',()=>{
    const raw=new DatabaseSync(filename);
    raw.exec('CREATE TABLE other(t TEXT); INSERT INTO other VALUES (\'untouched\')');
    expect(()=>new FixtureCandleStore(filename)).toThrow(expect.objectContaining({code:'UNRECOGNIZED_FIXTURE_STORE'}));
    expect(raw.prepare('SELECT t FROM other').get()?.t).toBe('untouched');
    expect(raw.prepare('PRAGMA application_id').get()?.application_id).toBe(0);
    raw.close();
    expect(()=>new FixtureCandleStore('fixtures.sqlite')).toThrow(expect.objectContaining({code:'INVALID_FIXTURE_STORE_PATH'}));
  });
  it('excludes competing lease owners, survives writers reopening, and only replaces expired leases',()=>{
    const a=reopen(), b=reopen();
    expect(a.tryAcquireLease('demo-seed','owner-a',2000)).toBe(true);
    a.close();
    expect(b.tryAcquireLease('demo-seed','owner-b',2000)).toBe(false);
    expect(b.releaseLease('demo-seed','owner-b')).toBe(false);
    expect(b.summary().activeLeases).toBe(1);
    clock+=2001;
    const c=reopen();
    expect(c.tryAcquireLease('demo-seed','owner-b',2000)).toBe(true);
    expect(c.releaseLease('demo-seed','owner-a')).toBe(false);
    expect(b.releaseLease('demo-seed','owner-b')).toBe(true);
    expect(c.summary().activeLeases).toBe(0);
  });
});
