import React, { useState } from 'react';
import { ChartNoAxesCombined } from 'lucide-react';
import { ChartModelRead } from './ChartModelRead';
import { chartSetup } from '../../client/chartSetup';
import { UNIVERSE_OPTIONS } from '../../shared/data/symbols';
import { chartMembers, CHART_50 } from '../../shared/chartBaskets';
import { SIM_SCOPE } from '../../shared/chartSimulation';

type PlotProps = {
  values: number[];
  source: 'line'|'candles'|'manual';
  coverage?: number;
  isolated?: boolean;
  bars?: number;
  explain: string;
};

export function ChartPlot({values,source,coverage,isolated,bars,explain}:PlotProps) {
  const setup=chartSetup(values);
  const x=(i:number)=>6+228*i/(values.length-1), y=(v:number)=>69-62*v;
  return <section aria-label="Interpreted chart setup" className="chart-plot">
    <div className="chart-plot-name">
      <small><ChartNoAxesCombined size={14} aria-hidden="true"/> {source==='manual'?'Your outline':'Possible pattern'}</small>
      <h3>{setup.label}</h3>
      <p>{setup.detail}</p>
    </div>
    <svg viewBox="0 0 240 76" role="img" aria-label="Interpreted shape" preserveAspectRatio="xMidYMid meet">
      {[7,38,69].map(py=><line key={py} x1="6" x2="234" y1={py} y2={py} stroke="#c3d7d5" strokeDasharray="3 3"/>)}
      <polyline points={values.map((v,i)=>x(i)+','+y(v)).join(' ')} fill="none"
        stroke="#067563" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke"/>
      {setup.turns.map(i=><circle key={i} cx={x(i)} cy={y(values[i])} r="3.5" fill="#fff" stroke="#c34420" strokeWidth="2"/>)}
    </svg>
    <div className="chart-plot-note">
      <p>{explain}</p>
      <ChartModelRead values={values}/>
      {bars&&<p>Possible {bars}-candle shape from the price panel. Verify it above, or crop or draw your own.</p>}
      {isolated&&<p className="chart-notice">Only the colored layer was readable. Check that this is the price plot, not a study.</p>}
      <details>
        <summary>How was the outline read?</summary>
        <p>The geometric label uses only the outline, not a vision model. {coverage!==undefined?Math.round(coverage*100)+'% of the plot width was traced. ':''}
          The outline uses 48 relative heights. A turn needs a reversal of at least 18% of the visible height after smoothing.
          The description is tentative, not a forecast or a measured price change.</p>
      </details>
    </div>
  </section>;
}

export function ChartScope({selected,daily,simulation,disabled,onChange}:{
  selected:string; daily:boolean; simulation:boolean; disabled:boolean; onChange:(scope:string)=>void;
}) {
  const scope=UNIVERSE_OPTIONS.find(option=>option.id===selected);
  const members=scope?chartMembers(scope.id==='NIFTY_50'?CHART_50:scope.id).length:0;
  return <div className="chart-scope">
    <div role="group" aria-label="Quick chart scope">
      <button type="button" disabled={disabled} aria-pressed={selected==='NIFTY_50'} onClick={()=>onChange('NIFTY_50')}>Nifty 50 demo</button>
      <button type="button" disabled={disabled||!simulation||!daily} aria-pressed={selected===SIM_SCOPE}
        onClick={()=>onChange(SIM_SCOPE)}>Full simulation · 2,051</button>
    </div>
    {(!simulation||!daily)&&<p>Full simulation: daily bars in the isolated lab only.</p>}
    {scope&&<p>{scope.id==='NIFTY_50'?'Fixed demo group · ':''}
      {members>200?'Only the first 200 of '+members+' bundled stocks can be checked, in ID order. Not a full scan.':
        members+' illustrative stocks in this basket. Membership is not verified.'}</p>}
  </div>;
}

/** This filter acts only on the returned top set. The receipt and journal
 * still describe the entire comparison, and never a second market scan. */
export function ChartMatches({query,matches,children,filtered}:{
  filtered?:boolean;
  query:number[];matches:readonly {trace:number[]}[];children:React.ReactNode;
}) {
  const [onlySame,setOnlySame]=useState(false);
  const setup=chartSetup(query).label;
  if(!matches.length)return null;
  const typed=!filtered&&setup!=='Mixed movement';
  const same=matches.map(row=>chartSetup(row.trace).label===setup);
  return <>
    {typed&&<label className="chart-check">
      <input type="checkbox" checked={onlySame} onChange={e=>setOnlySame(e.target.checked)}/>
      Only {setup} · {same.filter(Boolean).length} of the {matches.length} returned shapes
    </label>}
    {typed&&onlySame&&!same.some(Boolean)&&<p role="status">None of the returned shapes share this label. Other instruments were not checked for this label.</p>}
    <div className="chart-match-grid">
      {React.Children.toArray(children).filter((_,i)=>!typed||!onlySame||same[i])}
    </div>
  </>;
}
