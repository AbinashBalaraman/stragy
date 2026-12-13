import { createHash } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { OHLCVBar, SymbolMeta } from '../../shared/strategy/types';
import { generateDemoBars, MarketDataError, validateBars, validateDate, type MarketSeries } from './marketSeries';
import { getSymbolById } from './symbols';

const SOURCE = 'DETERMINISTIC_DEMO_V1';
const ADJUSTMENT = 'unadjusted';
const CALENDAR = 'weekday-demo-v1';
const GENERATED_AT = '2026-09-30T10:00:00Z';
const FIXTURE_START = '2024-01-01';
const FIXTURE_END = '2026-09-30';
const MAX_FUTURE_CUTOFF = '2026-10-03';
const MAX_SYMBOLS = 96;
const MAX_STORED_ROWS = 96_000;
const MAX_LEASES = 64;
const APP_ID = 0x53474643; // SGFC; prior/unrelated SQLite databases are never adopted.
const SCHEMA_VERSION = 1;

type ReadOptions = {start?: string; asOf?: string};

export interface FixtureCandleCoverage {
  symbolId: number;
  source: typeof SOURCE;
  requestedStart: string;
  requestedAsOf: string;
  expectedSessions: number;
  coveredSessions: number;
  missingSessions: number;
  internalGapSessions: number;
  firstSession?: string;
  latestSession?: string;
  expectedLatestSession?: string;
  status: 'complete' | 'partial' | 'gapped' | 'missing';
  stale: boolean;
  aheadOfFixture: boolean;
  ageMs?: number;
  fixtureAgeMs?: number;
}

export interface FixtureCandleSummary {
  mode: 'demo';
  source: typeof SOURCE;
  adjustment: typeof ADJUSTMENT;
  calendar: typeof CALENDAR;
  fixtureStart: string;
  fixtureEnd: string;
  instruments: number;
  storedSessions: number;
  coveredCalendarSessions: number;
  maxSymbols: number;
  activeLeases: number;
  series: Array<FixtureCandleCoverage & {ticker: string; exchange: 'NSE' | 'BSE'}>;
}

interface InstrumentRow {
  symbol_id: number;
  ticker: string;
  exchange: string;
  source: string;
  adjustment: string;
  calendar: string;
  ingested_at: number;
}
interface FixtureCandleStoreOptions { filename: string; now?: () => number }

const digest = (bars: OHLCVBar[]) => createHash('sha256').update(JSON.stringify(bars)).digest('hex');
const fail = (code: string, message: string) => new MarketDataError(code,message);
const integer = (row: Record<string, unknown> | undefined, key: string) => Number(row?.[key] ?? 0);

function identify(id: number): SymbolMeta {
  try { return getSymbolById(id); }
  catch { throw fail('UNKNOWN_SYMBOL','No bundled generated instrument has that symbol ID.'); }
}

function sameCandle(a: OHLCVBar, b: OHLCVBar) {
  return a.date === b.date && a.timestamp === b.timestamp && a.open === b.open &&
    a.high === b.high && a.low === b.low && a.close === b.close && a.volume === b.volume
    && Object.keys(a).length === 7;
}

function verifySnapshot(snapshot: MarketSeries) {
  const p = snapshot?.provenance;
  if (p?.mode !== 'demo' || p.source !== SOURCE || p.adjustment !== ADJUSTMENT ||
      p.calendarVersion !== CALENDAR || p.fetchedAt !== GENERATED_AT || p.providerSymbol !== undefined ||
      p.exchangeTimezone !== undefined || p.providerMarketTime !== undefined)
    throw fail('INVALID_FIXTURE_SOURCE','Only the pinned, unadjusted generated fixture may be imported.');
  const identity=identify(p.symbolId);
  const bars=validateBars(snapshot.bars);
  const first=bars[0].date, last=bars.at(-1)!.date;
  if (p.asOf !== last || p.actualRange?.start !== first || p.actualRange?.end !== last ||
      p.checksum !== digest(bars))
    throw fail('FIXTURE_CHECKSUM_MISMATCH','Generated fixture range or checksum did not match the supplied bars.');
  const expected=generateDemoBars(identity.id).filter(bar => bar.date >= first && bar.date <= last);
  if(expected.length !== bars.length || bars.some((bar,i)=>!sameCandle(bar,expected[i])))
    throw fail('FIXTURE_CONTENT_MISMATCH','The generated candle content, identity or continuity was different from the pinned fixture.');
  return {identity,bars,first,last};
}

