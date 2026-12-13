/** Closed synthetic acceptance model, NOT a provider or an authorizer.
 * No account, market, filesystem, permission, model or wall-clock access.
 * There are no registered real contracts. A fixture pass is never a grant. */
import {z} from 'zod';

const scopes = ['pilot','index','exchange'] as const;
const intervals = ['1D','1m','5m'] as const;
type Scope = typeof scopes[number];
type Interval = typeof intervals[number];
type Status = 'no-evidence'|'unverified'|'blocked'|'fixture-pilot'|'fixture-reconciled';
const TARGET='2026-08-05', KNOWN='2026-08-10T12:00:00+05:30', CHECKED='2026-12-13';
const VALID_FROM='2026-08-01', EXPIRES='2027-01-01';
const text=z.string().min(1).max(128);
const id=z.number().int().positive();
const session=z.strictObject({date:z.iso.date(),open:text,close:text});
const identity={ticker:text,series:text,isin:text};
const member=z.strictObject({symbolId:id,...identity});
const roster=z.strictObject({
  date:z.iso.date(),effectiveFrom:z.iso.date(),effectiveUntil:z.iso.date(),knownAt:z.iso.date(),
  members:z.array(member).min(1).max(8),
});
const price=z.number().positive().finite();
const bar=z.strictObject({
  date:z.iso.date(),start:text,end:text,...identity,open:price,high:price,low:price,close:price,
  previousClose:price,volume:z.number().int().positive(),
});
const history=z.strictObject({symbolId:id,bars:z.array(bar).min(1).max(750)});
const assessment=z.strictObject({
  mode:z.literal('synthetic'),contractRef:text,scope:z.enum(scopes),interval:z.enum(intervals),
  source:text,audience:text,timezone:text,asOf:z.iso.date(),asKnownOn:text,assessedOn:z.iso.date(),
  publishedAt:text,embargoUntil:text,basis:text,actionPolicy:text,actions:z.array(z.unknown()).max(0),
  volumeBasis:text,evidence:z.array(text).max(32),calendar:z.array(session).max(321),
  rosters:z.array(roster).max(2),series:z.array(z.unknown()).max(8),
  exclusions:z.array(z.strictObject({symbolId:id,reason:text})).max(8),
});
export type NseAdapterInput=Omit<z.infer<typeof assessment>,'series'> & {series:z.infer<typeof history>[]};

const policy=(scope:Scope,interval:Interval)=>{
  const contractRef='TEST-ONLY-CM-'+scope+'-'+interval;
  const evidence=[
    'simulation-eligibility','private-analyst','isolated-host','non-display','internal-price-display',
    'derived-scores','snapshot-retention','saved-results','purge-audit','limited-test-fixtures',
    'security-master','calendar','corporate-actions','correction-replay','previous-close',
    ...(interval==='1D'?['eod-pd','daily-backfill']:['snapshot-'+interval,'intraday-backfill','interval-processing']),
    ...(scope==='index'?['point-in-time-constituents','membership-change']:[]),
    ...(scope==='exchange'?['dated-listings','bulk-increments','suspension-evidence']:[]),
  ].map(key=>contractRef+'/'+key);
  return {contractRef,evidence,
    source:interval==='1D'?'TEST-CM-EOD-PD':'TEST-CM-SNAPSHOT-'+interval,
    volumeBasis:interval==='1D'?'daily-net-traded':'interval-traded',
    audience:'one-private-test-analyst',basis:'unadjusted',actionPolicy:'no-events-in-window',
  };
};

const clock=(minute:number)=>String(Math.floor(minute/60)).padStart(2,'0')+':'+String(minute%60).padStart(2,'0');
function calendarFor(scope:Scope,interval:Interval) {
  // Deliberately fictitious weekdays. No holidays or auction extensions
  // inferred for NSE. Two 320-session windows require 321 consecutive days.
  const count=interval==='1D'?(scope==='pilot'?120:321):(scope==='pilot'?1:2);
  const days:z.infer<typeof session>[]=[];
  for (let ms=Date.parse(TARGET);days.length<count;ms-=86_400_000) {
    const d=new Date(ms);
    if (d.getUTCDay()%6) days.unshift({date:d.toISOString().slice(0,10),open:'09:15',close:'15:30'});
  }
  return days;
}

