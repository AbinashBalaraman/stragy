import { createHash } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import type { OHLCVBar, SymbolMeta } from '../../shared/strategy/types';
import { generateDemoBars, validateBars } from './marketSeries';
import { getSymbolById } from './symbols';

export const GENERATED_APPENDIX_SOURCE = 'SYNTHETIC_BHAVCOPY_FIXTURE_V1';
export const GENERATED_APPENDIX_LAST = '2026-09-30';
const FIRST_GENERATED_DATE = '2024-01-01';
const BASE_SOURCE = 'DETERMINISTIC_DEMO_V1';
const BASIS = 'STRAGY_SYNTHETIC_UNADJUSTED_V1';
const FILE_NAME = 'stragy-synthetic-bhavcopy.csv';
const HEADERS = 'SYMBOL,SERIES,TIMESTAMP,OPEN,HIGH,LOW,CLOSE,TOTTRDQTY,FIXTURE_BASIS';
const MAX_ARCHIVE_BYTES = 64 * 1024;
const MAX_CSV_BYTES = 128 * 1024;
const MAX_ROWS = 32;
const encoder = new TextEncoder();
const digest = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');

type ArchiveFormat = 'csv' | 'zip';
type Instrument = Pick<SymbolMeta, 'id' | 'ticker' | 'exchange'>;
type ErrorCode = 'ARCHIVE_TOO_LARGE' | 'INVALID_CSV' | 'INVALID_ZIP' | 'INVALID_DATE' |
  'SYMBOL_MISMATCH' | 'INCOMPATIBLE_BASIS' | 'INVALID_BAR' | 'NOT_APPEND_ONLY' | 'NO_ELIGIBLE_BARS' |
  'CORPORATE_ACTION_SUSPECTED' | 'FIXTURE_MISMATCH';

export class FixtureArchiveError extends Error {
  constructor(readonly code: ErrorCode, message: string) {
    super(message);
    this.name = 'FixtureArchiveError';
  }
}

function need(value: unknown, code: ErrorCode, message: string): asserts value {
  if (!value) throw new FixtureArchiveError(code, message);
}

export interface FixtureRow { ticker: string; series: 'EQ'; basis: typeof BASIS; bar: OHLCVBar }
export interface DecodedFixtureArchive { format: ArchiveFormat; checksum: string; rows: FixtureRow[] }
export interface DemoFixtureBase { mode: 'demo'; source: typeof BASE_SOURCE; adjustment: 'unadjusted'; bars: readonly OHLCVBar[] }
export interface ValidatedFixtureAppendix {
  bars: OHLCVBar[];
  appendedBars: OHLCVBar[];
  appendedCount: number;
  asOf: string;
  archiveChecksum: string;
  seriesChecksum: string;
  source: typeof GENERATED_APPENDIX_SOURCE;
  provisional: true;
  adjustment: 'unadjusted';
  warnings: string[];
}

