import { parseMarketToolCall, type MarketToolCall } from '../shared/contracts/market-tools';
import type { MarketUniverseType } from '../shared/data/symbols';
import { STRATEGY_TEMPLATES } from '../shared/strategy/templates';

export type VisitorMarketIntent = {request:string}|{clarify:string}|null;

// Direct commands still pass through the same server validation and local-job
// permission checks as the tool menu. Never dispatch a partially parsed clause.
function direct({name,args}:MarketToolCall): VisitorMarketIntent {
  const checked=parseMarketToolCall(name,args);
  if (!checked.success) return {clarify:'Check the requested dates, counts and limits. Use YYYY-MM-DD dates in chronological order.'};
  return {request:checked.data.name+' '+JSON.stringify(checked.data.args)};
}

const date=String.raw`\d{4}-\d{2}-\d{2}`;
const symbol=String.raw`[A-Za-z0-9][A-Za-z0-9&_-]{0,36}`;
const universe=String.raw`(?:nifty[ _]?50|bank[ _]?nifty|nifty[ _](?:it|auto|pharma|metal|fmcg)|bse[ _]sensex|nse|bse)`;
const onDate='(?: (?:on|as of|through) ('+date+'))?';
const full=(pattern:string)=>new RegExp('^'+pattern+'$','i');
const names=(raw:string)=>raw.toUpperCase().replace(/ /g,'_').replace(/^NIFTY50$/,'NIFTY_50').replace(/^BANKNIFTY$/,'BANK_NIFTY') as MarketUniverseType;
const timeRange='(?: from ('+date+') (?:through|to|until) ('+date+'))?';
const show='(?:(?:show(?: me)?|list|give me|check|what are|what is) (?:the )?)?';
const ranked=full(show+'(?:top (\\d{1,2}) )?('+universe+') (?:top (\\d{1,2}) )?(gainers|losers|gainers & losers|gainers and losers|movers|breadth|market breadth|momentum trends|trends)'+onDate);
const closing=full('(?:how did ('+symbol+') close|(?:show(?: me)?|what was) (?:the )?(?:closing price|close) (?:for|of) ('+symbol+'))'+onDate);
const history=full(show+'(?:daily |price |daily price )?(?:history|bars|candles) for ('+symbol+')(?: (?:as of|through) ('+date+'))?(?: (?:limit|last) (\\d{1,4})(?: (?:bars|days|sessions))?)?');
const quote=full(show+'(?:a )?(?:(?:live |real-time )?quote|(?:live|current|real-time) price)(?: for| of)? ('+symbol+')');
const quoteAfter=full(show+'('+symbol+")(?:['’]s)? (?:live|current|real-time) (?:price|quote)");
const reverseRanks=full(show+'(gainers|losers|movers|trends|market breadth|breadth) (?:for|in|of) (?:the )?('+universe+')'+onDate);
const priceWindow=full(show+'(?:daily |price |daily price )?history for ('+symbol+') from ('+date+') (?:through|to|until) ('+date+')');
const shortWindow=full(show+'(?:the )?last (\\d{1,4}) (?:daily )?(?:bars|candles|sessions|closes) for ('+symbol+')'+onDate);
const scan=full('(?:run (?:a )?)?(?:scan|screen) ('+universe+')(?: symbol ids? (\\d{1,8}(?:, ?\\d{1,8}){0,99}))? (?:for|where|with) (.+?)'+onDate+'(?: first (\\d{1,3}) symbols)?(?: limit (\\d{1,3}))?');
const backtest=full('(?:run (?:a )?)?(?:backtest|simulate) (?:the )?(?:template )?([a-z][a-z0-9_-]{0,119})(?: template)? (?:for|on) ('+symbol+')'+timeRange+'(?: with (\\d{1,3}) simulations?)?');
const comparison=String.raw`(?: (?:is )?(?:above|below|over|under|at least|at most) | *(?:>=|<=|>|<) *)`;
const rsi=full(String.raw`rsi(?: *\( *(\d{1,3}) *\)| *(\d{1,3}))?`+comparison+String.raw`(\d{1,3}(?:\.\d{1,4})?)`);
const average=String.raw`(?:[es]ma(?: *\( *\d{1,3} *\)| \d{1,3})|\d{1,3}[- ]day [es]ma)`;
const price='(?:close|closing price|'+average+')';
const moving=full(price+'(?:'+comparison+'| crosses (?:above|below) )'+price);

function rule(raw:string) {
  const match=rsi.exec(raw);
  if(match) {
    const period=Number(match[1]??match[2]??14);
    return period>=2 && period<=252 && Number(match[3])<=100;
  }
  return moving.test(raw) && /[es]ma/i.test(raw) && (raw.match(/\d+/g)??[]).every(n=>Number(n)>=2 && Number(n)<=252);
}

