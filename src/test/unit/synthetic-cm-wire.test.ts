import {createHash} from 'node:crypto';
import {describe,expect,it,vi} from 'vitest';
import {assessSyntheticCmWire as assess} from '../../server/data/syntheticCmWire';

// Independent integer-price recipe: no call to the adapter's fixture factory.
const hhmm=(minute:number)=>new Date(minute*60_000).toISOString().slice(11,16);
const milli=(ticks:number)=>Math.floor(ticks/1000)+'.'+String(ticks%1000).padStart(3,'0');
const records=[
  'STRAGY-SYNTHETIC-CM|1|pilot|5m|2026-08-05|Asia/Kolkata|09:15|15:30|225',
  'seq|id|ticker|series|isin|date|start|end|open|high|low|close|previousClose|volume',
];
for (let t=0;t<375;t+=5) {
  for (const id of [1,2,3]) {
    const prior=100_000+10_000*id, o=prior+t;
    records.push([
      (t/5)*3+id,id,'TEST'+id,'EQ','XZTEST00000'+id,'2026-08-05',hhmm(555+t),hhmm(560+t),
      ...[o,o+2000,o-1000,o+1000,prior].map(milli),1000+10*id+t%13,
    ].join('|'));
  }
}
function packet(lines:string[]=records) {
  const body=lines.join('\n')+'\n';
  const checksum=createHash('sha256').update(body).digest('hex');
  return Buffer.from(body+'END|225|'+checksum+'\n');
}
const original=packet();
function edit(row:number,column:number,value:string) {
  const copy=[...records], split=copy[row].split('|');
  split[column]=value;
  copy[row]=split.join('|');
  return packet(copy);
}
function reject(input:unknown, expected?:string) {
  const result=assess(input);
  expect(result).toMatchObject({
    status:'blocked',syntheticOnly:true,canFetch:false,canPublish:false,
    coverage:{expected:3,evaluated:0,excluded:0,missing:3},
  });
  if (expected) expect(result.reasons).toEqual([expected]);
  expect(result).not.toHaveProperty('proof');
  expect(result).not.toHaveProperty('series');
}

describe('strict, invented synthetic CM staging wire',()=>{
  it('reconciles exactly three active instruments and 225 bars, never enabling live delivery',()=>{
    const spy=vi.spyOn(globalThis,'fetch');
    const result=assess(original);
    expect(result).toMatchObject({
      syntheticOnly:true,status:'fixture-pilot',canFetch:false,canPublish:false,reasons:[],
      coverage:{expected:3,evaluated:3,excluded:0,missing:0},
      proof:{rows:225,sha256:original.toString().trimEnd().slice(-64)},
    });
    expect(result).not.toHaveProperty('series');
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.coverage)).toBe(true);
    const padded=Buffer.concat([Buffer.alloc(9000),original,Buffer.alloc(37)]);
    expect(assess(padded.subarray(9000,9000+original.length))).toEqual(result);
    expect(spy).not.toHaveBeenCalled();
  });

  it('rejects text, paths, objects, nonbyte views and mutable shared storage',()=>{
    for (const invalid of [original.toString(),'file:///tmp/example','https://example.invalid/',
      null,undefined,{},new Uint16Array(4),new DataView(new ArrayBuffer(100)),original.buffer,
      new Uint8Array(new SharedArrayBuffer(30000)),new Proxy(original,{}),new Uint8Array(),
    ]) reject(invalid);
  });

  it('rejects oversized views before unpacking independent of spoofed JS lengths',()=>{
    const tooBig=new Uint8Array(32769);
    Object.defineProperties(tooBig,{length:{value:20},byteLength:{value:20}});
    reject(tooBig,'UNSUPPORTED_BUFFER');
    reject(packet([...records.slice(0,2),'x'.repeat(193),...records.slice(3)]),'LINE_LIMIT');
  });

  it('forbids BOM, controls, carriage returns, Unicode confusables and malformed UTF-8',()=>{
    for (const suffix of [Buffer.from([0]),Buffer.from([0xc3,0x28]),Buffer.from([0xff]),Buffer.from([0x7f]),
      Buffer.from([0xef,0xbb,0xbf]),Buffer.from('ＴＥＳＴ'),Buffer.from('\r')]) {
      reject(Buffer.concat([suffix,original]),'NON_ASCII');
    }
    reject(Buffer.from(original.toString().replaceAll('\n','\r\n')),'NON_ASCII');
  });

  it('requires exact header, columns, row count, terminal LF, footer and integrity hash',()=>{
    reject(edit(0,3,'15m'),'WRONG_CONTRACT');
    reject(edit(0,5,'UTC'),'WRONG_CONTRACT');
    reject(edit(1,4,'ISIN'),'WRONG_CONTRACT');
    reject(edit(2,14,'extra'),'BAD_FIELDS');
    reject(packet(records.slice(0,-1)),'BAD_FRAMING');
    reject(packet([...records,records[2]]),'BAD_FRAMING');
    reject(original.subarray(0,-1),'BAD_FRAMING');
    reject(Buffer.concat([original,Buffer.from('\n')]),'BAD_FRAMING');
    reject(Buffer.from(original.toString().replace('END|225|','END|226|')),'BAD_TRAILER');
    reject(Buffer.from(original.toString().replace('TEST1|EQ','TEST4|EQ')),'BAD_CHECKSUM');
  });

  it('still rejects a duplicated slot, swapped member, wrong date and auction drift under a recomputed hash',()=>{
    reject(edit(3,0,'1'),'BAD_SEQUENCE');
    reject(edit(2,1,'01'),'BAD_SEQUENCE');
    reject(edit(2,1,'2'),'BAD_SEQUENCE');
    reject(edit(5,6,'09:15'),'BAD_INTERVAL');
    reject(edit(9,5,'2026-08-04'),'BAD_INTERVAL');
    reject(edit(226,7,'15:35'),'BAD_INTERVAL');
    reject(edit(2,2,'TESTOLD'),'BAD_IDENTITY');
    reject(edit(2,3,'BE'),'BAD_IDENTITY');
    reject(edit(2,4,'XZTEST000002'),'BAD_IDENTITY');
  });

  it('refuses ambiguous numeric syntax, precision loss and implausible OHLC before normalization',()=>{
    for (const bad of ['','110','110.00','110.0000','1.10000e2','+110.000',' 110.000','0110.000',
      '110.000 ','=110.000','NaN','Infinity','-0.000','110,000']) reject(edit(2,8,bad),'BAD_NUMBER');
    for (const qty of ['0','1.0','01010','1010e0','99999999999999999']) reject(edit(2,13,qty),'BAD_NUMBER');
    reject(edit(2,9,'109.500'),'BAD_OHLC');
    reject(edit(2,10,'110.500'),'BAD_OHLC');
    reject(edit(2,12,'0.000'),'BAD_OHLC');
  });

  it('rejects internally plausible but false OHLC, prior-close and volume substitutions',()=>{
    reject(edit(2,11,'111.010'),'RECONCILIATION_FAILED');
    reject(edit(2,12,'109.990'),'RECONCILIATION_FAILED');
    reject(edit(5,13,'2025'),'RECONCILIATION_FAILED');
  });
});
