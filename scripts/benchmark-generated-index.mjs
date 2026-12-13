// node --import tsx scripts/benchmark-generated-index.mjs
// Fixed generated fixtures only. Measures in-process build and search, not
// production throughput, a real stock list, provider I/O or user-facing latency.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { buildGeneratedOfflineIndex } from '../src/server/backtest/generatedOfflineIndex.ts';
import { minmax, resample, compare } from '../src/shared/chartScore.ts';

const count = 2051, asOf = '2026-09-30', universe = 'FIXTURE_NSE';
const dates = [];
for (let d = new Date(asOf); dates.length < 120; d.setUTCDate(d.getUTCDate() - 1)) {
  if (![0, 6].includes(d.getUTCDay())) dates.unshift(d.toISOString().slice(0,10));
}
const members = Array.from({length:count}, (_,i) => ({symbolId: i + 1, ticker:'SYN' + (i + 1)}));
const memberships = [
  {effectiveFrom:'2026-04-01', effectiveUntil:asOf, knownAt:'2026-03-10', expected:1,
    members:[{symbolId:9000,ticker:'REMOVED'}]},
  {effectiveFrom:asOf, effectiveUntil:'2027-03-31', knownAt:'2026-09-20', expected:count, members},
  {effectiveFrom:asOf, effectiveUntil:'2027-03-31', knownAt:'2026-10-01', expected:1,
    members:[{symbolId:9001,ticker:'FUTURE'}]},
];
let seed = 0x5d803a;
const random = () => ((seed = (Math.imul(1664525,seed) + 1013904223) >>> 0) / 2**32);
const histories = members.map(member => {
  let p = 100;
  const bars = dates.map(date => ({date,close:p *= 0.96 + 0.08*random()}));
  return {...member,interval:'1D',bars};
});
function fixture(window) {
  return {mode:'demo', source:'DETERMINISTIC_DEMO_V1', universe, interval:'1D', asOf, window,
    memberships, series:histories.map(s => ({...s, bars:s.bars.slice(-window)}))};
}
const round = x => +x.toFixed(2);
const timings = [], windows = [20,40,60,120];
let identities = 0, parity = 0;
for (const window of windows) {
  const input = fixture(window);
  const t0 = performance.now();
  const index = buildGeneratedOfflineIndex(input);
  const buildMs = performance.now()-t0;
  const {checksum,status,coverage} = index.manifest;
  assert.equal(status,'complete');
  assert.equal(coverage.requested,count);
  assert.equal(coverage.evaluated,count);
  assert.equal(coverage.unavailable,0);
  const samples = [];
  for (let n = 0; n < 24; n++) {
    // Probe the very last fixture first: there is no old first-200 cap.
    const n0 = n===0 ? count-1 : (n*73 + 317) % count;
    const trace = minmax(input.series[n0].bars.map(b=>b.close));
    const query = {trace, universe, interval:'1D', asOf, window, limit:8};
    const start = performance.now();
    const {matches} = index.search(query);
    samples.push(performance.now() - start);
    assert.equal(matches.length,8);
    assert.equal(matches[0].symbolId,n0+1);
    assert.ok(matches[0].score > 99.999);
    identities++;
    if (n===0) {
      // Recompute from the source rows instead of the snapshot. The separate
      // adversarial suite exercises the actual formula and edge cases.
      const queryVector = minmax(resample(trace));
      const reference = input.series.map(({symbolId,ticker,bars}) =>
        ({symbolId,ticker,...compare(queryVector,minmax(resample(bars.map(b=>b.close))))}))
        .sort((a,b) => b.score - a.score || b.shapeCorrelation - a.shapeCorrelation || a.symbolId - b.symbolId);
      assert.deepEqual(matches,reference.slice(0,8));
      parity++;
    }
  }
  samples.sort((a,b)=>a-b);
  const quantile = p => round(samples[Math.ceil(samples.length*p)-1]);
  timings.push({window,checksum,buildMs:round(buildMs),queries:samples.length,p50Ms:quantile(0.5),
    p95Ms:quantile(0.95),maxMs:quantile(1)});
}
const damaged = fixture(20);
damaged.series.pop();
damaged.series[0].bars = histories[0].bars.slice(-21,-1);
damaged.series[1].bars.splice(3,1);
damaged.series[2].interval = '5m';
const {manifest} = buildGeneratedOfflineIndex(damaged);
assert.equal(manifest.status,'partial');
assert.equal(manifest.coverage.evaluated,count-4);
assert.equal(manifest.coverage.unavailable,4);
for (const reason of ['missing','stale','history','interval']) assert.equal(manifest.coverage.reasons[reason],1);
assert.throws(()=>buildGeneratedOfflineIndex({...damaged,interval:'5m'}),/UNSUPPORTED_INTERVAL/);
console.log(JSON.stringify({generatedOnly:true,node:process.version,universe,asOf,count,interval:'1D',identities,
  referenceTop8Checks:parity,timings,damaged:manifest.coverage},null,2));
