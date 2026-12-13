/** Point-in-time *generated* roster. Each publication is a complete replacement
 * edition (membership schedule plus identity epochs), never a partial delta.
 * No exchange data, prices, network, caches or ambient clock. */
import {createHash} from 'node:crypto';
import {z} from 'zod';

const source = 'GENERATED_ROSTER_V1' as const;
const day = z.iso.date().refine(value => value >= '1900-01-01');
const id = z.number().int().positive();
const range = {effectiveFrom:day, effectiveUntil:day};
type Range = {effectiveFrom:string; effectiveUntil:string};
const positiveRange = (r:Range) => r.effectiveFrom < r.effectiveUntil;
const during = (r:Range, d:string) => r.effectiveFrom <= d && d < r.effectiveUntil;
const order = (a:Range,b:Range) => a.effectiveFrom < b.effectiveFrom ? -1 : a.effectiveFrom > b.effectiveFrom ? 1 : 0;
const digest = (value:unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const period = z.strictObject({
  ...range, expected:id.max(4096), symbolIds:z.array(id).min(1).max(4096),
}).refine(positiveRange);
const epoch = z.strictObject({
  ...range, symbolId:id, ticker:z.string().regex(/^[A-Z0-9][A-Z0-9&.-]{0,31}$/),
}).refine(positiveRange);
const release = z.strictObject({
  version:id.max(32), knownAt:day,
  periods:z.array(period).min(1).max(64), identities:z.array(epoch).min(1).max(16384),
});
const request = z.strictObject({
  mode:z.literal('demo'), interval:z.literal('1D'),
  universe:z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  asOf:day, asKnownOn:day, releases:z.array(z.unknown()).min(1).max(32),
});
export type DatedUniverseRelease = z.infer<typeof release>;
export type DatedUniverseInput = Omit<z.infer<typeof request>,'releases'> & {releases:DatedUniverseRelease[]};
type Epoch = z.infer<typeof epoch>;

function validateEdition(edition:DatedUniverseRelease) {
  // All arrays are owned copies returned by Zod, not the caller's ledger.
  edition.periods.sort(order);
  edition.identities.sort((a,b)=>a.symbolId-b.symbolId || order(a,b));
  const byId = new Map<number,Epoch[]>(), byTicker = new Map<string,Epoch[]>();
  for (const e of edition.identities) {
    const history = byId.get(e.symbolId) ?? [];
    const prev = history.at(-1);
    if (prev && prev.effectiveUntil!==e.effectiveFrom) throw new Error('IDENTITY_GAP_OR_OVERLAP');
    history.push(e);
    byId.set(e.symbolId,history);
    const uses = byTicker.get(e.ticker) ?? [];
    uses.push(e);
    byTicker.set(e.ticker,uses);
  }
  // The same string can be assigned to a different ID at the exact end
  // boundary, but never to two instruments at once, even outside the roster.
  for (const uses of byTicker.values()) {
    uses.sort(order);
    for (let i=1;i<uses.length;i++) {
      if (uses[i-1].effectiveUntil>uses[i].effectiveFrom) throw new Error('AMBIGUOUS_TICKER');
    }
  }
  for (const [i,p] of edition.periods.entries()) {
    if (i && edition.periods[i-1].effectiveUntil!==p.effectiveFrom) throw new Error('ROSTER_GAP_OR_OVERLAP');
    if (p.expected!==p.symbolIds.length || new Set(p.symbolIds).size!==p.expected) throw new Error('INVALID_MEMBER_COUNT');
    p.symbolIds.sort((a,b)=>a-b);
    for (const symbolId of p.symbolIds) {
      const history=byId.get(symbolId);
      if (!history || history[0].effectiveFrom>p.effectiveFrom || history.at(-1)!.effectiveUntil<p.effectiveUntil) {
        throw new Error('MISSING_MEMBER_IDENTITY');
      }
    }
  }
  return byId;
}

/** Date-only, half-open effective ranges. Never inspect unpublished edition
 * contents or fall back to an older roster if the selected edition has a gap. */
export function resolveDatedUniverse(raw:unknown) {
  const parsed=request.safeParse(raw);
  if (!parsed.success) throw new Error('INVALID_GENERATED_ROSTER');
  const {mode,interval,universe,asOf,asKnownOn,releases}=parsed.data;
  if (asKnownOn<asOf || new Date(asOf).getUTCDay()%6===0) throw new Error('INVALID_ROSTER_DATE');
  const visible:DatedUniverseRelease[]=[];
  for (const record of releases) {
    const header=z.object({knownAt:day}).safeParse(record);
    if (!header.success) throw new Error('INVALID_RELEASE_DATE');
    if (header.data.knownAt>asKnownOn) continue;
    const entry=release.safeParse(record);
    if (!entry.success) throw new Error('INVALID_ROSTER_RELEASE');
    visible.push(entry.data);
  }
  if (!visible.length) throw new Error('ROSTER_NOT_YET_KNOWN');
  visible.sort((a,b)=>a.version-b.version);
  let byId:Map<number,Epoch[]>|undefined;
  for (const [i,edition] of visible.entries()) {
    if (edition.version!==i+1 || (i>0 && edition.knownAt<=visible[i-1].knownAt)) {
      throw new Error('AMBIGUOUS_ROSTER_RELEASE');
    }
    byId=validateEdition(edition);
  }
  const selected=visible.at(-1)!;
  const p=selected.periods.find(period=>during(period,asOf));
  if (!p) throw new Error('ROSTER_OUTSIDE_COVERAGE');

  // Identity lookup is independent of membership. A history can predate entry
  // into the cohort, but cannot look past the target or borrow another ID.
  function tickerOn(symbolId:number,date:string):string {
    if (!day.safeParse(date).success || date>asOf) throw new Error('INVALID_IDENTITY_DATE');
    const match=byId?.get(symbolId)?.find(e=>during(e,date));
    if (!match) throw new Error('IDENTITY_UNAVAILABLE');
    return match.ticker;
  }
  const members=Object.freeze(p.symbolIds.map(symbolId=>Object.freeze({symbolId,ticker:tickerOn(symbolId,asOf)})));
  const releaseChecksum=digest([source,universe,interval,selected]);
  const receipt={
    mode,source,universe,interval,asOf,asKnownOn,version:selected.version,knownAt:selected.knownAt,
    effectiveFrom:p.effectiveFrom,effectiveUntil:p.effectiveUntil,expected:p.expected,members,releaseChecksum,
  };
  // Keep the callable helper local: receipts remain serializable data.
  const result={...receipt,checksum:digest(receipt),tickerOn};
  Object.defineProperty(result,'tickerOn',{enumerable:false});
  return Object.freeze(result);
}
export type DatedUniverse = ReturnType<typeof resolveDatedUniverse>;

const start='2025-01-01', change='2026-08-03', end='2027-01-01';
const ids=(...numbers:number[])=>numbers.map(n=>910000+n);
function demoEdition(version:number, knownAt:string):DatedUniverseRelease {
  const oldMembers=ids(1,2,3,4,5,6);
  const periods=[{effectiveFrom:start,effectiveUntil:version===1?end:change,expected:6,symbolIds:oldMembers}];
  if (version>1) periods.push({
    effectiveFrom:change,effectiveUntil:end,expected:6,
    symbolIds:version===2?ids(1,2,3,4,5,7):ids(1,2,3,4,7,8),
  });
  const identities:Epoch[]=[];
  for (let n=1;n<=8;n++) {
    const symbolId=910000+n;
    const renamed=version>1 && (n===2 || n===7);
    identities.push({symbolId,ticker:'EV0'+n,effectiveFrom:start,effectiveUntil:renamed?change:end});
    if (renamed) identities.push({symbolId,ticker:n===2?'EVNEW':'EV02',effectiveFrom:change,effectiveUntil:end});
  }
  return {version,knownAt,periods,identities};
}

/** Invented eight-instrument history; the roster always has six members. */
export function demoEventUniverse(asOf:string, asKnownOn:string):DatedUniverse {
  return resolveDatedUniverse({
    mode:'demo',interval:'1D',universe:'EVENT_DEMO',asOf,asKnownOn,
    releases:[demoEdition(1,'2025-01-02'),demoEdition(2,'2026-07-29'),demoEdition(3,'2026-08-12')],
  });
}