function validateRead({start = FIXTURE_START, asOf = FIXTURE_END}: ReadOptions) {
  validateDate(start);
  validateDate(asOf);
  if(start>asOf)throw fail('INVALID_RANGE','Start cannot follow the requested cutoff.');
  if(asOf>MAX_FUTURE_CUTOFF)throw fail('FIXTURE_CUTOFF_OUT_OF_RANGE','The cutoff exceeds this fixture’s three-day post-expiry limit. No newer data is available.');
  return {start,asOf};
}

function normalizedRow(value: Record<string, unknown>): OHLCVBar {
  return { date:String(value.date), timestamp:Number(value.stamp), open:Number(value.open), close:Number(value.close),
    high:Number(value.high), low:Number(value.low), volume:Number(value.volume) };
}

function validateLeaseName(value: string) {
  return typeof value==='string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(value);
}

/** Durable storage for explicitly pre-staged, reproducible demo fixtures. No provider calls,
 * data discovery, public routes, automatic imports, or user-controlled filenames. */
export class FixtureCandleStore {
  private db: DatabaseSync;
  private clock: () => number;
  private closed = false;

  constructor(input: FixtureCandleStoreOptions | string) {
    const options=typeof input==='string'?{filename:input}:input;
    if (!options || typeof options.filename!=='string' ||
        (options.filename!==':memory:' && (!path.isAbsolute(options.filename)||options.filename.includes('\0'))))
      throw fail('INVALID_FIXTURE_STORE_PATH','Use a trusted absolute fixture-store path.');
    this.clock=options.now??Date.now;
    this.db=new DatabaseSync(options.filename);
    try {
      this.db.exec('PRAGMA busy_timeout=1200; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF');
      this.transaction(()=>{
        const application=integer(this.db.prepare('PRAGMA application_id').get(),'application_id');
        const version=integer(this.db.prepare('PRAGMA user_version').get(),'user_version');
        const known=integer(this.db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").get(),'n');
        if(application===0 && version===0 && known===0){
          this.db.exec(
            'CREATE TABLE fixture_instrument (symbol_id INTEGER PRIMARY KEY, ticker TEXT NOT NULL, exchange TEXT NOT NULL,'
            + 'source TEXT NOT NULL, adjustment TEXT NOT NULL, calendar TEXT NOT NULL, ingested_at INTEGER NOT NULL) STRICT;'
            + 'CREATE TABLE fixture_candle (symbol_id INTEGER NOT NULL REFERENCES fixture_instrument(symbol_id),'
            + 'date TEXT NOT NULL, stamp INTEGER NOT NULL, open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL,'
            + 'close REAL NOT NULL, volume REAL NOT NULL, PRIMARY KEY(symbol_id,date)) STRICT, WITHOUT ROWID;'
            + 'CREATE TABLE fixture_lease (name TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at INTEGER NOT NULL) STRICT, WITHOUT ROWID;'
            + 'PRAGMA application_id=' + APP_ID + '; PRAGMA user_version=' + SCHEMA_VERSION,
          );
        } else if (application!==APP_ID || version!==SCHEMA_VERSION || known!==3){
          throw fail('UNRECOGNIZED_FIXTURE_STORE','This is not a compatible generated fixture candle database. It was not adopted.');
        }
        // Prepare essential statements to detect an incompatible schema before writing a candle.
        this.db.prepare('SELECT symbol_id, ticker, exchange, source, adjustment, calendar, ingested_at FROM fixture_instrument LIMIT 1');
        this.db.prepare('SELECT symbol_id, date, stamp, open, high, low, close, volume FROM fixture_candle LIMIT 1');
        this.db.prepare('SELECT name, owner, expires_at FROM fixture_lease LIMIT 1');
      });
      if(options.filename!==':memory:')this.db.exec('PRAGMA journal_mode=WAL');
    } catch(error) {
      this.db.close();
      throw error;
    }
  }

  private now() {
    const now=this.clock();
    if(!Number.isSafeInteger(now)||now<0||now>Number.MAX_SAFE_INTEGER-60_000)throw fail('INVALID_FIXTURE_CLOCK','Invalid local fixture timestamp.');
    return now;
  }

  private assertOpen() {
    if (this.closed) throw fail('FIXTURE_STORE_CLOSED','The generated fixture store is closed.');
  }

  private transaction<T>(action: () => T, write = true): T {
    this.assertOpen();
    this.db.exec(write?'BEGIN IMMEDIATE':'BEGIN');
    try { const result=action();this.db.exec('COMMIT');return result; }
    catch(error) { this.db.exec('ROLLBACK');throw error; }
  }

  private instrument(identity: SymbolMeta) {
    const raw=this.db.prepare('SELECT * FROM fixture_instrument WHERE symbol_id=?').get(identity.id);
    if(!raw)return undefined;
    const row=raw as unknown as InstrumentRow;
    if(row.ticker!==identity.ticker || row.exchange!==identity.exchange || row.source!==SOURCE ||
      row.adjustment!==ADJUSTMENT || row.calendar!==CALENDAR || !Number.isSafeInteger(row.ingested_at) || row.ingested_at<0)
      throw fail('FIXTURE_IDENTITY_CONFLICT','The stored identity or adjustment basis is inconsistent with the pinned fixture.');
    return row;
  }

  ingest(snapshot: MarketSeries) {
    this.assertOpen();
    const {identity,bars}=verifySnapshot(snapshot);
    return this.transaction(()=>{
      const now=this.now();
      let previous=this.instrument(identity);
      if(!previous){
        if(integer(this.db.prepare('SELECT count(*) AS n FROM fixture_instrument').get(),'n')>=MAX_SYMBOLS)
          throw fail('FIXTURE_BUDGET_EXCEEDED','The local fixture instrument limit has been reached.');
        this.db.prepare('INSERT INTO fixture_instrument VALUES (?,?,?,?,?,?,?)')
          .run(identity.id,identity.ticker,identity.exchange,SOURCE,ADJUSTMENT,CALENDAR,now);
        previous=this.instrument(identity);
      }
      const added: OHLCVBar[]=[];
      const old = this.db.prepare('SELECT date,stamp,open,high,low,close,volume FROM fixture_candle WHERE symbol_id=? AND date=?');
      for(const bar of bars){
        const existing=old.get(identity.id,bar.date);
        if(existing && !sameCandle(normalizedRow(existing),bar))
          throw fail('FIXTURE_CONTENT_CONFLICT','A stored candle does not match the immutable fixture. Nothing was overwritten.');
        if(!existing)added.push(bar);
      }
      if(added.length && integer(this.db.prepare('SELECT count(*) AS n FROM fixture_candle').get(),'n')+added.length>MAX_STORED_ROWS)
        throw fail('FIXTURE_BUDGET_EXCEEDED','The local candle store row limit has been reached.');
      const insert=this.db.prepare('INSERT INTO fixture_candle(symbol_id,date,stamp,open,high,low,close,volume) VALUES(?,?,?,?,?,?,?,?)');
      for(const bar of added)insert.run(identity.id,bar.date,bar.timestamp,bar.open,bar.high,bar.low,bar.close,bar.volume);
      if(added.length)this.db.prepare('UPDATE fixture_instrument SET ingested_at=? WHERE symbol_id=?').run(Math.max(now,previous!.ingested_at),identity.id);
      const span=this.db.prepare('SELECT count(*) AS n,min(date) AS first,max(date) AS last FROM fixture_candle WHERE symbol_id=?').get(identity.id)!;
      return {symbolId:identity.id,addedSessions:added.length,storedSessions:integer(span,'n'),firstDate:String(span.first),lastDate:String(span.last)};
    });
  }

  private load(symbolId:number,opts:ReadOptions,now:number) {
    const identity=identify(symbolId);
    const {start,asOf}=validateRead(opts);
    const record=this.instrument(identity);
    const expected=generateDemoBars(symbolId).filter(row=>row.date>=start && row.date<=asOf);
    const canonical=new Map(expected.map(row=>[row.date,row]));
    const bars=record?this.db.prepare('SELECT date,stamp,open,high,low,close,volume FROM fixture_candle'
      + ' WHERE symbol_id=? AND date>=? AND date<=? ORDER BY date LIMIT 1001').all(symbolId,start,asOf).map(normalizedRow):[];
    if(bars.length>1000 || bars.some(bar=>!canonical.has(bar.date)||!sameCandle(bar,canonical.get(bar.date)!)))
      throw fail('FIXTURE_STORE_INTEGRITY','The stored candles failed the pinned fixture integrity check.');
    const first=bars[0]?.date, latest=bars.at(-1), expectedLatest=expected.at(-1)?.date;
    const internal=first&&latest?expected.filter(row=>row.date>=first&&row.date<=latest.date).length-bars.length:0;
    const ahead=asOf>FIXTURE_END;
    const stale=ahead || Boolean(expectedLatest && (!latest || latest.date<expectedLatest));
    const missing=expected.length-bars.length;
    const coverage: FixtureCandleCoverage = {
      symbolId,source:SOURCE,requestedStart:start,requestedAsOf:asOf,expectedSessions:expected.length,coveredSessions:bars.length,
      missingSessions:missing,internalGapSessions:internal,firstSession:first,latestSession:latest?.date,expectedLatestSession:expectedLatest,
      status:!bars.length?'missing':internal?'gapped':missing||ahead||start<FIXTURE_START?'partial':'complete',
      stale,aheadOfFixture:ahead,ageMs:record?Math.max(0,now-record.ingested_at):undefined,
      fixtureAgeMs:latest?Math.max(0,now-latest.timestamp):undefined,
    };
    return {identity,bars,coverage};
  }

  inspect(symbolId:number,options:ReadOptions={}):FixtureCandleCoverage {
    return this.transaction(()=>this.load(symbolId,options,this.now()).coverage,false);
  }

  read(symbolId:number,options:ReadOptions={}):MarketSeries|undefined {
    const {bars,coverage}=this.transaction(()=>this.load(symbolId,options,this.now()),false);
    if(!bars.length || coverage.internalGapSessions) return undefined;
    const warnings=['Durable generated fixture cache; not observed prices or an official exchange calendar.'];
    if(coverage.status==='partial')warnings.push('The cache does not cover the entire requested fixture window.');
    if(coverage.stale)warnings.push('The last cached generated session is older than the expected cutoff; no substitute was fetched.');
    for(const bar of bars)Object.freeze(bar);
    Object.freeze(bars);Object.freeze(warnings);
    return Object.freeze({bars,provenance:Object.freeze({
      mode:'demo',source:SOURCE,symbolId,asOf:bars.at(-1)!.date,fetchedAt:GENERATED_AT,
      requestedRange:Object.freeze({start:options.start,end:options.asOf}),
      actualRange:Object.freeze({start:bars[0].date,end:bars.at(-1)!.date}),
      adjustment:ADJUSTMENT,checksum:digest(bars),
      coverage:'fixture-sqlite-' + coverage.status,freshness:coverage.stale?'stale-fixture-cache':'fixed-demo-cache',
      warnings,calendarVersion:CALENDAR,
    })});
  }

  summary():FixtureCandleSummary {
    return this.transaction(()=>{
      const now=this.now();
      const ids=this.db.prepare('SELECT symbol_id FROM fixture_instrument ORDER BY symbol_id LIMIT 97').all();
      if(ids.length>MAX_SYMBOLS)throw fail('FIXTURE_STORE_INTEGRITY','The fixture store exceeds its instrument budget.');
      const series=ids.map(row=>{
        const {identity,coverage}=this.load(Number(row.symbol_id),{},now);
        return {...coverage,ticker:identity.ticker,exchange:identity.exchange};
      });
      const totals=this.db.prepare('SELECT count(*) AS rows,count(DISTINCT date) AS sessions FROM fixture_candle').get();
      if(integer(totals,'rows')!==series.reduce((sum,val)=>sum+val.coveredSessions,0))
        throw fail('FIXTURE_STORE_INTEGRITY','The fixture store contains rows outside its pinned coverage.');
      return {mode:'demo',source:SOURCE,adjustment:ADJUSTMENT,calendar:CALENDAR,fixtureStart:FIXTURE_START,fixtureEnd:FIXTURE_END,
        instruments:ids.length,storedSessions:integer(totals,'rows'),coveredCalendarSessions:integer(totals,'sessions'),maxSymbols:MAX_SYMBOLS,
        activeLeases:integer(this.db.prepare('SELECT count(*) AS n FROM fixture_lease WHERE expires_at>?').get(now),'n'),series};
    },false);
  }

  tryAcquireLease(name:string,owner:string,ttlMs:number):boolean {
    if(!validateLeaseName(name)||!validateLeaseName(owner)||!Number.isInteger(ttlMs)||ttlMs<1000||ttlMs>60000)
      throw fail('INVALID_FIXTURE_LEASE','Use a bounded lease name, local owner, and 1–60 second lifetime.');
    return this.transaction(()=>{
      const now=this.now();
      this.db.prepare('DELETE FROM fixture_lease WHERE expires_at<=?').run(now);
      const previous=this.db.prepare('SELECT owner FROM fixture_lease WHERE name=?').get(name);
      if(previous && previous.owner!==owner)return false;
      if(!previous && integer(this.db.prepare('SELECT count(*) AS n FROM fixture_lease').get(),'n')>=MAX_LEASES)return false;
      this.db.prepare('INSERT INTO fixture_lease VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET expires_at=excluded.expires_at')
        .run(name,owner,now+ttlMs);
      return true;
    });
  }

  releaseLease(name:string,owner:string):boolean {
    this.assertOpen();
    if(!validateLeaseName(name)||!validateLeaseName(owner))throw fail('INVALID_FIXTURE_LEASE','Use a bounded lease name and local owner.');
    return Number(this.db.prepare('DELETE FROM fixture_lease WHERE name=? AND owner=?').run(name,owner).changes)>0;
  }

  close():void {
    if (!this.closed) { this.db.close();this.closed=true; }
  }
}
