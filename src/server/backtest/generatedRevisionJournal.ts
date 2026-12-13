/** Local, operator-prepared synthetic revisions. No provider, archive of
 * histories, user filenames or automatic initialization by readers. */
import {createHash} from 'node:crypto';
import {closeSync,lstatSync,openSync,readSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {isAbsolute,join,resolve,sep} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import {SIM_START,SIM_SIZE,simTicker} from '../../shared/chartSimulation';
import type {GeneratedCorrectionBatch} from './generatedCorrectionStore';
import {studyRevisionToken} from './generatedStudyRevisions';

const TARGET = '2026-08-05' as const;
const FIRST = '2025-05-15'; // 320 generated weekdays ending at TARGET
const APP = 0x53474a31;
const LIMIT = 32;
const MAX_BYTES = 2 * 1024 * 1024;
const RELEASES = 'CREATE TABLE releases(seq INTEGER PRIMARY KEY,published TEXT NOT NULL,payload TEXT NOT NULL,revision TEXT NOT NULL,chain TEXT NOT NULL) STRICT';
const HEAD = 'CREATE TABLE head(id INTEGER PRIMARY KEY CHECK(id=1),seq INTEGER NOT NULL,chain TEXT NOT NULL) STRICT';
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const date = z.iso.date();
export type JournalBatch = GeneratedCorrectionBatch;
export type JournalChange = JournalBatch['changes'][number];
export interface JournalTimeline {
  asOf:typeof TARGET; seedChecksum:string; revision:string;
  publishedOn:string; batches:JournalBatch[];
}
type Validator = (candidate:JournalTimeline)=>{revision:string;seedChecksum:string};

const change = z.strictObject({
  symbolId:z.number().int().min(SIM_START+1).max(SIM_START+SIM_SIZE),
  ticker:z.string().regex(/^SIM[0-9]{4}$/),
  date:date.refine(d => d>=FIRST && d<=TARGET && new Date(d).getUTCDay()%6!==0),
  previousClose:z.number().positive().finite(),close:z.number().positive().finite(),
}).refine(c => c.ticker===simTicker(c.symbolId) && c.previousClose!==c.close);
const batchShape = z.strictObject({
  expectedRevision:digest,publishedOn:date,expectedChanges:z.number().int().min(1).max(128),
  changes:z.array(change).min(1).max(128),
}).refine(b=>b.changes.length===b.expectedChanges &&
  new Set(b.changes.map(c=>c.symbolId+':'+c.date)).size===b.expectedChanges);

function parseBatch(raw:unknown):JournalBatch {
  const parsed=batchShape.safeParse(raw);
  if (!parsed.success) throw new Error('INVALID_GENERATED_BATCH');
  return parsed.data;
}

function journalPath(root:string, create:boolean) {
  // This is a trusted local operator boundary. Never accept a path via HTTP.
  const temp=realpathSync(tmpdir()), owner=process.getuid?.();
  if (owner===undefined || typeof root!=='string' || !isAbsolute(root) || root.includes('\0') ||
      resolve(root)!==root || !root.startsWith(temp+sep) || realpathSync(root)!==root) {
    throw new Error('INVALID_JOURNAL_ROOT');
  }
  const dir=lstatSync(root);
  if (!dir.isDirectory() || dir.uid!==owner || (dir.mode & 0o7777)!==0o700) throw new Error('UNSAFE_JOURNAL_ROOT');
  const file=join(root,'generated-revisions.sqlite');
  const state=lstatSync(file,{throwIfNoEntry:false});
  for (const suffix of ['-wal','-shm','-journal']) {
    const extra=lstatSync(file+suffix,{throwIfNoEntry:false});
    if (!extra) continue;
    // A rollback journal may be left by an interrupted legitimate writer.
    if (!state || suffix!=='-journal' || !extra.isFile() || extra.nlink!==1 || extra.uid!==owner ||
        (extra.mode&0o777)!==0o600 || extra.size>MAX_BYTES) throw new Error('UNSAFE_JOURNAL_SIDECAR');
  }
  if (!state) {
    if (!create) throw new Error('GENERATED_JOURNAL_NOT_PREPARED');
    closeSync(openSync(file,'wx',0o600));
    return {file,fresh:true};
  }
  if (!state.isFile() || state.uid!==owner || state.nlink!==1 || (state.mode&0o7777)!==0o600 ||
      state.size<100 || state.size>MAX_BYTES) throw new Error('UNSAFE_JOURNAL_FILE');
  // Reject WAL files before opening them. Read-only SQLite must not create
  // shared memory or a WAL sidecar during a web read.
  const header=Buffer.alloc(20), fd=openSync(file,'r');
  try {
    if (readSync(fd,header,0,header.length,0)!==header.length ||
        header.subarray(0,16).toString()!=='SQLite format 3\0' || header[18]!==1 || header[19]!==1) {
      throw new Error('UNRECOGNIZED_JOURNAL');
    }
  } finally { closeSync(fd); }
  return {file,fresh:false};
}

function transaction<T>(root:string, mode:'read'|'prepare'|'append', fn:(db:DatabaseSync,fresh:boolean)=>T):T {
  const {file,fresh}=journalPath(root,mode==='prepare');
  const readOnly=mode==='read';
  const db=new DatabaseSync(file,{readOnly,allowExtension:false,timeout:5000});
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA busy_timeout=5000;');
    db.exec(readOnly?'PRAGMA query_only=ON; BEGIN':'PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
    try {
      if (!fresh) {
        const schema=db.prepare('SELECT sql FROM sqlite_schema ORDER BY name LIMIT 3').all();
        if (db.prepare('PRAGMA application_id').get()?.application_id!==APP ||
            db.prepare('PRAGMA user_version').get()?.user_version!==1 ||
            db.prepare('PRAGMA journal_mode').get()?.journal_mode!=='delete' ||
            schema.length!==2 || schema[0].sql!==HEAD || schema[1].sql!==RELEASES ||
            db.prepare('PRAGMA quick_check(1)').get()?.quick_check!=='ok') throw new Error('UNRECOGNIZED_JOURNAL');
      }
      const value=fn(db,fresh);
      db.exec('COMMIT');
      return value;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  } finally { db.close(); }
}

function chainHash(parent:string|null, seq:number, published:string, payload:string, revision:string) {
  return createHash('sha256').update(JSON.stringify(['generated-journal-v1',TARGET,parent,seq,published,payload,revision])).digest('hex');
}

function freezeTimeline(timeline:JournalTimeline):JournalTimeline {
  for (const b of timeline.batches) {
    b.changes.forEach(Object.freeze);
    Object.freeze(b.changes);
    Object.freeze(b);
  }
  Object.freeze(timeline.batches);
  return Object.freeze(timeline);
}

/** Verify the whole stored chain, including the committed head. Never return
 * future metadata, counts or batches to the as-known caller. */
function reconstruct(db:DatabaseSync,knownOn:string) {
  const rows=db.prepare('SELECT seq,published,payload,revision,chain FROM releases ORDER BY seq LIMIT 33').all();
  const head=db.prepare('SELECT seq,chain FROM head WHERE id=1').get();
  if (!rows.length || rows.length>LIMIT || head?.seq!==rows.length-1 || head.chain!==rows.at(-1)!.chain) {
    throw new Error('BROKEN_JOURNAL_HEAD');
  }
  const seedChecksum=digest.parse(rows[0].revision);
  const batches:JournalBatch[]=[];
  let previous:string|null=null;
  let selected=0;
  for (const [i,r] of rows.entries()) {
    const {seq,published,payload,revision,chain}=r;
    if (seq!==i || typeof payload!=='string' || payload.length>32768 ||
        typeof published!=='string' || typeof revision!=='string' || typeof chain!=='string' ||
        chain!==chainHash(previous,i,published,payload,revision)) throw new Error('BROKEN_JOURNAL_CHAIN');
    if (i===0) {
      if (published!==TARGET || payload!==JSON.stringify(seedChecksum)) throw new Error('BROKEN_SEED');
    } else {
      const b=parseBatch(JSON.parse(payload));
      if (JSON.stringify(b)!==payload || b.publishedOn!==published || b.expectedRevision!==rows[i-1].revision ||
          published<=String(rows[i-1].published)) throw new Error('BROKEN_JOURNAL_BATCH');
      batches.push(b);
    }
    previous=chain;
    if (published<=knownOn) selected=i;
  }
  if (studyRevisionToken(seedChecksum,batches)!==rows.at(-1)!.revision) throw new Error('BROKEN_REVISION');
  const timeline=freezeTimeline({
    asOf:TARGET,seedChecksum,publishedOn:String(rows[selected].published),
    revision:String(rows[selected].revision),batches:batches.slice(0,selected),
  });
  return {timeline,chain:String(head.chain)};
}

/** Operator only. A valid existing store is verified, never overwritten. */
export function prepareGeneratedJournal(root:string,seedChecksum:string):JournalTimeline {
  if (!digest.safeParse(seedChecksum).success) throw new Error('INVALID_SEED_CHECKSUM');
  return transaction(root,'prepare',(db,fresh)=>{
    if (fresh) {
      db.exec('PRAGMA application_id='+APP+'; PRAGMA user_version=1; '+RELEASES+'; '+HEAD);
      const payload=JSON.stringify(seedChecksum);
      const chain=chainHash(null,0,TARGET,payload,seedChecksum);
      db.prepare('INSERT INTO releases VALUES (0,?,?,?,?)').run(TARGET,payload,seedChecksum,chain);
      db.prepare('INSERT INTO head VALUES (1,0,?)').run(chain);
    }
    const {timeline}=reconstruct(db,'9999-12-31');
    if (timeline.seedChecksum!==seedChecksum) throw new Error('WRONG_SEED_CHECKSUM');
    return timeline;
  });
}

/** Operator only. Validation must synchronously rebuild all affected generated
 * histories and reject a wrong previousClose. Its receipt must match the staged
 * timeline. No changes are committed on any throw or failed guard. */
export function appendGeneratedRevision(root:string,raw:unknown,validate:Validator):JournalTimeline {
  const batch=parseBatch(raw);
  return transaction(root,'append',db=>{
    const {timeline:prior,chain:parent}=reconstruct(db,'9999-12-31');
    if (prior.revision!==batch.expectedRevision) throw new Error('STALE_REVISION');
    if (batch.publishedOn<=prior.publishedOn) throw new Error('NON_MONOTONIC_PUBLICATION');
    const seq=prior.batches.length+1;
    if (seq>=LIMIT) throw new Error('SNAPSHOT_LIMIT');
    const revision=studyRevisionToken(prior.seedChecksum,[...prior.batches,batch]);
    const payload=JSON.stringify(batch);
    const chain=chainHash(parent,seq,batch.publishedOn,payload,revision);
    db.prepare('INSERT INTO releases VALUES (?,?,?,?,?)').run(seq,batch.publishedOn,payload,revision,chain);
    const swapped=db.prepare('UPDATE head SET seq=?,chain=? WHERE id=1 AND seq=? AND chain=?')
      .run(seq,chain,seq-1,parent);
    if (swapped.changes!==1) throw new Error('STALE_REVISION');
    const {timeline}=reconstruct(db,batch.publishedOn);
    const actual=validate(timeline);
    if (!actual || typeof actual!=='object' || 'then' in actual ||
        actual.revision!==revision || actual.seedChecksum!==prior.seedChecksum) throw new Error('INVALID_REPLAY');
    return timeline;
  });
}

/** Worker read only. Verify returned revision, publishedOn and seedChecksum
 * against a fresh deterministic study reconstruction before using a result. */
export function readGeneratedJournal(root:string,knownOn:string):JournalTimeline {
  if (!date.safeParse(knownOn).success || knownOn<TARGET) throw new Error('UNAVAILABLE_KNOWLEDGE_DATE');
  return transaction(root,'read',db=>reconstruct(db,knownOn).timeline);
}
