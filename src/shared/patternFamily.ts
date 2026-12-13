import {z} from 'zod';
import {chartSetup} from './chartSetup';
import {readPattern} from './patternModel';
import {finalTrace,minmax,resample,MIN_USER_RANGE} from './chartScore';

const families=['Rising trend','Falling trend','V · recovery','Peak and pullback','W · double bottom',
  'M · double top','Pullback and recovery','Bounce and decline'] as const;
export type PatternFamily=typeof families[number];
const count=z.number().int().min(0).max(5000);
export const FamilyReceipt=z.strictObject({name:z.enum(families),matching:count,excluded:count});
export type FamilyEvidence=z.infer<typeof FamilyReceipt>;

/** The learned and geometric readers must agree on the rendered 48-point
 * outline. This deliberately trades recall for a conservative family filter.
 * It is not applicable to prices, raw image pixels or missing series. */
export function agreedFamily(points:readonly number[]):PatternFamily|undefined {
  if(points.length<16||points.length>128||points.some(x=>!Number.isFinite(x)||x<0||x>1))return;
  const sampled=resample(points);
  if(Math.max(...sampled)-Math.min(...sampled)<MIN_USER_RANGE)return;
  const normalized=minmax(sampled);
  if(!normalized)return;
  const trace=finalTrace(normalized);
  const geometric=chartSetup(trace).label;
  if(geometric==='Mixed movement')return;
  const label=readPattern(trace);
  return label===geometric?families.find(s=>s===label):undefined;
}

export function verifyFamily(name:PatternFamily|undefined, receipt:FamilyEvidence|undefined, evaluated:number, matches:readonly {trace:number[]}[]) {
  if(!name)return !receipt;
  return receipt?.name===name && receipt.matching+receipt.excluded===evaluated
    && matches.length===Math.min(8,receipt.matching) && matches.every(m=>agreedFamily(m.trace)===name);
}
