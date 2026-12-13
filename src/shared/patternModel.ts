import {minmax,resample,MIN_USER_RANGE} from './chartScore';
import {patternWeights as model} from './patternWeights';

/** Local one-hidden-layer model. Input from the plot extractor is untrusted.
 * Return only an accepted descriptive class; softmax is NOT calibrated confidence. */
export function readPattern(line:readonly number[]):string|undefined {
  if(line.length<16 || line.length>128 || line.some(v=>!Number.isFinite(v)||v<0||v>1))return;
  const samples=resample(line);
  if(Math.max(...samples)-Math.min(...samples)<MIN_USER_RANGE)return;
  const x=minmax(samples);
  if(!x)return;
  const project=(input:number[],weights:number[][],bias:number[])=>bias.map((b,j)=>{
    let n=b;
    for(let i=0;i<input.length;i++)n+=input[i]*weights[i][j];
    return n;
  });
  const hidden=project(x.map(v=>2*v-1),model.w,model.b).map(Math.tanh);
  const output=project(hidden,model.v,model.c);
  const largest=Math.max(...output);
  const top=output.indexOf(largest);
  const support=1/output.reduce((total,y)=>total+Math.exp(y-largest),0);
  if(support<model.threshold || top<0 || top>=model.labels.length-1)return;
  return model.labels[top];
}
