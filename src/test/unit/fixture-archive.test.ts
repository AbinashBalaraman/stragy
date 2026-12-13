import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  decodeFixtureArchive, FixtureArchiveError, GENERATED_APPENDIX_SOURCE, makeGeneratedFixtureArchive, validateFixtureAppendix,
  type DemoFixtureBase,
} from '../../server/data/fixtureArchive';
import { getMarketSeries } from '../../server/data/marketSeries';
import { ALL_SYMBOLS, getSymbolByTicker } from '../../shared/data/symbols';

const tcs = getSymbolByTicker('TCS')!;
const initial = () => getMarketSeries(tcs.id,{mode:'demo',asOf:'2026-09-29'});
const baseFor = (id=tcs.id): DemoFixtureBase => ({
  mode:'demo',source:'DETERMINISTIC_DEMO_V1',adjustment:'unadjusted',bars:getMarketSeries(id,{mode:'demo',asOf:'2026-09-29'}).bars,
});
const csvFor = () => Buffer.from(makeGeneratedFixtureArchive(tcs,initial().bars.at(-1)!,{format:'csv'})).toString('utf8');
const zipFor = () => Buffer.from(makeGeneratedFixtureArchive(tcs,initial().bars.at(-1)!));
const fail = (action: () => unknown, code: string) => {
  try { action(); } catch (error) {
    expect(error).toBeInstanceOf(FixtureArchiveError);
    expect((error as FixtureArchiveError).code).toBe(code);
    return;
  }
  throw new Error('Expected fixture validation rejection.');
};
const noNetwork = vi.fn(() => {throw new Error('External fetch is not allowed');});
beforeEach(()=>{ noNetwork.mockClear(); vi.stubGlobal('fetch',noNetwork); });