const crcTable = Array.from({length:256},(_,entry) => {
  let value = entry;
  for (let bit=0;bit<8;bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value >>> 0;
});
function crc32(bytes: Uint8Array) {
  let acc = 0xffffffff;
  for (const byte of bytes) acc = (acc >>> 8) ^ crcTable[(acc ^ byte) & 255];
  return (acc ^ 0xffffffff) >>> 0;
}

function strictZip(bytes: Buffer): Buffer {
  const end = bytes.length - 22;
  const zip = (condition: unknown, message: string) => need(condition, 'INVALID_ZIP', message);
  zip(end >= 76 && bytes.readUInt32LE(end) === 0x06054b50, 'A single-entry, unspanned ZIP is required.');
  zip(bytes.readUInt16LE(end+4) === 0 && bytes.readUInt16LE(end+6) === 0 &&
    bytes.readUInt16LE(end+8) === 1 && bytes.readUInt16LE(end+10) === 1 && bytes.readUInt16LE(end+20) === 0,
  'ZIP must have one entry, one disk and no archive comment.');
  const index = bytes.readUInt32LE(end+16);
  const indexLength = bytes.readUInt32LE(end+12);
  zip(index >= 30 && index + indexLength === end && indexLength >= 46 && bytes.readUInt32LE(index) === 0x02014b50,
    'ZIP directory location is invalid.');
  const flag = bytes.readUInt16LE(index+8), method = bytes.readUInt16LE(index+10);
  const crc = bytes.readUInt32LE(index+16);
  const packed = bytes.readUInt32LE(index+20), unpacked = bytes.readUInt32LE(index+24);
  const nameLength = bytes.readUInt16LE(index+28);
  zip((flag === 0 || flag === 0x0800) && (method === 0 || method === 8), 'Only unencrypted stored or deflated data is supported.');
  zip(nameLength === FILE_NAME.length && indexLength === 46 + nameLength &&
    bytes.readUInt16LE(index+30) === 0 && bytes.readUInt16LE(index+32) === 0 && bytes.readUInt16LE(index+34) === 0 &&
    bytes.readUInt32LE(index+42) === 0, 'Unexpected ZIP entry, filename length or metadata.');
  const name = bytes.subarray(index+46,end);
  zip(name.equals(Buffer.from(FILE_NAME)), 'Unexpected ZIP filename.');
  // Reject file types other than a regular file (or no host attribute).
  const hostMode = bytes.readUInt32LE(index+38) >>> 16 & 0xf000;
  zip((hostMode === 0 || hostMode === 0x8000) && (bytes.readUInt32LE(index+38) & 0x18) === 0,
    'Directories, symlinks and non-file ZIP entries are not accepted.');
  need(packed > 0 && packed <= MAX_ARCHIVE_BYTES && unpacked > 0 && unpacked <= MAX_CSV_BYTES,
    'ARCHIVE_TOO_LARGE','ZIP entry size is outside the synthetic-fixture limits.');
  const body = 30 + nameLength;
  zip(bytes.readUInt32LE(0) === 0x04034b50 && bytes.readUInt16LE(6) === flag && bytes.readUInt16LE(8) === method &&
    bytes.readUInt32LE(14) === crc && bytes.readUInt32LE(18) === packed && bytes.readUInt32LE(22) === unpacked &&
    bytes.readUInt16LE(26) === nameLength && bytes.readUInt16LE(28) === 0 && body + packed === index &&
    bytes.subarray(30,body).equals(name), 'Local ZIP metadata does not match its directory.');
  const payload = bytes.subarray(body,index);
  let csv: Buffer;
  if (method === 0) {
    zip(packed === unpacked, 'Uncompressed ZIP sizes disagree.');
    csv = payload;
  } else {
    try {
      // The standard zlib info mode reports the exact consumed compressed bytes.
      const value = inflateRawSync(payload,{info:true,maxOutputLength:MAX_CSV_BYTES}) as unknown as {
        buffer:Buffer; engine:{bytesWritten:number};
      };
      zip(value.engine.bytesWritten === payload.length, 'ZIP payload has trailing bytes.');
      csv = value.buffer;
    } catch {
      throw new FixtureArchiveError('INVALID_ZIP', 'ZIP entry could not be completely decoded within its size bound.');
    }
  }
  zip(csv.length === unpacked && crc32(csv) === crc, 'ZIP fixture checksum or size did not match.');
  return csv;
}

const months = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
function day(input: string) {
  const nse = /^(\d{2})-([A-Z]{3})-(\d{4})$/.exec(input);
  const month = nse ? months.indexOf(nse[2])+1 : 0;
  const date = nse ? nse[3]+'-'+String(month).padStart(2,'0')+'-'+nse[1] : input;
  const ms = Date.parse(date+'T10:00:00Z');
  need(/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(ms) && new Date(ms).toISOString().slice(0,10)===date,
    'INVALID_DATE','Fixture timestamp must be a real ISO day or DD-MMM-YYYY date.');
  return {date,ms};
}
function cells(line: string) {
  return line.split(',').map(cell => {
    // Support conventional quotes around a single field, not multi-line/embedded values.
    const quoted = /^"([\x20-\x21\x23-\x7E]+)"$/.exec(cell);
    const naked = /^[\x21\x23-\x7E]+$/.test(cell);
    need(quoted || naked, 'INVALID_CSV','Fixture rows require nonempty simple CSV fields.');
    return quoted ? quoted[1] : cell;
  });
}
const tickerPattern = /^[A-Z0-9][A-Z0-9&._'-]{0,39}$/;
function price(value: string) {
  const looksNumeric = /^\d{1,12}(?:\.\d{1,20})?(?:[eE][+-]?\d{1,3})?$/.test(value);
  const numeric = Number(value);
  need(looksNumeric && Number.isFinite(numeric) && numeric > 0 && numeric <= 1e9,
    'INVALID_BAR','Fixture prices must be finite, positive decimal numbers.');
  return numeric;
}

function decodeCsv(csv: Buffer): FixtureRow[] {
  need(csv.length <= MAX_CSV_BYTES, 'ARCHIVE_TOO_LARGE','Decoded CSV exceeds the local fixture size limit.');
  let content: string;
  try { content = new TextDecoder('utf-8',{fatal:true}).decode(csv); }
  catch { throw new FixtureArchiveError('INVALID_CSV','Fixture CSV must be UTF-8.'); }
  const lines = content.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  need(lines.length > 1 && lines.length <= MAX_ROWS+1 && cells(lines[0]).join(',') === HEADERS,
    'INVALID_CSV','Unexpected fixture header or number of rows.');
  let prev = '', identity = '';
  return lines.slice(1).map(line => {
    need(line.length <= 384, 'INVALID_CSV','Fixture row is too long.');
    const parts = cells(line);
    need(parts.length===9, 'INVALID_CSV','Fixture row has an unexpected column count.');
    const [ticker,series,timestamp,o,h,l,c,v,basis] = parts;
    need(tickerPattern.test(ticker) && series==='EQ' && (!identity || identity===ticker), 'SYMBOL_MISMATCH',
      'One exact NSE equity identity and the EQ series are required per fixture.');
    need(basis===BASIS,'INCOMPATIBLE_BASIS','Only the synthetic, unadjusted fixture basis is accepted.');
    const {date,ms} = day(timestamp);
    need(date > prev, 'NOT_APPEND_ONLY','Fixture dates must be unique and strictly ascending.');
    need(date >= FIRST_GENERATED_DATE && date <= GENERATED_APPENDIX_LAST && ![0,6].includes(new Date(ms).getUTCDay()),'INVALID_DATE',
      'Date is outside the supported generated weekday window. No exchange calendar was consulted.');
    const open=price(o),high=price(h),low=price(l),close=price(c),volume=Number(v);
    need(high>=Math.max(open,close) && low<=Math.min(open,close) && high>=low && /^\d{1,11}$/.test(v) &&
      Number.isSafeInteger(volume) && volume>0 && volume<=10_000_000_000,
    'INVALID_BAR','Fixture OHLC bounds or traded quantity are invalid.');
    prev=date;identity=ticker;
    // Property order matches the canonical demo evidence-checksum serializer.
    return {ticker,series:'EQ',basis:BASIS,bar:{date,timestamp:ms,open,close,high,low,volume}};
  });
}

/** Decodes caller-supplied bytes only. Never opens paths, files, or provider connections. */
export function decodeFixtureArchive(input: Uint8Array): DecodedFixtureArchive {
  need(input instanceof Uint8Array && input.length>0 && input.length<=MAX_ARCHIVE_BYTES,
    'ARCHIVE_TOO_LARGE','Expected nonempty fixture bytes within 64 KiB.');
  const bytes = Buffer.from(input);
  const format = bytes[0]===0x50 && bytes[1]===0x4b ? 'zip' : 'csv';
  return {format, checksum:digest(bytes), rows:decodeCsv(format==='zip' ? strictZip(bytes) : bytes)};
}

const keys: (keyof OHLCVBar)[] = ['date','timestamp','open','close','high','low','volume'];
const exact = (left: OHLCVBar, right: OHLCVBar | undefined) => Boolean(right && keys.every(key=>Object.is(left[key],right[key])));
function canonical(symbol: Instrument) {
  let catalog: SymbolMeta;
  try { catalog=getSymbolById(symbol.id); }
  catch { throw new FixtureArchiveError('SYMBOL_MISMATCH','No canonical demo instrument matches this symbol ID.'); }
  need(symbol.exchange==='NSE' && catalog.exchange==='NSE' && catalog.ticker===symbol.ticker && tickerPattern.test(symbol.ticker),
    'SYMBOL_MISMATCH','Fixture archives are limited to exact bundled NSE equity identities.');
  return generateDemoBars(catalog.id);
}

function zipFixture(csv: Uint8Array): Buffer {
  const name = encoder.encode(FILE_NAME);
  const data = deflateRawSync(csv);
  const hash = crc32(csv);
  const local = Buffer.alloc(30), index = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50,0);
  local.writeUInt16LE(20,4);
  local.writeUInt16LE(8,8);
  local.writeUInt32LE(hash,14);
  local.writeUInt32LE(data.length,18);
  local.writeUInt32LE(csv.length,22);
  local.writeUInt16LE(name.length,26);
  index.writeUInt32LE(0x02014b50,0);
  index.writeUInt16LE(20,4);
  index.writeUInt16LE(20,6);
  index.writeUInt16LE(8,10);
  index.writeUInt32LE(hash,16);
  index.writeUInt32LE(data.length,20);
  index.writeUInt32LE(csv.length,24);
  index.writeUInt16LE(name.length,28);
  end.writeUInt32LE(0x06054b50,0);
  end.writeUInt16LE(1,8);
  end.writeUInt16LE(1,10);
  end.writeUInt32LE(index.length+name.length,12);
  end.writeUInt32LE(local.length+name.length+data.length,16);
  return Buffer.concat([local,name,data,index,name,end]);
}

/** Encode canonical built-in demo bars after the supplied prior bar. No invented future session.
 * Serializing numbers with their shortest round-trip representation preserves every double. */
export function makeGeneratedFixtureArchive(symbol: Instrument, previous: OHLCVBar, options: { through?: string; format?: ArchiveFormat } = {}): Uint8Array {
  const source = canonical(symbol);
  const from = source.findIndex(bar=>bar.date===previous.date);
  need(from>=0 && exact(previous,source[from]), 'FIXTURE_MISMATCH','Prior bar does not match the canonical generated history.');
  const through = day(options.through ?? GENERATED_APPENDIX_LAST).date;
  need(through<=GENERATED_APPENDIX_LAST,'INVALID_DATE','Cutoff exceeds the generated fixture coverage.');
  const rows = source.slice(from+1).filter(bar=>bar.date<=through);
  need(rows.length>0 && rows.length<=MAX_ROWS,'NO_ELIGIBLE_BARS','Choose a fixture window containing one to 32 subsequent sessions.');
  const csv = encoder.encode([
    HEADERS,
    ...rows.map(bar=>[symbol.ticker,'EQ',bar.date.slice(8)+'-'+months[Number(bar.date.slice(5,7))-1]+'-'+bar.date.slice(0,4),
      bar.open,bar.high,bar.low,bar.close,bar.volume,BASIS].join(',')),
  ].join('\n')+'\n');
  return options.format==='csv' ? csv : zipFixture(csv);
}

/** Verify and append only canonical observations missing from an existing generated series.
 * Reject rewrites, skips and suspected price-basis changes; never infer adjustments. */
export function validateFixtureAppendix(base: DemoFixtureBase, symbol: Instrument, bytes: Uint8Array, through?: string): ValidatedFixtureAppendix {
  need(base.mode==='demo' && base.source===BASE_SOURCE && base.adjustment==='unadjusted','INCOMPATIBLE_BASIS',
    'Only an unadjusted canonical generated series can accept this synthetic fixture.');
  const source = canonical(symbol);
  const decoded = decodeFixtureArchive(bytes);
  let existing: OHLCVBar[];
  try { existing=validateBars([...base.bars]); }
  catch { throw new FixtureArchiveError('INVALID_BAR','Base demo series is incomplete or invalid.'); }
  const from = source.findIndex(bar=>bar.date===existing[0]?.date);
  need(from>=0 && existing.every((bar,i)=>exact(bar,source[from+i])), 'FIXTURE_MISMATCH',
    'Base series is not a contiguous part of the canonical generated history.');
  let previous=existing.at(-1)!;
  const cutoff = day(through ?? GENERATED_APPENDIX_LAST).date;
  let next=from+existing.length;
  const appendedBars: OHLCVBar[]=[];
  for (const {ticker,bar} of decoded.rows) {
    need(ticker===symbol.ticker,'SYMBOL_MISMATCH','Fixture identity disagrees with the selected instrument.');
    need(source[next]?.date===bar.date,'NOT_APPEND_ONLY','Fixture would replace a bar, skip a generated session, or append past supported coverage.');
    need(Math.abs(bar.open/previous.close-1)<=0.12 && bar.high/previous.close<=1.20 &&
      bar.low/previous.close>=0.80 && bar.volume/previous.volume<=8 && bar.volume/previous.volume>=0.125,
    'CORPORATE_ACTION_SUSPECTED','Fixture contains a suspicious price or volume discontinuity. No adjustment was inferred.');
    need(exact(bar,source[next]),'FIXTURE_MISMATCH','Fixture values do not match the canonical generated bar.');
    if (bar.date<=cutoff) appendedBars.push(bar);
    next++;
    previous=bar;
  }
  need(appendedBars.length,'NO_ELIGIBLE_BARS','No verified synthetic appendix row falls through the requested cutoff.');
  const bars=[...source.slice(from,from+existing.length),...appendedBars];
  return {bars,appendedBars,appendedCount:appendedBars.length,asOf:bars.at(-1)!.date,archiveChecksum:decoded.checksum,
    seriesChecksum:digest(JSON.stringify(bars)),source:GENERATED_APPENDIX_SOURCE,provisional:true,adjustment:'unadjusted',
    warnings:['Synthetic fixture only, not observed NSE or broker data.','The original unadjusted generated values were verified; no corporate-action or exchange calendar claim.']};
}