const templateId=(s:string)=>STRATEGY_TEMPLATES.find(template=>template.id.toLowerCase()===s.toLowerCase())?.id;
const chooseTemplate={clarify:'Use an exact template ID from “Show strategy templates” and a ticker, for example “Backtest reliance_supertrend_ema_volume on TCS”.'};

// The UI supplies one successful local read from this chat, never a model
// message. A correction can change only the named field in that same read.
function correctRead(text:string,previous?:string): VisitorMarketIntent {
  if(!previous || previous.length>1024)return null;
  const old=/^(market_[a-z_]+) (\{[^\n]*\})$/.exec(previous);
  if(!old)return null;
  const parsed=parseMarketToolCall(old[1],old[2]);
  if(!parsed.success)return null;
  const call=parsed.data;
  const prefix='(?:actually,? |(?:no,? )?i meant |(?:use |change (?:it|the date) to )|what about |how about |same (?:for|on) |(?:instead,? )|(?:on |as of ))';
  const day=full(prefix+'(?:on |as of )?('+date+')(?: instead)?').exec(text);
  if(day){
    if(call.name==='market_calendar')return direct({name:call.name,args:{date:day[1]}});
    if(call.name==='market_movers'||call.name==='market_trends')return direct({name:call.name,args:{...call.args,date:day[1]}});
    if(call.name==='market_series'){
      if(call.args.start||call.args.end)return {clarify:'Give the full replacement date range for this history request.'};
      return direct({name:call.name,args:{...call.args,asOf:day[1]}});
    }
    return null;
  }
  const changeScope=full(prefix+'(?:for )?('+universe+')(?: instead)?').exec(text);
  if(changeScope && (call.name==='market_movers'||call.name==='market_trends')){
    return direct({name:call.name,args:{...call.args,universe:names(changeScope[1])}});
  }
  const change=full('(?:actually,? |(?:no,? )?i meant |use |what about |how about |same for |instead,? )(?:for )?('+symbol+')(?: instead)?').exec(text);
  if(change && /^[a-z]/i.test(change[1]) && !/^(?:this|that|it|today|yesterday|tomorrow|them|later|now|me|another|mine|confirm|cancel|admin|portfolio|upload|sell|buy|stop|password|account|instead|before|after|not|if|no|yes|order|login|backtest|scan|market_.*)$/i.test(change[1])){
    const ticker=change[1].toUpperCase();
    if(call.name==='market_series' && call.args.ticker && call.args.symbolId===undefined)return direct({name:call.name,args:{...call.args,ticker}});
    if(call.name==='market_symbols')return direct({name:call.name,args:{...call.args,query:ticker}});
  }
  return null;
}

