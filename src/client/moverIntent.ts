import { z } from 'zod';
import { parseMarketToolCall, type MarketToolArgs } from '../shared/contracts/market-tools';
import { filterSymbolsByUniverse, UNIVERSE_OPTIONS, type MarketUniverseType } from '../shared/data/symbols';
import type { VisitorMarketIntent } from './visitorMarketIntent';

// Validate the full request, not just a few words. A missing index can use
// the demo default; an unsupported index must never silently become it.
const aliases = new Map<string,MarketUniverseType>();
for (const {id} of UNIVERSE_OPTIONS) {
  aliases.set(id.toLowerCase().replaceAll('_',' '),id);
  aliases.set(id.toLowerCase().replaceAll('_',''),id);
}
aliases.set('nifty bank','BANK_NIFTY');
aliases.set('niftybank','BANK_NIFTY');
aliases.set('sensex','BSE_SENSEX');
aliases.set('sensex 30','BSE_SENSEX');
aliases.set('bse sensex 30','BSE_SENSEX');
aliases.set('all markets','ALL');
aliases.set('major indices','POPULAR_INDICES');
for (const id of ['NIFTY_IT','NIFTY_AUTO','NIFTY_METAL','NIFTY_FMCG','NIFTY_PHARMA'] as const)
  aliases.set(id.slice(6).toLowerCase(),id);
const scopes = new RegExp('\\b(' + [...aliases.keys()].sort((a,b)=>b.length-a.length).join('|') + ')\\b','g');
const clarify = (clarify:string) => ({clarify});
const scopeHint = 'Which supported index or exchange should I rank? Try NSE, NIFTY 50, NIFTY IT or Bank Nifty. No other scope was substituted.';
const day = z.iso.date();
const countHint = 'Choose 1 to 10 rows per list. No ranking was run.';
const phrase = /\b(?:gainers?(?: (?:and|&) (?:top )?losers?)?|losers?(?: (?:and|&) (?:top )?gainers?)?|movers|winners|gained (?:the )?most|rose (?:the )?most|lost (?:the )?most|fell (?:the )?most)\b/g;
const correction=/^(?:same (?:request )?(?:for|on|in)|(?:what|how) about|actually,?|i meant|instead,?|use|change (?:it|the date) to|on|as of) /i;
export type MoverSide='gainers'|'losers'|'both';
// Keep the visible side alongside the last verified lookup, never as a tool
// argument or global. A fresh generic “movers” request explicitly resets it.
export function moverSide(text:string,previousSide:MoverSide='both'):MoverSide {
  const line=text.trim().replace(/^\/market\s+/i,'').replace(/^please\s+/i,'');
  const gain=/\b(?:gainers?|winners|rose|gained)\b/i.test(line);
  const loss=/\b(?:losers?|fell|lost)\b/i.test(line);
  if(gain || loss)return gain&&loss?'both':gain?'gainers':'losers';
  return correction.test(line)&&!/\bmovers\b/i.test(line)?previousSide:'both';
}

function priorMovers(previous?:string) {
  if (!previous?.startsWith('market_movers ') || previous.length>512) return;
  const result=parseMarketToolCall('market_movers',previous.slice('market_movers '.length));
  if (result.success && result.data.name==='market_movers') return result.data.args;
}

