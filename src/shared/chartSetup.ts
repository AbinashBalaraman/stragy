import { minmax, resample } from './chartScore';

export type Setup = { label: string; detail: string; turns: number[] };
const unclear: Setup = { label: 'Mixed movement', detail: 'There is no single clear pattern. Compare the outline rather than assuming a setup.', turns: [] };

/** Describe relative geometry only. These are conservative, auditable shape
 * labels, not price levels, an inferred interval, confidence or advice. */
export function chartSetup(input: readonly number[]): Setup {
  if (input.length < 16 || input.length > 128 || input.some(x => !Number.isFinite(x))) return unclear;
  const line = minmax(resample(input));
  if (!line) return unclear;
  const series = line.map((v,i) => i === 0 || i === line.length - 1 ? v : (line[i-1] + 2*v + line[i+1])/4);
  const last = series.length - 1;
  // Confirm a turn only when the line reverses by 18% of its visible range.
  const turns: number[] = [];
  let side = 0, peak = 0, trough = 0;
  for (let i=1; i<=last; ++i) {
    const v=series[i];
    if (v >= series[peak]) peak=i;
    if (v <= series[trough]) trough=i;
    if (side >= 0 && series[peak]-v >= .18) {
      if (side > 0) turns.push(peak);
      side=-1; trough=i;
    } else if (side <= 0 && v-series[trough] >= .18) {
      if (side < 0) turns.push(trough);
      side=1; peak=i;
    }
  }
  const position=(i:number)=>Math.round(100*i/last)+'%';
  const change=series[last]-series[0];
  if (turns.length === 3) {
    const [a,b,c]=turns, first=series[a], mid=series[b], second=series[c];
    const pattern = mid>first ? 1 : -1;
    if (a>=3 && b-a>=4 && c-b>=4 && last-c>=3 && Math.abs(first-second)<=.16 &&
      pattern*(series[0]-first)>.25 && pattern*(mid-first)>.32 &&
      pattern*(mid-second)>.32 && pattern*(series[last]-second)>.25) {
      return {label: pattern > 0 ? 'W · double bottom' : 'M · double top',
        detail: 'Two similar '+(pattern>0?'lows':'highs')+' at '+position(a)+' and '+position(c)+' of the width, separated by a reversal.',turns};
    }
  }
  if (turns.length === 1) {
    const at=turns[0], pivot=series[at];
    if (at>=5 && at<=last-5 && Math.min(Math.abs(pivot-series[0]),Math.abs(pivot-series[last]))>=.28) {
      const bottom=pivot<series[0];
      return {label:bottom?'V · recovery':'Peak and pullback',detail:'The line '+(bottom?'falls then rises':'rises then falls')+
        ', turning at '+position(at)+' of the chart width.', turns};
    }
  }
  if (turns.length === 2) {
    const [a,b] = turns;
    const sign=series[a]>series[b]?1:-1;
    if(a>=4 && b-a>=4 && last-b>=4 && sign*change>.45 &&
      sign*(series[last]-series[a])>.04 && sign*(series[b]-series[0])>.04) {
      return {label:sign>0?'Pullback and recovery':'Bounce and decline',
        detail:'An initial '+(sign>0?'rise':'fall')+' briefly reverses, then moves past the first turn.',turns};
    }
  }
  const variation=series.slice(1).reduce((sum,v,i)=>sum+Math.abs(v-series[i]),0);
  if (turns.length<=2 && Math.abs(change)>.55 && Math.abs(change)/variation>.48)
    return {label:change>0?'Rising trend':'Falling trend',
      detail:'The line ends distinctly '+(change>0?'above':'below')+' its start, with limited counter-movement.',turns};
  return unclear;
}
