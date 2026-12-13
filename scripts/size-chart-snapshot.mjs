// Offline sizing exercise only, no market load, no credentials, no app route.
import { compare, resample, minmax } from '../dist/server/runtime/src/shared/chartScore.js';
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
const count=2051, windows=[20,40,60,120], samples=48, rows=count*windows.length;
let state=983709;
function random(){state=(Math.imul(1664525,state)+1013904223)>>>0;return state/2**32}
const fakeBars=Array.from({length:count},()=>{let p=100;return Array.from({length:120},()=>p*=.96+.08*random())});
const packed=new Float32Array(rows*samples);
const start=performance.now();
for(const [w,period] of windows.entries()){
  for(const [i,values] of fakeBars.entries()){
    const normalized=minmax(resample(values.slice(-period)));
    assert(normalized);
    packed.set(normalized,(w*count+i)*samples);
  }
}
const prepMs=performance.now()-start;
const durations=[];
for(let q=0;q<24;q++){
  const w=q%windows.length, offset=w*count, id=(q*31+77)%count;
  const query=minmax(resample(fakeBars[id].slice(-windows[w])));
  const t=performance.now();
  const matches=[];
  for(let candidate=0;candidate<count;candidate++) {
    const pos=(offset+candidate)*samples;
    const value=Array.from(packed.subarray(pos,pos+samples));
    matches.push({candidate,score:compare(query,value).score});
  }
  matches.sort((a,b)=>b.score-a.score||a.candidate-b.candidate);
  durations.push(performance.now()-t);
  assert.equal(matches[0].candidate,id);
  assert(matches[0].score>99.9);
}
durations.sort((a,b)=>a-b);
console.log(JSON.stringify({syntheticOnly:true,count,windows,bytes:packed.byteLength,identicalQueryFirst:durations.length,prepMs:+prepMs.toFixed(1),medianMs:+durations[11].toFixed(1),maxMs:+durations.at(-1).toFixed(1)}));
