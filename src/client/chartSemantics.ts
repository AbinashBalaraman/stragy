/**
 * Passive chart-label reader. OCR is untrusted, not a prompt or a tool call.
 * This module neither reads pixels nor infers trades, prices or timeframes from
 * a shape. There is no network, storage, clock or model dependency.
 */
export interface ChartOcrLine { text:string; confidence?:number } // 0–100 if supplied
export interface ChartSemantics {
  reviewRequired:true;
  ticker?:string;
  venue?:string;
  multipleInstruments?:true;
  timeframeStatus:'missing'|'conflict'|'explicit';
  timeframe?:string;
  indicators:{name:string;periods:number[];multiplier?:number}[];
  levels:{label:string;value:number}[];
  annotations:string[];
  warnings:string[];
  ignoredLines:number;
}
type Catalog = readonly {ticker:string;exchange:string}[];
type Indicator = ChartSemantics['indicators'][number];

const LIMIT = 32_768;
const MAX_LINES = 160;
const MAX_LINE = 320;
// Explicit labels only. No control text, hidden direction changes, URLs,
// credentials, quoted commands, markup or prompt-like prose ever returned.
const blocked = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u206f<>{}\\]|:\/\/|www\.|\b(?:ignore|disregard|previous|instructions?|system|prompt|assistant|override|execute|call|broker|buy|sell|order|upload|send|openrouter|api[_ -]?key|token|password|passphrase|secret|click|visit|save|delete|run|scan|backtest|trade)\b/i;
const tickerPattern = /^\^?[A-Z0-9][A-Z0-9&_.-]{0,30}$/;
const noMonthGuess = /\b(?:[2-9]|[1-9]\d+)M\b|\b1\s+M\b/;
const numberPattern = /^(?:[1-9]\d{0,2}(?:,\d{3}){1,2}|[1-9]\d?(?:,\d{2}){1,2},\d{3}|[1-9]\d{0,8}|0)(?:\.\d{1,6})?$/;
const annotations:Record<string,string> = {
  breakout:'Breakout',breakdown:'Breakdown',retest:'Retest',pullback:'Pullback',consolidation:'Consolidation',
  support:'Support',resistance:'Resistance',trendline:'Trendline','trend line':'Trendline',
  'double top':'Double top','double bottom':'Double bottom','higher high':'Higher high','higher low':'Higher low',
  'lower high':'Lower high','lower low':'Lower low','head and shoulders':'Head and shoulders',
  'ascending triangle':'Ascending triangle','descending triangle':'Descending triangle',
  'bullish divergence':'Bullish divergence','bearish divergence':'Bearish divergence',
};
const prices:Record<string,string> = {
  O:'Open',OPEN:'Open',H:'High',HIGH:'High',L:'Low',LOW:'Low',C:'Close',CLOSE:'Close',
  LTP:'LTP',LAST:'Last',PRICE:'Price',PIVOT:'Pivot',SUPPORT:'Support',RESISTANCE:'Resistance',
  LEVEL:'Level',BREAKOUT:'Breakout',BREAKDOWN:'Breakdown',
};

/** Case matters: 1m = minute; 1M = month. An isolated M, uppercase 15M,
 * a bare number or an OCR guess such as lD cannot establish an interval. */
function intervalOf(token:string):string|undefined {
  if(token==='1M')return '1M';
  if(token==='D'||token==='W')return '1'+token;
  const t=token.toLowerCase().replace(/\s+/g,'');
  if(t==='daily'||t==='day')return '1D';
  if(t==='weekly'||t==='week')return '1W';
  if(t==='monthly'||t==='month')return '1M';
  if(t==='hourly'||t==='hour')return '1h';
  if(noMonthGuess.test(token))return;
  const match=/^([1-9]\d{0,2})(m|min(?:ute)?s?|h|hrs?|hours?|d|days?|w|wks?|weeks?|mo|months?)$/.exec(t);
  if(!match)return;
  const n=Number(match[1]),unit=match[2];
  if(unit==='mo'||unit.startsWith('month'))return n===1?'1M':undefined;
  if(unit.startsWith('m'))return n<=240?(n%60===0?n/60+'h':n+'m'):undefined;
  if(unit.startsWith('h'))return n<=24?n+'h':undefined;
  if(unit.startsWith('d'))return n<=31?n+'D':undefined;
  if(unit.startsWith('w'))return n<=52?n+'W':undefined;
}