const labels=(symbolId:number,date:string)=>({
  ticker:symbolId===1 && date<TARGET?'TESTOLD':'TEST'+symbolId,
  series:'EQ',isin:'XZTEST'+String(symbolId).padStart(6,'0'),
});
function membership(scope:Scope,date:string) {
  const after=date===TARGET;
  const ids=scope==='pilot'?[1,2,3]:scope==='index'?[1,2,3,after?5:4]:[1,2,3,4,5,6,7];
  return {
    date,effectiveFrom:after?TARGET:'2025-01-01',effectiveUntil:after?'2026-08-06':TARGET,
    knownAt:after?'2026-08-03':'2025-01-01',
    members:ids.map(symbolId=>({symbolId,...labels(symbolId,date)})),
  };
}

/** Mutable examples for mutation tests. These are normalized, invented
 * adapter outputs, not wire parsers or datasets obtained from an exchange. */
export function nseAdapterFixture(scope:Scope='pilot',interval:Interval='1D'):NseAdapterInput {
  if (!scopes.includes(scope) || !intervals.includes(interval)) throw new Error('UNSUPPORTED_TEST_CASE');
  const calendar=calendarFor(scope,interval);
  const rosters=calendar.slice(scope==='pilot'?-1:-2).map(s=>membership(scope,s.date));
  const exclusions=scope==='exchange'?[{symbolId:7,reason:'fixture-suspension'}]:[];
  const ids=[...new Set(rosters.flatMap(r=>r.members.map(m=>m.symbolId)))];
  const step=interval==='1D'?375:interval==='1m'?1:5;
  const series=ids.filter(i=>!exclusions.some(e=>e.symbolId===i)).map(symbolId=>{
    const bars:z.infer<typeof bar>[]=[];
    for (const [i,s] of calendar.entries()) {
      // Session prior close is not the preceding minute. The first prior
      // reference and intraday prior closes are supplied independently.
      const previousClose=100+symbolId*10+i;
      for (let offset=0;offset<375;offset+=step) {
        const open=previousClose+offset/1000;
        bars.push({
          date:s.date,start:clock(555+offset),end:clock(555+offset+step),...labels(symbolId,s.date),
          open,high:open+2,low:open-1,close:open+1,previousClose,volume:1000+symbolId*10+(i+offset)%13,
        });
      }
    }
    return {symbolId,bars};
  });
  return {
    mode:'synthetic',...policy(scope,interval),scope,interval,timezone:'Asia/Kolkata',
    asOf:TARGET,asKnownOn:KNOWN,assessedOn:CHECKED,publishedAt:'2026-08-05T18:00:00+05:30',
    embargoUntil:'2026-08-05T18:30:00+05:30',actions:[],calendar,rosters,series,exclusions,
  };
}
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
function report(status:Status,reasons:string[],expected=0,evaluated=0,excluded=0) {
  return Object.freeze({
    status,reasons:Object.freeze([...new Set(reasons)]),
    coverage:Object.freeze({expected,evaluated,excluded,missing:expected-evaluated-excluded}),
    canFetch:false as const,canPublish:false as const,syntheticOnly:true as const,
    warning:'Synthetic contract rehearsal only. No live source, market coverage or permissions verified.',
  });
}

/** Accept only a closed-scope reviewed synthetic fixture. Reconcile against
 * the fixture denominator, never numbers or permissions declared by callers.
 * A production authority and an independent observed reconciliation do not
 * exist here. Even an exact copy cannot authorize a request or publication. */