export function parseMoverIntent(text:string, previous?:string):VisitorMarketIntent {
  if (!text || text.length>512 || /^\s*\/|\bmarket_[a-z_]+/i.test(text)) return null;
  let s=text.trim().toLowerCase().replace(/[.!?]+$/,'').replace(/[_ ]+/g,' ').replace(/([a-z])-(?=[a-z0-9])/g,'$1 ')
    .replace(/^please /,'').replace(/today['’]s/g,'today').replace(/\b(?:all|whole|entire|full) (?:the )?(nse|bse)\b/g,'$1');
  const prior=priorMovers(previous);
  const prefix=correction.exec(s);
  const follow=!!prior && !!prefix;
  const direction=s.match(phrase);
  if (!direction && !follow) return null;
  if (/[\u0000-\u001f;{}]/.test(text) || /\b(?:never|not|don['’]t|without|no|except|if|unless|only|then|also|or|before|after|instead of|exclude|cancel|buy|sell|order|trade|publish|delete|save|run|scan|backtest|build|create|send)\b/.test(s))
    return clarify('Ask for one standalone ranking, with one scope and one date. Nothing was run.');
  if (direction && direction.length!==1) return clarify(scopeHint);
  if (follow) s=s.slice(prefix![0].length).replace(/ instead$/,'');
  const dates=s.match(/\b(?:today|now|latest|current|\d{4}-\d{2}-\d{2})\b/g) ?? [];
  if (dates.length>1) return clarify('Choose just one date or “today”. No ranking was run.');
  const date=dates[0];
  if (date && /^\d/.test(date) && !day.safeParse(date).success) return clarify('Use a valid date in YYYY-MM-DD format.');
  s=s.replace(/\b(?:today|now|latest|current|\d{4}-\d{2}-\d{2})\b/g,' ').replace(phrase,' ');
  const matches:string[]=s.match(scopes) ?? [];
  if (matches.length>1) return clarify(scopeHint);
  const universe=matches.length ? aliases.get(matches[0]) : follow ? prior.universe : 'NIFTY_50';
  s=s.replace(scopes,' ').replace(/\s+/g,' ').trim();
  if (/\b(?:yesterday|tomorrow|last week|last month|intraday|weekly|monthly|\d+ ?(?:min|minutes?|hours?|m|h))\b/.test(s))
    return clarify('Rankings need a daily close. Choose one date in YYYY-MM-DD format. No ranking was run.');
  // Resolve an unsupported index, including its numeric suffix, before interpreting row limits.
  const rest=s.replace(/\b(?:please|what['’]s|what|are|is|were|who|which|can|could|you|give|tell|show|find|list|check|get|me|the|of|on|as|in|for|across|from|at|index|market|stocks|shares|by|percentage|change|biggest|best|worst|leading|top|first|limit|\d+)\b/g,'').trim();
  if (rest) return clarify(scopeHint);
  const counts:string[]=s.match(/\b\d+\b/g) ?? [];
  if (counts.length>1 || (counts.length && (+counts[0]<1 || +counts[0]>10))) return clarify(countHint);
  if (counts.length && !/\b(?:top|first|limit) \d+\b|^\d+$/.test(s)) return clarify(countHint);
  if (follow && !matches.length && !date && !counts.length && !direction) return clarify(scopeHint);
  const args:MarketToolArgs<'market_movers'>={
    ...(follow ? prior : {}),universe:universe ?? 'NIFTY_50',
    ...(counts.length ? {rows:Number(counts[0])} : direction && /^(gainer|loser)$/.test(direction[0]) ? {rows:1} : {}),
  };
  if (date) {
    if (/^\d/.test(date)) args.date=date;
    else delete args.date;
  }
  const checked=parseMarketToolCall('market_movers',args);
  return checked.success ? {request:'market_movers '+JSON.stringify(checked.data.args)} : clarify(scopeHint);
}

const source=z.literal('DETERMINISTIC_DEMO_V1');
const rows=z.array(z.object({
  id:z.int().positive(),ticker:z.string().regex(/^\^?[A-Za-z0-9][A-Za-z0-9&._-]{0,39}$/),date:day,changePercent:z.number().finite(),dataBasis:source,
})).max(10);
const receipt=z.object({
  tool:z.literal('market_movers'),status:z.literal('ok'),
  evidence:z.object({mode:z.literal('demo'),source,asOf:day}),
  data:z.object({
    mode:z.literal('demo'),source,universe:z.string(),asOf:day,comparisonDate:day,requestedDate:day.nullable(),
    membership:z.object({basis:z.literal('bundled_catalog'),verified:z.literal(false),nominalCount:z.int().positive().nullable()}),
    coverage:z.object({catalog:z.int().positive(),evaluated:z.int().positive(),sample:z.boolean()}),
    topGainers:rows,topLosers:rows,rowsPerListLimit:z.int().min(1).max(10),
    marketBreadth:z.object({advances:z.int().nonnegative(),declines:z.int().nonnegative(),unchanged:z.int().nonnegative()}),
  }),
});
const failure='I could not verify the ranking, scope or session. No list is shown.';

/** Only validated demo tool results can supply a list. */
export function formatMoverResult(text:string, result:unknown, request?:string, previousSide:MoverSide='both'):string|null {
  if (!result || typeof result!=='object' || !('tool' in result) || result.tool!=='market_movers'
    || !('status' in result) || result.status!=='ok') return null;
  const checked=receipt.safeParse(result);
  if (!checked.success) return failure;
  const {data:d,evidence}=checked.data, c=d.coverage, b=d.marketBreadth;
  const inferred=parseMoverIntent(text.replace(/^\/market\s+/i,''));
  const expected=priorMovers(request) ?? priorMovers(inferred && 'request' in inferred ? inferred.request : undefined);
  if (!UNIVERSE_OPTIONS.some(x=>x.id===d.universe) || d.asOf!==evidence.asOf || d.comparisonDate>=d.asOf ||
      c.evaluated>c.catalog || c.sample!==(c.evaluated<c.catalog) || b.advances+b.declines+b.unchanged!==c.evaluated ||
      (expected && ((expected.universe ?? 'NIFTY_50')!==d.universe || (expected.date ?? null)!==d.requestedDate || (expected.rows ?? 5)!==d.rowsPerListLimit)) ||
      d.topGainers.length!==Math.min(b.advances,d.rowsPerListLimit) || d.topLosers.length!==Math.min(b.declines,d.rowsPerListLimit)) return failure;
  const members=filterSymbolsByUniverse(d.universe as MarketUniverseType)
    .filter(s=>d.universe==='POPULAR_INDICES' || !s.ticker.startsWith('^'));
  const nominal=d.universe==='NIFTY_50'?50:d.universe==='BSE_SENSEX'?30:null;
  if (members.length!==c.catalog || nominal!==d.membership.nominalCount) return failure;
  const basket=['NSE','BSE','ALL'].includes(d.universe)
    ? 'simulated catalog of '+c.catalog+'; not verified exchange listings.'
    : 'simulated basket of '+c.catalog+'; not '+(d.universe==='POPULAR_INDICES'
      ? 'observed index prices.' : 'the '+(nominal ?? 'actual')+' index constituents.')
      +(d.universe==='BANK_NIFTY'?' May include non-bank stocks.':'');
  const seen=new Set<string>();
  for (const [group,sign] of [[d.topGainers,1],[d.topLosers,-1]] as const) {
    let last=Infinity, lastId=0;
    for (const row of group) {
      const magnitude=row.changePercent*sign;
      if (row.date!==d.asOf || magnitude<=0 || magnitude>last || (magnitude===last && row.id<=lastId) ||
          !members.some(s=>s.id===row.id && s.ticker===row.ticker) || seen.has(row.ticker)) return failure;
      seen.add(row.ticker); last=magnitude; lastId=row.id;
    }
  }
  if (d.requestedDate && d.asOf!==d.requestedDate)
    return 'No exact demo session for '+d.requestedDate+'. The preceding generated session is '+d.asOf+'. Ask for that date to see the ranking.';
  const display=(label:string,list:z.infer<typeof rows>)=>label+':\n'+(list.map((r,i)=>
    (i+1)+'. '+r.ticker+'  '+(r.changePercent>0?'+':'')+r.changePercent.toFixed(2)+'%').join('\n') || 'None in this sample.');
  const side=moverSide(text,previousSide);
  return [
    d.requestedDate ? 'Illustrative demo only, not observed market prices.' : 'Today’s live ranking is unavailable. Illustrative demo only, not today’s prices.',
    d.universe.replaceAll('_',' ')+' · '+basket,
    d.asOf+' vs '+d.comparisonDate+' · '+c.evaluated+'/'+c.catalog+' evaluated'+
      (c.sample?' (partial sample, not the full market).':'.'),
    ...(side!=='losers' ? [display('Gainers',d.topGainers)] : []),
    ...(side!=='gainers' ? [display('Losers',d.topLosers)] : []),
    'Breadth: '+b.advances+' advanced, '+b.declines+' declined, '+b.unchanged+' unchanged.',
  ].join('\n');
}