export function parseVisitorMarketIntent(text:string, previousRequest?:string): VisitorMarketIntent {
  if(typeof text!=='string' || text.length>512 || /[\r\n;{}]|^\s*(?:\/|market_)/i.test(text))return null;
  const s=text.trim().replace(/[.!?]$/,'').trim().replace(/[ \t]+/g,' ').replace(/^please /i,'');
  const correction=correctRead(s,previousRequest);
  if(correction)return correction;
  if(!s || /\b(?:if|when|unless|not|never|no|without|before|after|then|later|except|exclude|only|instead|wait|cancel|stop|preview|confirm|review|do not|don['’]t|or|also|portfolio|admin|account|settings|login|credentials|password|passphrase|apikey|api key|buy|sell|order|trade|delete|upload|publish|post)\b/i.test(s))return null;
  if(/^(?:how (?:fresh|current|recent|old) is (?:the |your )?(?:market )?data|when was (?:the )?(?:market )?data (?:last )?updated|(?:show me |check )?(?:market )?data freshness|is (?:the |your )?(?:market )?data (?:fresh|live|up to date))$/i.test(s))return direct({name:'market_status',args:{}});
  if(/^what does (?:the )?(?:market )?data freshness look like$/i.test(s))return direct({name:'market_status',args:{}});
  const pair=full(show+'(?:live|real-time|current) prices? (?:of|for) ('+symbol+') and ('+symbol+')').exec(s);
  if(pair)return direct({name:'market_quote',args:{tickers:[pair[1].toUpperCase(),pair[2].toUpperCase()]}});
  const combined=full(show+'top (\\d{1,2}) gainers (?:and|&) losers (?:in|for) ('+universe+')(?: (today)| on ('+date+'))?').exec(s);
  if(combined){
    if(combined[3])return {clarify:'Today’s market rankings need verified current prices. For a dated example, specify “on YYYY-MM-DD” instead. No live ranking was assumed.'};
    return direct({name:'market_movers',args:{universe:names(combined[2]),rows:Number(combined[1]),date:combined[4]}});
  }
  const months=full(show+'('+symbol+') daily (?:bars|history|candles) for the last (\\d{1,2}) months?').exec(s);
  if(months)return {clarify:'Which start and end dates should the '+months[1].toUpperCase()+' series use? Try “Show price history for '+months[1].toUpperCase()+' from YYYY-MM-DD to YYYY-MM-DD”. No calendar range was guessed.'};
  if(full(show+'(?:market |data |market data )status').test(s))return direct({name:'market_status',args:{}});
  if(full(show+'(?:supported |stock |market )?universes').test(s))return direct({name:'market_universes',args:{}});
  const find=/^(?:find|look up|search for|show me) (?:the )?(?:ticker|symbol)(?: for)? ([a-z0-9&._-]{1,40})$/i.exec(s);
  if(find)return direct({name:'market_symbols',args:{query:find[1].toUpperCase()}});
  if(full(show+'(?:strategy |backtest )?templates').test(s))return direct({name:'market_strategy',args:{}});
  const template=/^(?:show|open|describe) (?:the )?(?:strategy )?template ([a-z0-9_-]+)$/i.exec(s);
  if(template){
    const id=templateId(template[1]);
    return id?direct({name:'market_strategy',args:{id}}):chooseTemplate;
  }
  const parse=/^parse (?:the )?(?:rule )?(.+)$/i.exec(s);
  if(parse && rule(parse[1]))return direct({name:'market_parse',args:{rule:parse[1]}});
  const calendar=full(show+'(?:trading|market) calendar(?: (?:for |on )?('+date+'|today|yesterday))?').exec(s)
    ??full('(?:is|was) ('+date+'|today|yesterday) a trading day').exec(s);
  if(calendar)return direct({name:'market_calendar',args:{date:calendar[1]?.toLowerCase()}});
  const combinedSectors=full(show+'sector breadth and (?:the )?momentum leaders in ('+universe+')'+onDate).exec(s);
  if(combinedSectors)return direct({name:'market_trends',args:{universe:names(combinedSectors[1]),date:combinedSectors[2]}});
  const threshold=full('which ('+universe+') (?:stocks|names) (?:have|show) (rsi(?:\\(\\d{1,3}\\))? (?:above|below) \\d{1,3}(?:\\.\\d{1,4})?)'+onDate).exec(s);
  if(threshold && rule(threshold[2])){
    const query=threshold[2].replace(/^rsi /i,'RSI(14) ');
    const scope=names(threshold[1]);
    if(!threshold[3])return {clarify:'Which completed daily session? For a 14-session RSI, try “Scan '+scope+' for '+query+' on YYYY-MM-DD”. I did not assume a current reading.'};
    return direct({name:'market_scan',args:{universe:scope,query,date:threshold[3]}});
  }
  const ranks=ranked.exec(s);
  if(ranks){
    if(ranks[1]&&ranks[3])return null;
    const count=ranks[1]??ranks[3];
    return direct({name:/trends/i.test(ranks[4])?'market_trends':'market_movers',
      args:{universe:names(ranks[2]),date:ranks[5],rows:count?Number(count):undefined}});
  }
  const reverse=reverseRanks.exec(s);
  if(reverse)return direct({name:/trends/i.test(reverse[1])?'market_trends':'market_movers',args:{universe:names(reverse[2]),date:reverse[3]}});
  const live=quote.exec(s)??quoteAfter.exec(s);
  if(live)return direct({name:'market_quote',args:{tickers:[live[1].toUpperCase()]}});
  const close=closing.exec(s);
  if(close)return direct({name:'market_series',args:{ticker:(close[1]??close[2]).toUpperCase(),asOf:close[3],limit:1}});
  const window=priceWindow.exec(s);
  if(window)return direct({name:'market_series',args:{ticker:window[1].toUpperCase(),start:window[2],end:window[3]}});
  const recent=shortWindow.exec(s);
  if(recent)return direct({name:'market_series',args:{ticker:recent[2].toUpperCase(),limit:Number(recent[1]),asOf:recent[3]}});
  const series=history.exec(s);
  if(series)return direct({name:'market_series',args:{ticker:series[1].toUpperCase(),asOf:series[2],limit:series[3]?Number(series[3]):undefined}});
  const daily=/ on (?:the )?daily timeframe$/i;
  const screen=scan.exec(s.replace(daily,''));
  if(screen && rule(screen[3])){
    if(screen[2]&&screen[5])return null;
    if(!screen[4]&&!daily.test(s))return {clarify:'Which cutoff should this scan use? Add “on YYYY-MM-DD” after the rule.'};
    return direct({name:'market_scan',args:{universe:names(screen[1]),query:screen[3],date:screen[4],
      symbolIds:screen[2]?.split(',').map(Number),maxSymbols:screen[5]?Number(screen[5]):undefined,limit:screen[6]?Number(screen[6]):undefined}});
  }
  const run=backtest.exec(s);
  if(run){
    const template=templateId(run[1]);
    if(!template)return /\btemplate\b/i.test(s)||run[1].includes('_')?chooseTemplate:null;
    return direct({name:'market_backtest',args:{template,ticker:run[2].toUpperCase(),start:run[3],end:run[4],simulations:run[5]?Number(run[5]):undefined}});
  }
  return null;
}
