import { parseMarketToolCall, type MarketToolCall } from '../shared/contracts/market-tools';
import { parseVisitorMarketIntent, type VisitorMarketIntent } from './visitorMarketIntent';
import { parseMoverIntent } from './moverIntent';

// A follow-up can carry exactly one successful read's fields. It cannot
// inherit a job, authorization, draft, chart, conversation or provider data.
export function visitorIntent(input:string, previous?:string): VisitorMarketIntent {
  const text=input.trim().replace(/^\/market\s+/i,'').replace(/^same request (for|on) /i,'same $1 ');
  if(/^market_/i.test(text))return null;
  return parseMoverIntent(text,previous) ?? parseVisitorMarketIntent(naturalScan(text),previous);
}
export function checkedIntent(intent:VisitorMarketIntent):MarketToolCall|undefined {
  if(!intent || !('request' in intent))return;
  const i=intent.request.indexOf(' ');
  const parsed=parseMarketToolCall(intent.request.slice(0,i),intent.request.slice(i+1));
  return parsed.success ? parsed.data : undefined;
}

// Re-parse the fully resolved sentence on the server as well. If even a
// single field would be lost (e.g. cacheOnly or symbolId), stay direct.
export function readSentence(call?:MarketToolCall):string|undefined {
  if(!call)return;
  let text:string;
  if(call.name==='market_movers'){
    const {rows,universe,date}=call.args;
    text='Show '+(rows?'top '+rows+' ':'')+'movers for '+universe+(date?' on '+date:'')+'.';
  } else if(call.name==='market_series'){
    const {ticker,start,end,asOf,limit}=call.args;
    text='Show price history for '+ticker+(start && end?' from '+start+' to '+end:'')+
      (asOf?' as of '+asOf:'')+(limit?' last '+limit+' bars':'')+'.';
  } else return;
  const replay=checkedIntent(visitorIntent(text));
  if(replay && replay.name===call.name && JSON.stringify(replay.args)===JSON.stringify(call.args))return text;
}

export function blockConditionalJob(input:string) {
  return !/^market_/i.test(input.trim()) && /\b(?:scan|screen|backtest|simulate)\b/i.test(input) &&
    /\b(?:not|no|never|without|won't|don['’]t|hold|pause|wait|stop|confirm|confirmation|cancel|unless|before|after\s+approval|preview|review|only\s+if|later|if|when)\b/i.test(input);
}

// Convert only an entire, bounded comparison. No partial match on "if",
// missing dates, intraday periods, multiple rules or additional actions.
const months='January February March April May June July August September October November December'.split(' ');
const numbers='zero one two three four five six seven eight nine ten'.split(' ');
function naturalScan(text:string) {
  if(text.length>512||/[\r\n]/.test(text))return text;
  const hit=/^(?:(?:could|can|would) you |please )?(?:find|list|show|screen)(?: me)?(?: up to)? (\d+|one|two|three|four|five|six|seven|eight|nine|ten) (?:companies|stocks|shares) (?:in|on|from) (?:the )?([a-z0-9_ ]{2,25}?) (?:that |which )?closed (above|below) (?:their |the |its )?(\d{1,3})[- ]day (simple moving average|exponential moving average|SMA|EMA) (?:on|as of) (?:(\d{4}-\d{2}-\d{2})|([a-z]+) (\d{1,2}),? (\d{4}))[.!?]?$/i.exec(text);
  if(!hit)return text;
  const [,count,scope,side,period,average,iso,month,day,year]=hit;
  const n=/^\d+$/.test(count)?Number(count):numbers.indexOf(count.toLowerCase());
  const m=months.findIndex(full=>full.toLowerCase()===(month??'').toLowerCase())+1;
  if(!iso&&!m)return text;
  const date=iso??year+'-'+String(m).padStart(2,'0')+'-'+day.padStart(2,'0');
  return 'Scan '+scope+' for close '+side.toLowerCase()+' '+(/^e/i.test(average)?'EMA':'SMA')+'('+period+') on '+date+' limit '+n;
}
