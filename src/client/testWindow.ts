import type {RunRequestOptions} from './api';

export type TestWindow = {start:string; end:string; capital:string};
export const defaultWindow:TestWindow={start:'',end:'',capital:'100000'};
export const demoBounds = {start:'2024-01-01', end:'2026-09-30'} as const;
const validDate=(value:string)=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))
  &&new Date(value).toISOString().slice(0,10)===value;

/** Only the Builder owns these bounds. Blank endpoints let the engine choose the
 * available sessions. Do not pass an end as a strict asOf: holidays may precede it. */
export function checkWindow(input:TestWindow,demo:boolean):{ok:true;options:RunRequestOptions}|{ok:false;error:string}{
  const {start,end,capital}=input;
  if(!/^\d+(?:\.\d{1,2})?$/.test(capital)||+capital<100||+capital>1e9)
    return {ok:false,error:'Use starting capital from ₹100 to ₹1,00,00,00,000, with up to two decimal places.'};
  if ((start&&!validDate(start))||(end&&!validDate(end)))
    return {ok:false,error:'Enter valid calendar dates or clear the dates for all available history.'};
  if (start && end && start>end) return {ok:false,error:'Start must be on or before the end date.'};
  if (demo && [start,end].some(x=>x&&(x<demoBounds.start||x>demoBounds.end)))
    return {ok:false,error:'Generated sessions cover 1 Jan 2024 to 30 Sep 2026 only.'};
  return {ok:true,options:{
    ...(start?{start}:{}),...(end?{end}:{}),...(+capital!==100000?{initialCapital:+capital}:{})
  }};
}