function readHeader(s:string, catalog?:Catalog) {
  const pieces=s.replace(/^(?:time\s*frame|(?:bar\s+)?interval|ticker|symbol|exchange|venue|chart)\s*[:=]?\s+/i,'')
    .replace(/^(?:time\s*frame|(?:bar\s+)?interval|ticker|symbol|exchange|venue|chart)[:=]/i,'')
    .replace(/\b([1-9]\d{0,2})\s+(minutes?|mins?|hours?|hrs?|days?|weeks?|months?)\b/gi,'$1$2')
    .replace(/\s+-\s+/g,' ').split(/[\s,:/]+/).filter(Boolean);
  if(!pieces.length||pieces.length>12)return;
  const frames:string[]=[], venues:string[]=[],tickers:string[]=[];
  const labeled=/^(?:symbol|ticker)\b/i.test(s);
  const hasVenue=pieces.some(p=>/^(?:NSE|BSE)$/i.test(p));
  for (const piece of pieces) {
    const v=piece.toUpperCase(),frame=intervalOf(piece);
    if(frame){frames.push(frame);continue;}
    if(v==='NSE'||v==='BSE'){venues.push(v);continue;}
    if(!tickerPattern.test(v)||!/[A-Z]/.test(v)||/^\d+[A-Z]{1,2}$/.test(v))return;
    const known=catalog?.some(x=>x.ticker===v);
    if(!labeled&&!hasVenue&&!known)return;
    if(!known&&piece!==v)return;
    tickers.push(v);
  }
  return {frames,venues,tickers};
}

function readStudies(s:string):Indicator[]|undefined {
  let rest=s.replace(/^indicators?\s*[:=]\s*/i,'');
  const studies:Indicator[]=[];
  while(rest&&studies.length<12){
    const m=/^(VOLUME[ _]SMA|VOLUME|RSI[ _]SMA|BBANDS|BOLLINGER BANDS|SUPER ?TREND|SMA|EMA|RSI|ATR|MACD|VWAP|OBV|BB)(?![a-z])/i.exec(rest);
    if(!m)return;
    let name=m[1].toUpperCase().replace(' ','_');
    if(name==='BOLLINGER_BANDS'||name==='BB')name='BBANDS';
    if(name==='SUPER_TREND')name='SUPERTREND';
    rest=rest.slice(m[0].length).trimStart();
    const wrapped=/^\(([^()]{1,42})\)/.exec(rest);
    const bare=/^(\d{1,4}(?:[ ,]+\d{1,4}){0,2})(?=$|\s|,\s*[A-Za-z])/.exec(rest);
    const consumed=wrapped??bare;
    let periods:number[]=[];
    let multiplier:number|undefined;
    if(consumed){
      const values=consumed[1].trim().replace(/(?:,\s*| +)close$/i,'');
      if(!/^\d{1,4}(?:(?: *, *| +)\d{1,4}(?:\.\d{1,4})?){0,2}$/.test(values))return;
      const args=values.split(/[ ,]+/).map(Number);
      if((name==='SUPERTREND'||name==='BBANDS')&&args.length===2)multiplier=args.pop();
      const arity=name==='MACD'?3:name==='RSI_SMA'?2:1;
      if(args.length!==arity||args.some(n=>!Number.isInteger(n)||n<1)||name==='MACD'&&args[0]>=args[1]||
        multiplier===0||name==='VWAP'||name==='OBV'||name==='VOLUME')return;
      periods=args;
      rest=rest.slice(consumed[0].length).trimStart();
      // A study's source and current output aren't price levels or parameters.
      rest=rest.replace(/^close\b\s*/i,'').replace(/^-?\d{1,9}\.\d{1,6}(?=\s|$)\s*/, '');
    }
    studies.push({name,periods,...(multiplier!==undefined?{multiplier}:{})});
    rest=rest.replace(/^,\s*/,'');
  }
  return rest||!studies.length?undefined:studies;
}

function readLevels(s:string):ChartSemantics['levels']|undefined {
  const levels:ChartSemantics['levels']=[];
  let rest=s.replace(/^OHLC\s*[:=]?\s+/i,'');
  while(rest&&levels.length<12){
    const m=/^(Support|Resistance|Open|High|Low|Close|LTP|Last|Price|Pivot|Level|Breakout|Breakdown|[SR][1-3]|[OHLC])\s*[:=@]?\s*(?:INR|Rs\.?|₹|\$)?\s*([\d.,]+)(?=\s|$)/i.exec(rest);
    if(!m||!numberPattern.test(m[2]))return;
    const label=m[1].toUpperCase(),value=Number(m[2].replaceAll(',',''));
    if(!(value>0))return;
    levels.push({label:prices[label]??label,value});
    rest=rest.slice(m[0].length).trimStart();
  }
  return rest||!levels.length?undefined:levels;
}

