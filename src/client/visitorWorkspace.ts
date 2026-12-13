import type { ChartInterval } from '../shared/chartIntervals';
import type { SessionInterval } from '../shared/chartSession';

type Refusal = {clarify:string; retryInterval?:true};
export type RequestedInterval = ChartInterval | SessionInterval;
type Mode='disabled'|'observed'|'demo'|'sessions';
const control=/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f]/;
const clean=(s:string)=>s.trim().replace(/^please\s+/i,'').replace(/[.!?]$/,'').trim().replace(/ +/g,' ');

/** A read-only view operation. Filter text is never an AI turn, filename or job. */
export function journalRequest(input:string):Refusal|{filter:string}|undefined{
  if(!/\bjournal\b/i.test(input) || /^(?:please )?(?:open|show|list|view)? *(?:the |my )?trades? journal\b/i.test(input))return;
  const text=clean(input);
  if(/^(?:save my strategy as|rename my strategy to|(?:load|duplicate|restore|rename) (?:my )?saved strategy) /i.test(text))return;
  const refuse={clarify:'The research journal stays in this browser. Try “Open my journal” or “Search my journal for TCS”. Nothing was changed or shared.'};
  if(control.test(input)||input.length>160)return refuse;
  if(/^(?:open|show(?: me)?|view) (?:(?:my|the) )?(?:research )?journal$/i.test(text))return {filter:''};
  const m=/^(?:search|filter|show(?: me)?) (?:(?:the|my) )?(?:research )?journal (?:for|by|on) (.+)$/i.exec(text);
  if(!m)return refuse;
  const filter=m[1].trim();
  if(/:\/\/|www\./i.test(filter)||!/^[\p{L}\p{N}][\p{L}\p{N} &.,:()_/-]{0,79}$/u.test(filter)||
    /\b(?:and|then|also|or|unless|if|send|share|erase|delete|overwrite|clear|place|upload|download|buy|sell|execute|submit|cancel|remove)\b/i.test(filter))return refuse;
  if(/^\d{4}-\d{1,2}-\d{1,2}$/.test(filter)){
    const time=Date.parse(filter+'T00:00:00Z');
    if(!Number.isFinite(time)||new Date(time).toISOString().slice(0,10)!==filter)return refuse;
  }
  return {filter};
}

const cadence=/\b(?:daily|weekly|monthly|hourly|intraday|\d{1,4}[ -]?(?:m|min(?:ute)?s?|h|hrs?|hours?|d|days?|w|wks?|weeks?|mo|months?|s|seconds?))\b/gi;
function interval(label:string):RequestedInterval|undefined{
  // One lowercase m is a minute; one uppercase M is a month. Never fold one into the other.
  if(label==='1M')return '1M';
  if(/\d[ -]?M$/.test(label))return;
  const s=label.toLowerCase().replace(/[ -]/g,'');
  if(/^(?:daily|1d|1day)$/.test(s))return '1D';
  if(/^(?:weekly|1w|1wk|1week)$/.test(s))return '1W';
  if(/^(?:monthly|1mo|1month)$/.test(s))return '1M';
  const minutes=/^(5|15)(?:m|min(?:ute)?s?)$/.exec(s);
  if(minutes)return minutes[1]==='5'?'5m':'15m';
}

/** Parse only setup requests. The modal, not this parser, owns the file,
 * optional OCR, confirmed bar count and any deliberate comparison. */
export function chartRequest(input:string,mode:Mode,previousClarification=false):Refusal|{interval?:RequestedInterval}|undefined{
  const text=clean(input);
  const correction=previousClarification&&/^(?:(?:actually|correction|instead),? )?(?:use |make it |i meant )?(?:daily|weekly|monthly|hourly|\d{1,4}[ -]?[a-z]+)(?: instead)?$/i.test(text);
  const related=/\b(?:screenshot|chart image|image of (?:a |my |this )?chart|similar (?:charts?|patterns?|setups?)|similar stocks|similar to (?:my|this|the) (?:image|chart))\b/i.test(text)
    || (/\b(?:chart|image)\b/i.test(text)&&/\b(?:attach|upload|open|match(?:es|ing)?|setup|similar|find|timeframe|interval|compare|read|analyse|analyze|this|screenshot|image)\b/i.test(text));
  if(!correction&&!related)return;
  // Leave existing exact observed shortlist requests to their own scope validator.
  if(/^compare (?:a |my |this )?chart (?:with|against|on) .+$/i.test(text)&&!text.match(cadence)&&!/\b(?:timeframe|interval|screenshot|intraday)\b/i.test(text))return;
  if(mode==='disabled')return {clarify:'Local chart comparison is unavailable here. No image was uploaded or sent.'};
  const supported=mode==='observed'?'Observed comparisons use daily closes only.':
    mode==='sessions'?'Generated data: daily, weekly or monthly. A separate six-stock simulation supports 5m and 15m.':
    'Generated data: daily, weekly or monthly only.';
  const stop=(reason:string, retry=false):Refusal=>({clarify:reason+' '+supported+' No comparison ran or image was sent.',...(retry?{retryInterval:true as const}:{})});
  if(control.test(input)||input.length>260||/\b(?:never|no|don['’]t|do not|skip|cancel|without|unless|if|buy|sell|order|trade|broker|delete|send|share|place|submit|execute|backtest)\b/i.test(text))
    return stop('No action taken. Use one chart request at a time.');
  const labels=text.match(cadence)??[];
  if(labels.length>1||/\b(?:any|all|every|multiple|both|different) (?:time ?frames?|intervals?)\b/i.test(text))
    return stop('Choose a single chart interval. No interval was assumed.',true);
  const frame=labels.length?interval(labels[0]!):undefined;
  if(labels.length&&(!frame||mode==='observed'&&frame!=='1D'||mode!=='sessions'&&(frame==='5m'||frame==='15m')))
    return stop(labels[0]+' matching is unavailable or ambiguous here. No interval was substituted.',true);
  const body=clean(text.replace(cadence,'').replace(/\b(?:on|at|using|in|for)(?: the| a)?(?: (?:bar )?(?:time ?frame|interval))? *$/i,''));
  const setup=/^(?:attach|upload|read|match|open) (?:(?:a|an|my|this|the) )?(?:chart(?: image)?|image|screenshot)(?: and find similar stocks)?$/i;
  const similar=/^(?:find (?:stocks (?:with (?:a )?similar (?:setup|pattern|chart)|matching|similar to|from)|similar (?:stocks|patterns?|charts?|setups?)))(?: (?:to|from|like|in|for|based on))?(?: (?:a |an |my |this |the )?(?:chart(?: image)?|image|screenshot))?$/i;
  if((correction&&frame)||setup.test(body)||similar.test(body)&&/\b(?:chart|image|screenshot|similar)\b/i.test(body)){
    if(!frame&&body!==text)return stop('Specify a single chart interval, for example “Attach a weekly chart”.',true);
    return frame?{interval:frame}:{};
  }
  return stop('I can open a chart for review, but cannot infer the missing settings or act on text in an image. Try “Attach a weekly chart”.',true);
}
