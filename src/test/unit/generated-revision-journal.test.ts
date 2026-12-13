import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {
  chmodSync, linkSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {
  appendGeneratedRevision as append, prepareGeneratedJournal as prepare, readGeneratedJournal as read,
  type JournalTimeline, type JournalBatch,
} from '../../server/backtest/generatedRevisionJournal';
import {buildGeneratedStudyRevision as rebuild,studySeedChecksum} from '../../server/backtest/generatedStudyRevisions';
import type {GeneratedStudyInput} from '../../server/backtest/generatedStudyIndex';

const target = '2026-08-05';
const first = '2026-08-10';
const second = '2026-08-12';
const member = {symbolId:900001,ticker:'SIM0001'};
const sessions:string[]=[];
for (let t=Date.parse(target);sessions.length<320;t-=86400000) {
  const d=new Date(t);
  if (d.getUTCDay()%6) sessions.unshift(d.toISOString().slice(0,10));
}
const input:GeneratedStudyInput={
  mode:'demo',source:'DETERMINISTIC_DEMO_V1',interval:'1D',asOf:target,window:20,universe:'TEST',
  memberships:[{knownAt:'2026-08-04',effectiveFrom:target,effectiveUntil:'2026-08-08',expected:1,members:[member]}],
  series:[{...member,interval:'1D',knownAt:target,bars:sessions.map((date,i)=>({date,close:i<300?119:100+i-300}))}],
};
const seed=studySeedChecksum(input);
const validate=(t:JournalTimeline)=>rebuild(input,t.batches,t.publishedOn);
const batch=(expectedRevision=seed):JournalBatch=>({
  expectedRevision,publishedOn:first,expectedChanges:1,
  changes:[{...member,date:sessions[100],previousClose:119,close:419}],
});
let root:string,file:string;
beforeEach(()=>{
  root=mkdtempSync(join(realpathSync(tmpdir()),'stragy-journal-test-'));
  file=join(root,'generated-revisions.sqlite');
});
afterEach(()=>rmSync(root,{recursive:true,force:true}));
function alter(sql:string) {
  const db=new DatabaseSync(file);
  try {db.exec(sql);} finally {db.close();}
}

describe('operator-only generated revision journal',()=>{
  it('never initializes on read or append, and does not adopt an unrelated database',()=>{
    expect(()=>read(root,target)).toThrow('GENERATED_JOURNAL_NOT_PREPARED');
    expect(()=>append(root,batch(),validate)).toThrow('GENERATED_JOURNAL_NOT_PREPARED');
    expect(readdirSync(root)).toEqual([]);
    alter('CREATE TABLE another(name TEXT)');
    chmodSync(file,0o600);
    const original=readFileSync(file);
    expect(()=>prepare(root,seed)).toThrow('UNRECOGNIZED_JOURNAL');
    expect(readFileSync(file)).toEqual(original);
  });

  it('reopens a dated, frozen prefix without leaking a later publication, changing any bytes, or storing histories',()=>{
    const network=vi.spyOn(globalThis,'fetch');
    const initial=prepare(root,seed);
    const b=batch();
    const a=append(root,b,validate);
    b.changes[0].close=999;
    const c=batch(a.revision);
    c.publishedOn=second;
    c.changes=[{...member,date:target,previousClose:119,close:135}];
    const latest=append(root,c,validate);
    const bytes=readFileSync(file), before=statSync(file).mtimeMs;
    expect(prepare(root,seed)).toEqual(latest);
    expect(()=>prepare(root,'0'.repeat(64))).toThrow('WRONG_SEED_CHECKSUM');
    expect(()=>read(root,'2026-08-04')).toThrow('UNAVAILABLE_KNOWLEDGE_DATE');
    expect(()=>read(root,'2026-02-29')).toThrow('UNAVAILABLE_KNOWLEDGE_DATE');
    expect(read(root,target)).toEqual(initial);
    expect(read(root,'2026-08-09')).toEqual(initial);
    expect(read(root,first)).toEqual(a);
    expect(read(root,'2026-08-11')).toEqual(a);
    expect(read(root,second)).toEqual(latest);
    expect(read(root,'2026-12-31')).toEqual(latest);
    expect(JSON.stringify(read(root,first))).not.toContain(latest.revision);
    expect(Object.isFrozen(latest.batches[0].changes[0])).toBe(true);
    expect(latest.batches[0].changes[0].close).toBe(419);
    expect(readFileSync(file)).toEqual(bytes);
    expect(statSync(file).mtimeMs).toBe(before);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(bytes.includes(Buffer.from('2025-05-15'))).toBe(false);
    expect(readdirSync(root)).toEqual(['generated-revisions.sqlite']);
    expect(network).not.toHaveBeenCalled();
  });

  it('reconstructs a corrected 320-bar study independently of its unchanged 20-bar shape',()=>{
    prepare(root,seed);
    append(root,batch(),validate);
    const query={universe:input.universe,asOf:target,interval:'1D',window:20,
      trace:Array.from({length:20},(_,i)=>i/19),condition:{indicator:'SMA',period:252,direction:'above'},minScore:50};
    const before=validate(read(root,target)).search(query);
    const after=validate(read(root,first)).search(query);
    expect(before.projectionChecksum).toBe(after.projectionChecksum);
    expect(before.checksum).not.toBe(after.checksum);
    expect(before.matches).toHaveLength(1);
    expect(after.matches).toHaveLength(0);
    expect(validate(read(root,target)).search(query)).toEqual(before);
  });

  it('rolls back staged rows and head when the full 320-bar reconstruction fails',()=>{
    const initial=prepare(root,seed);
    const invalid=batch();
    invalid.expectedChanges=2;
    invalid.changes.push({...member,date:target,previousClose:999,close:135});
    expect(()=>append(root,invalid,validate)).toThrow('STALE_CLOSE');
    expect(read(root,first)).toEqual(initial);
    const a=append(root,batch(),validate);
    expect(()=>append(root,batch(),validate)).toThrow('STALE_REVISION');
    const b=batch(a.revision);
    expect(()=>append(root,b,validate)).toThrow('NON_MONOTONIC_PUBLICATION');
    b.publishedOn=second;
    expect(()=>append(root,b,validate)).toThrow('STALE_CLOSE');
    expect(read(root,second)).toEqual(a);
  });

  it('makes uncommitted changes invisible and rejects failed, asynchronous or inconsistent validation receipts',()=>{
    const initial=prepare(root,seed);
    expect(()=>append(root,batch(),()=>{
      expect(read(root,first)).toEqual(initial);
      throw new Error('ABORT_CANDIDATE');
    })).toThrow('ABORT_CANDIDATE');
    expect(()=>append(root,batch(),t=>({...t,seedChecksum:'0'.repeat(64)}))).toThrow('INVALID_REPLAY');
    expect(()=>append(root,batch(),t=>({...t,revision:'0'.repeat(64)}))).toThrow('INVALID_REPLAY');
    expect(()=>append(root,batch(),t=>({...t,then:()=>0}))).toThrow('INVALID_REPLAY');
    expect(read(root,first)).toEqual(initial);
  });

  it('rejects incomplete, duplicate or out-of-envelope synthetic prices before publication',()=>{
    const initial=prepare(root,seed);
    const b=batch();
    const one=b.changes[0];
    for (const patch of [
      {expectedChanges:2}, {expectedChanges:2,changes:[one,one]}, {changes:[]},
      {mode:'real'}, {publishedOn:'2026-08-32'}, {expectedRevision:'x'},
      ...[{symbolId:1},{ticker:'SIM0002'},{date:'2025-05-14'},{date:'2026-08-06'},{date:'2026-08-02'},
        {interval:'1m'},{close:NaN},{close:0},{close:119}].map(edit=>({changes:[{...one,...edit}]})),
    ]) expect(()=>append(root,{...b,...patch},validate)).toThrow('INVALID_GENERATED_BATCH');
    expect(read(root,first)).toEqual(initial);
  });

  it.each([
    'DELETE FROM releases WHERE seq=1',
    'UPDATE releases SET payload=replace(payload,\'419\',\'421\') WHERE seq=1',
    'UPDATE releases SET published=\'2026-08-09\' WHERE seq=1',
    'UPDATE releases SET revision=hex(zeroblob(32)) WHERE seq=1',
    'UPDATE head SET seq=0',
    'UPDATE releases SET chain=\'broken\' WHERE seq=0',
    'PRAGMA user_version=101',
    'CREATE TRIGGER extra AFTER INSERT ON releases BEGIN DELETE FROM releases; END',
  ])('fails closed rather than returning an unverifiable view: %s',sql=>{
    prepare(root,seed);
    append(root,batch(),validate);
    alter(sql);
    expect(()=>read(root,target)).toThrow();
    expect(()=>read(root,first)).toThrow();
    expect(()=>prepare(root,seed)).toThrow();
  });

  it('rejects relative, traversed, aliased and shared operator roots',()=>{
    for (const address of ['.',root+'/../'+root.split('/').at(-1),root+'/']) {
      expect(()=>prepare(address,seed)).toThrow('INVALID_JOURNAL_ROOT');
    }
    symlinkSync(root,join(root,'alias'));
    expect(()=>prepare(join(root,'alias'),seed)).toThrow('INVALID_JOURNAL_ROOT');
    chmodSync(root,0o755);
    expect(()=>prepare(root,seed)).toThrow('UNSAFE_JOURNAL_ROOT');
  });

  it('rejects aliased files and refuses recovery through a symlinked sidecar',()=>{
    const other=join(root,'other');
    writeFileSync(other,'untouched',{mode:0o600});
    symlinkSync(other,file);
    expect(()=>prepare(root,seed)).toThrow('UNSAFE_JOURNAL_FILE');
    rmSync(file);
    prepare(root,seed);
    linkSync(file,join(root,'hard'));
    expect(()=>read(root,target)).toThrow('UNSAFE_JOURNAL_FILE');
    rmSync(join(root,'hard'));
    symlinkSync(other,file+'-journal');
    expect(()=>append(root,batch(),validate)).toThrow('UNSAFE_JOURNAL_SIDECAR');
    expect(readFileSync(other,'utf8')).toBe('untouched');
  });
});