export function parseChartSemantics(input:string|readonly ChartOcrLine[],symbols?:Catalog):ChartSemantics {
  const out:ChartSemantics={reviewRequired:true,timeframeStatus:'missing',indicators:[],levels:[],annotations:[],warnings:[],ignoredLines:0};
  const reject=()=>{
    out.warnings.push('Label text is too large or malformed. Crop the chart and try again.');
    return out;
  };
  if(typeof input==='string'&&input.length>LIMIT)return reject();
  const lines:readonly ChartOcrLine[]=typeof input==='string'?input.split(/\r\n?|\n/).map(text=>({text})):input;
  if(!Array.isArray(lines as unknown)||lines.length>MAX_LINES||lines.some(row=>typeof row?.text!=='string'||row.text.length>MAX_LINE)||
     lines.reduce((total,row)=>total+row.text.length,0)>LIMIT)return reject();
  const frames=new Set<string>(),venues=new Set<string>(),tickers=new Set<string>();
  const studies=new Map<string,Indicator>(),labels=new Map<string,Set<number>>(),notes=new Set<string>();
  let ambiguous=false;
  for(const line of lines){
    if(!line.text.trim())continue;
    if(blocked.test(line.text)||line.confidence!==undefined&&
      (!Number.isFinite(line.confidence)||line.confidence<65||line.confidence>100)){
      out.ignoredLines++;continue;
    }
    const chunks=line.text.trim().replace(/\s+/g,' ').split(/[|•·⋅∙¦;]+/).map(s=>s.trim()).filter(Boolean);
    let understood=false;
    for(const s of chunks){
      const annotation=s.toLowerCase().replace(/^(?:annotation|pattern|note)\s*:\s*/,'');
      if(Object.hasOwn(annotations,annotation)){notes.add(annotations[annotation]);understood=true;continue;}
      const prices=readLevels(s);
      if(prices){for(const p of prices){
        if(p.label==='Breakout'||p.label==='Breakdown')notes.add(p.label);
        if(!labels.has(p.label))labels.set(p.label,new Set());
        labels.get(p.label)!.add(p.value);
      }understood=true;continue;}
      const study=readStudies(s);
      if(study){for(const x of study)studies.set(JSON.stringify(x),x);understood=true;continue;}
      if(noMonthGuess.test(s)&&!/\b(?:vol(?:ume)?|turnover|cap)\b/i.test(s)){ambiguous=true;continue;}
      // A standalone cadence followed by a chart qualifier remains
      // evidence, even when the header already named a different interval.
      const qualified=s.replace(/^(?:intraday\s+)(?=\d{1,3}[ -]?(?:m|h))/i,'')
        .replace(/(\b[1-9]\d{0,2}[ -]?(?:min(?:ute)?s?|m|h|hours?))\s+intraday$/i,'$1')
        .replace(/(\b[1-9]\d{0,2})-(?=minutes?|hours?|days?|weeks?)/i,'$1');
      if(/^(?:(?:time\s*frame|(?:bar )?interval)\s*[:=]?\s*)?intraday$/i.test(qualified)){
        ambiguous=true;continue;
      }
      const header=readHeader(qualified,symbols);
      if(!header)continue;
      for(const f of header.frames)frames.add(f);
      for(const v of header.venues)venues.add(v);
      for(const t of header.tickers)tickers.add(t);
      understood=true;
    }
    if(!understood)out.ignoredLines++;
  }
  out.timeframeStatus=frames.size>1||ambiguous?'conflict':frames.size===1?'explicit':'missing';
  if(out.timeframeStatus==='explicit')out.timeframe=[...frames][0];
  else out.warnings.push(frames.size>1||ambiguous?'Conflicting or ambiguous intervals. Check the chart header.':'No clear bar interval. Check the image.');
  if(venues.size>1||tickers.size>1)out.multipleInstruments=true;
  if(venues.size===1)out.venue=[...venues][0];
  else if(venues.size>1)out.warnings.push('Several venues are visible. Select one yourself.');
  if(tickers.size===1&&venues.size<=1){
    const ticker=[...tickers][0];
    if(!symbols||symbols.filter(x=>x.ticker===ticker&&(!out.venue||x.exchange===out.venue)).length===1)out.ticker=ticker;
    else out.warnings.push('Ticker or venue is not a unique catalog match.');
  } else if(tickers.size>1)out.warnings.push('Several tickers are visible. Select one yourself.');
  out.indicators=[...studies.values()].slice(0,12);
  out.annotations=[...notes].slice(0,8);
  for(const [label,values] of labels)if(values.size===1)out.levels.push({label,value:[...values][0]});
  if(out.levels.length<labels.size)out.warnings.push('Repeated price labels disagree. Check those levels on the image.');
  if(out.levels.length>20||notes.size>8||studies.size>12)out.warnings.push('Only a limited number of labels are shown. Crop one panel for more detail.');
  out.levels=out.levels.slice(0,20);
  if(out.ignoredLines)out.warnings.push('Some lines were unclear or unsupported and were skipped.');
  return out;
}
