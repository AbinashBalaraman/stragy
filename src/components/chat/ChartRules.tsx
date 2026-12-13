import type {SessionInterval} from '../../shared/chartSession';
import {useState} from 'react';
import {ChartConditionSchema,conditionLabel,type ChartCondition} from '../../shared/chartConditions';
import type {Reading} from '../../client/chartGeometry';
import type {ChartInterval} from '../../shared/chartIntervals';

export type ChartFilter={condition:ChartCondition;minScore:number};
export type FilterState='pending'|ChartFilter|undefined;

export function ChartRules({reading,interval,busy,filter,change}:{
  reading:Reading;interval:ChartInterval|SessionInterval;busy:boolean;filter:FilterState;change:(v:FilterState)=>void;
}){
  const [selected,setSelected]=useState(''),[direction,setDirection]=useState('');
  const [threshold,setThreshold]=useState(''),[floor,setFloor]=useState('70');
  const choices=reading.indicators.filter(s=>['RSI','SMA','EMA'].includes(s.name)&&
    s.periods.length===1&&s.periods[0]>=2&&s.periods[0]<=252&&s.multiplier===undefined);
  const id=(s:typeof choices[number])=>s.name+':'+s.periods[0];
  const chosen=choices.find(s=>id(s)===selected);
  const parsed=ChartConditionSchema.safeParse({indicator:chosen?.name,period:chosen?.periods[0],direction,
    ...(chosen?.name==='RSI'&&/^\d{1,3}(?:\.\d{1,4})?$/.test(threshold)?{threshold:Number(threshold)}:{})});
  const valid=parsed.success&&/^\d{1,3}$/.test(floor)&&Number(floor)<=100;
  const control='mt-1 block w-full min-w-0 rounded-lg border border-white/20 bg-neutral-900 px-2 py-2 text-neutral-100';
  const approved=filter!=='pending'&&filter;
  if(!choices.length)return <p className="text-xs text-neutral-300">Shape only. No supported single-period SMA, EMA or RSI label was identified.</p>;
  return <fieldset disabled={busy} aria-label="Chart rules" className="min-w-0 space-y-2 rounded-xl border border-sky-200/20 p-3 text-xs leading-5">
    <legend className="px-1 font-semibold text-sky-200">Optional study filter</legend>
    <label>Study filter
      <select aria-label="Study filter" className={control} value={selected} onChange={e=>{
        const name=e.target.value;
        setSelected(name);setDirection('');setThreshold('');setFloor('70');change(name?'pending':undefined);
      }}>
        <option value="">Shape only</option>
        {choices.map(s=><option key={id(s)} value={id(s)}>{s.name} ({s.periods[0]})</option>)}
      </select>
    </label>
    {chosen&&<>
      <p>Confirm one visible study. The demo calculates it on all completed {interval} closes through the cutoff. It does not guess a value from the image.</p>
      <div className="grid grid-cols-2 gap-3">
        <label className="min-w-0">{chosen.name==='RSI'?'RSI is':'Close is'}
          <select aria-label="Comparison" className={control} value={direction} onChange={e=>{setDirection(e.target.value);change('pending');}}>
            <option value="">Choose…</option><option value="above">Above</option><option value="below">Below</option>
          </select>
        </label>
        {chosen.name==='RSI'&&<label className="min-w-0">RSI threshold
          <input aria-label="RSI threshold" inputMode="decimal" className={control} value={threshold} maxLength={8} placeholder="0–100"
            onChange={e=>{setThreshold(e.target.value);change('pending');}}/>
        </label>}
        <label className="min-w-0">Minimum shape score
          <input aria-label="Minimum shape score" inputMode="numeric" className={control} value={floor} maxLength={3}
            onChange={e=>{setFloor(e.target.value);change('pending');}}/>
        </label>
      </div>
      <p className="text-neutral-300">Shape score: whole number from 0 to 100. Other labels are not used. The local demo receives only your rule, numeric shape and settings.</p>
      {valid&&parsed.success?<p className="font-medium text-sky-200">{approved?'Confirmed: ':'Review: '}{conditionLabel(parsed.data)} · shape ≥ {Number(floor)}/100</p>:
        <p className="text-amber-200">Choose a comparison and enter all required values between 0 and 100.</p>}
      {!approved&&<button type="button" disabled={!valid} className="rounded-lg bg-sky-200 px-3 py-2 font-semibold text-slate-950 disabled:opacity-40"
        onClick={()=>{if(valid&&parsed.success)change({condition:parsed.data,minScore:Number(floor)});}}>Confirm rule</button>}
    </>}
  </fieldset>;
}