export function assessNseAdapter(raw:unknown) {
  if (!raw || typeof raw!=='object' || !('contractRef' in raw) || !raw.contractRef) {
    return report('no-evidence',['NO_CONTRACT_EVIDENCE']);
  }
  const parsed=assessment.safeParse(raw);
  if (!parsed.success) return report('unverified',['UNVERIFIED_OR_MALFORMED_INPUT']);
  const x=parsed.data;
  const rules=policy(x.scope,x.interval);
  if (x.contractRef!==rules.contractRef) return report('unverified',['UNKNOWN_CONTRACT']);
  const reasons:string[]=[];
  // Three separate clocks: target, publication/knowledge and authority now.
  // CHECKED is a pinned fixture clock, not selectable by a historical replay.
  if (x.assessedOn!==CHECKED || x.assessedOn<VALID_FROM || x.assessedOn>=EXPIRES ||
      x.asOf!==TARGET || x.asKnownOn!==KNOWN || x.publishedAt!=='2026-08-05T18:00:00+05:30' ||
      x.embargoUntil!=='2026-08-05T18:30:00+05:30' || x.publishedAt>x.embargoUntil ||
      x.embargoUntil>x.asKnownOn || x.timezone!=='Asia/Kolkata') reasons.push('CLOCK_OR_EMBARGO');
  if (x.source!==rules.source || x.audience!==rules.audience ||
      !equal([...x.evidence].sort(),[...rules.evidence].sort())) reasons.push('SCOPE_OR_ENTITLEMENT');
  if (x.actionPolicy!==rules.actionPolicy || x.basis!==rules.basis || x.volumeBasis!==rules.volumeBasis) {
    reasons.push('UNSUPPORTED_BASIS');
  }
  if (reasons.length) return report('blocked',reasons);

  const truth=nseAdapterFixture(x.scope,x.interval);
  const expected=truth.series.length+truth.exclusions.length;
  if (!equal(x.calendar,truth.calendar)) reasons.push('SESSION_CALENDAR');
  // The predeclared roster is independent of the delivered rows. A ticker
  // rename, missing constituent or equal-count substitution must be visible.
  if (!equal(x.rosters,truth.rosters) || x.rosters.some(r=>
    r.knownAt>x.asKnownOn.slice(0,10) || r.effectiveFrom>r.date || r.date>=r.effectiveUntil ||
    new Set(r.members.map(m=>m.symbolId)).size!==r.members.length)) reasons.push('MEMBERSHIP');
  if (!equal(x.exclusions,truth.exclusions)) reasons.push('EXCLUSION');
  if (reasons.length) return report('blocked',reasons,expected);
  const staged=new Map<number,z.infer<typeof bar>[]>();
  const duplicates=new Set<number>();
  for (const item of x.series) {
    const valid=history.safeParse(item);
    if (!valid.success) { reasons.push('INVALID_SERIES'); continue; }
    const {symbolId,bars}=valid.data;
    if (!truth.series.some(s=>s.symbolId===symbolId)) { reasons.push('UNEXPECTED_SERIES'); continue; }
    if (staged.has(symbolId)) duplicates.add(symbolId);
    staged.set(symbolId,bars);
  }
  let evaluated=0;
  for (const instrument of truth.series) {
    const rows=staged.get(instrument.symbolId);
    if (!rows || duplicates.has(instrument.symbolId) || rows.length!==instrument.bars.length) {
      reasons.push('MISSING_OR_DUPLICATE_SERIES'); continue;
    }
    const invalid=rows.some((b,i)=>{
      const ref=instrument.bars[i];
      if (b.date!==ref.date || b.start!==ref.start || b.end!==ref.end) return reasons.push('GAP_OR_CADENCE');
      if (b.isin!==ref.isin || b.ticker!==ref.ticker || b.series!==ref.series) return reasons.push('IDENTITY_OR_SERIES');
      if (b.low>Math.min(b.open,b.close) || b.high<Math.max(b.open,b.close)) return reasons.push('INVALID_OHLC');
      if (b.previousClose!==ref.previousClose || b.volume!==ref.volume || b.open!==ref.open ||
          b.low!==ref.low || b.high!==ref.high || b.close!==ref.close) return reasons.push('SOURCE_RECONCILIATION');
      return false;
    });
    if (!invalid) evaluated++;
  }
  const excluded=truth.exclusions.length;
  if (evaluated+excluded!==expected) reasons.push('INCOMPLETE_STAGING');
  return report(reasons.length?'blocked':x.scope==='pilot'?'fixture-pilot':'fixture-reconciled',
    reasons,expected,evaluated,excluded);
}
