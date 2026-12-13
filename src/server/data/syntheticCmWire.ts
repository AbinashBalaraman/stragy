/** Invented, normalized teaching envelope. NOT an NSE binary feed parser.
 * No filename, remote source, environment, authorization or data delivery. */
import {createHash} from 'node:crypto';
import {types} from 'node:util';
import {assessNseAdapter,nseAdapterFixture,type NseAdapterInput} from './nseAdapterGate';

const HEADER='STRAGY-SYNTHETIC-CM|1|pilot|5m|2026-08-05|Asia/Kolkata|09:15|15:30|225';
const COLUMNS='seq|id|ticker|series|isin|date|start|end|open|high|low|close|previousClose|volume';
const ROWS=225;
const MAX_BYTES=32*1024;
const MAX_LINE=192;
const PRICE=/^(?:0|[1-9][0-9]{0,6})\.[0-9]{3}$/;
const VOLUME=/^[1-9][0-9]{0,8}$/;
const typedArray=Object.getPrototypeOf(Uint8Array.prototype);
const clock=(min:number)=>String(Math.floor(min/60)).padStart(2,'0')+':'+String(min%60).padStart(2,'0');
const fixed=Object.freeze({
  syntheticOnly:true,canFetch:false,canPublish:false,
  warning:'Invented 5-minute pilot only. No actual market data, wire compatibility or access rights.',
} as const);

function blocked(reason:string) {
  return Object.freeze({
    ...fixed,status:'blocked' as const,reasons:Object.freeze([reason]),
    coverage:Object.freeze({expected:3,evaluated:0,excluded:0,missing:3}),
  });
}

function inspect(raw:unknown) {
  if (!types.isUint8Array(raw)) return blocked('INVALID_BYTES');
  // Use the view's actual extent, not shadowable instance properties. Copy
  // only this subview, once, before decoding or validating its checksum.
  const length=Reflect.get(typedArray,'byteLength',raw);
  if (!length || length>MAX_BYTES || types.isSharedArrayBuffer(Reflect.get(typedArray,'buffer',raw))) {
    return blocked('UNSUPPORTED_BUFFER');
  }
  const bytes=new Uint8Array(raw);
  let width=0, lines=0;
  for (const b of bytes) {
    if (b===10) {
      if (!width || ++lines>ROWS+3) return blocked('BAD_FRAMING');
      width=0;
    } else {
      if (b<32 || b>126) return blocked('NON_ASCII');
      if (++width>MAX_LINE) return blocked('LINE_LIMIT');
    }
  }
  if (width || lines!==ROWS+3) return blocked('BAD_FRAMING');
  const records=new TextDecoder('utf-8',{fatal:true}).decode(bytes).split('\n');
  if (records[0]!==HEADER || records[1]!==COLUMNS) return blocked('WRONG_CONTRACT');
  const trailer=records[ROWS+2];
  if (!/^END\|225\|[a-f0-9]{64}$/.test(trailer)) return blocked('BAD_TRAILER');
  const body=bytes.subarray(0,bytes.length-trailer.length-1);
  const sha256=createHash('sha256').update(body).digest('hex');
  if (sha256!==trailer.slice(8)) return blocked('BAD_CHECKSUM');

  // A packet supplies no permissions, roster or reference calendar. Keep
  // those pinned by the existing synthetic profile. Replace ALL bars, never
  // padding missing input with reference prices.
  const profile=nseAdapterFixture('pilot','5m');
  const roster=profile.rosters[0].members;
  const series:NseAdapterInput['series']=roster.map(({symbolId})=>({symbolId,bars:[]}));
  for (let i=0; i<ROWS; i++) {
    const fields=records[i+2].split('|');
    if (fields.length!==14) return blocked('BAD_FIELDS');
    const [seq,id,ticker,category,isin,date,start,end,o,h,l,c,prev,qty]=fields;
    const index=i%3, member=roster[index], minute=555+Math.floor(i/3)*5;
    if (seq!==String(i+1) || id!==String(member.symbolId)) return blocked('BAD_SEQUENCE');
    if (date!==profile.asOf || start!==clock(minute) || end!==clock(minute+5)) return blocked('BAD_INTERVAL');
    if (ticker!==member.ticker || category!==member.series || isin!==member.isin) return blocked('BAD_IDENTITY');
    const prices=[o,h,l,c,prev];
    if (!prices.every(v=>PRICE.test(v)) || !VOLUME.test(qty)) return blocked('BAD_NUMBER');
    const [open,high,low,close,previousClose]=prices.map(Number);
    if (low<=0 || previousClose<=0 || low>Math.min(open,close) || high<Math.max(open,close)) {
      return blocked('BAD_OHLC');
    }
    series[index].bars.push({
      date,start,end,ticker,series:category,isin,open,high,low,close,previousClose,volume:Number(qty),
    });
  }
  const verdict=assessNseAdapter({...profile,series});
  if (verdict.status!=='fixture-pilot' || verdict.coverage.evaluated!==3 ||
      verdict.coverage.missing || verdict.coverage.excluded) return blocked('RECONCILIATION_FAILED');
  return Object.freeze({
    ...fixed,status:'fixture-pilot' as const,reasons:verdict.reasons,coverage:verdict.coverage,
    proof:Object.freeze({sha256,rows:ROWS}),
  });
}

/** Fail closed. Neither raw content nor partially decoded bars escape on errors.
 * SHA-256 covers the body including its terminal LF, not the END line. */
export function assessSyntheticCmWire(raw:unknown) {
  try { return inspect(raw); }
  catch { return blocked('INVALID_PACKET'); }
}