describe('strict, causal demo-only NSE-style fixture bytes', () => {
  it.each(['csv','zip'] as const)('reconstructs the exact TCS September 30 canonical row from September 29 via %s', format=>{
    const base = baseFor();
    const canonical = getMarketSeries(tcs.id,{mode:'demo',asOf:'2026-09-30'});
    const bytes = makeGeneratedFixtureArchive(tcs,base.bars.at(-1)!,{format});
    const decoded = decodeFixtureArchive(bytes);
    expect(decoded.format).toBe(format);
    expect(decoded.checksum).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(decoded.rows).toMatchObject([{ticker:'TCS',series:'EQ',bar:canonical.bars.at(-1)}]);
    const result = validateFixtureAppendix(base,tcs,bytes,'2026-09-30');
    expect(result).toMatchObject({appendedCount:1,asOf:'2026-09-30',source:GENERATED_APPENDIX_SOURCE,
      seriesChecksum:canonical.provenance.checksum,adjustment:'unadjusted',provisional:true});
    expect(result.bars).toEqual(canonical.bars);
    expect(result.appendedBars).toEqual(canonical.bars.slice(-1));
    expect(noNetwork).not.toHaveBeenCalled();
  });

  it('uses exact identities including ampersands and stable IDs above 50,000; no index/BSE substitution',()=>{
    for (const symbol of [getSymbolByTicker('M&M')!,getSymbolByTicker('TMPV')!]) {
      const base = baseFor(symbol.id);
      const bytes = makeGeneratedFixtureArchive(symbol,base.bars.at(-1)!);
      const expected = getMarketSeries(symbol.id,{mode:'demo',asOf:'2026-09-30'});
      expect(validateFixtureAppendix(base,symbol,bytes).seriesChecksum).toBe(expected.provenance.checksum);
    }
    const bse = ALL_SYMBOLS.find(s=>s.exchange==='BSE'&&!s.ticker.startsWith('^'))!;
    fail(()=>makeGeneratedFixtureArchive(bse,baseFor(bse.id).bars.at(-1)!),'SYMBOL_MISMATCH');
    fail(()=>validateFixtureAppendix(baseFor(),tcs,Buffer.from(csvFor().replace('TCS,EQ','INFY,EQ'))),'SYMBOL_MISMATCH');
    fail(()=>decodeFixtureArchive(Buffer.from(csvFor().replace('TCS,EQ','TCS,BE'))),'SYMBOL_MISMATCH');
  });

  it('rejects invalid CSV, impossible dates, missing synthetic provenance and unbounded input',()=>{
    const csv=csvFor();
    fail(()=>decodeFixtureArchive(Buffer.alloc(65537,0x41)),'ARCHIVE_TOO_LARGE');
    fail(()=>decodeFixtureArchive(Buffer.from([0xff,0xfe])),'INVALID_CSV');
    fail(()=>decodeFixtureArchive(Buffer.from(csv.replace('FIXTURE_BASIS','UNVERIFIED_SOURCE'))),'INVALID_CSV');
    fail(()=>decodeFixtureArchive(Buffer.from(csv.replace('STRAGY_SYNTHETIC_UNADJUSTED_V1','OBSERVED_SPLIT_ADJUSTED'))),'INCOMPATIBLE_BASIS');
    fail(()=>decodeFixtureArchive(Buffer.from(csv.replace('30-SEP-2026','31-SEP-2026'))),'INVALID_DATE');
    fail(()=>decodeFixtureArchive(Buffer.from(csv.replace('30-SEP-2026','03-OCT-2026'))),'INVALID_DATE');
    fail(()=>decodeFixtureArchive(Buffer.from(csv+csv.trimEnd().split('\n').at(-1)+'\n')),'NOT_APPEND_ONLY');
  });

  it('rejects ZIP traversal names, truncated bytes, tampered archives and non-single-file metadata',()=>{
    const clean=zipFor();
    fail(()=>decodeFixtureArchive(clean.subarray(0,-2)),'INVALID_ZIP');
    const count=Buffer.from(clean);count.writeUInt16LE(2,count.length-22+10);
    fail(()=>decodeFixtureArchive(count),'INVALID_ZIP');
    const central=clean.readUInt32LE(clean.length-22+16);
    const first=Buffer.from(clean);first.writeUInt8('/'.charCodeAt(0),central+46);first.writeUInt8('/'.charCodeAt(0),30);
    fail(()=>decodeFixtureArchive(first),'INVALID_ZIP');
    const encrypted=Buffer.from(clean);encrypted.writeUInt16LE(1,6);encrypted.writeUInt16LE(1,central+8);
    fail(()=>decodeFixtureArchive(encrypted),'INVALID_ZIP');
    const crc=Buffer.from(clean);crc.writeUInt32LE(0,14);crc.writeUInt32LE(0,central+16);
    fail(()=>decodeFixtureArchive(crc),'INVALID_ZIP');
    const oversize=Buffer.from(clean);oversize.writeUInt32LE(2**20,22);oversize.writeUInt32LE(2**20,central+24);
    fail(()=>decodeFixtureArchive(oversize),'ARCHIVE_TOO_LARGE');
  });

  it('does not modify old bars, fill gaps, invent adjustments, or accept arbitrary valid-looking OHLC',()=>{
    const base=baseFor();
    fail(()=>validateFixtureAppendix(base,tcs,zipFor(),'2026-09-29'),'NO_ELIGIBLE_BARS');
    const earlier = getMarketSeries(tcs.id,{mode:'demo',asOf:'2026-09-28'});
    const includesPast = makeGeneratedFixtureArchive(tcs,earlier.bars.at(-1)!);
    fail(()=>validateFixtureAppendix(base,tcs,includesPast),'NOT_APPEND_ONLY');
    const gaps={...base,bars:earlier.bars};
    fail(()=>validateFixtureAppendix(gaps,tcs,zipFor()),'NOT_APPEND_ONLY');
    const row=csvFor().trimEnd().split('\n');
    const changed=row[1].split(',');
    changed[6]=String(Number(changed[6])+0.0001);
    fail(()=>validateFixtureAppendix(base,tcs,Buffer.from(row[0]+'\n'+changed.join(',')+'\n')),'FIXTURE_MISMATCH');
    for(const idx of [3,4,5,6]) changed[idx]=String(Number(changed[idx])*0.5);
    fail(()=>validateFixtureAppendix(base,tcs,Buffer.from(row[0]+'\n'+changed.join(',')+'\n')),'CORPORATE_ACTION_SUSPECTED');
    expect(base.bars).toEqual(initial().bars);
    expect(noNetwork).not.toHaveBeenCalled();
  });
});
