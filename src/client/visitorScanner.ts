import { NSE_SYMBOLS } from '../shared/data/symbols';

/** Exact, local scanner commands from the visitor, never from model output. */
export const SCANNER_TABS = {
  movers: 'Top Gainers & Losers',
  volume_52w: 'Volume Shockers & 52W Radar',
  derivatives_oi: 'Derivatives OI & PCR',
  option_chain: 'Option Chain & Greeks',
  volume_profile: 'Volume Profile & VWAP',
  gtt_bracket: 'GTT Bracket & Trailing SL',
  basis_spreads: 'Basis & Calendar Spreads',
  breadth_sectors: 'Market Breadth & Heatmap',
  trends: 'Technical Regimes',
  strategy_matches: 'Strategy Matches',
} as const;
export type VisitorScannerTab = keyof typeof SCANNER_TABS;
export type VisitorScannerUniverse = 'ALL'|'NSE'|'BSE'|'NIFTY_50'|'BANK_NIFTY'|'NIFTY_IT'|
  'NIFTY_AUTO'|'NIFTY_PHARMA'|'NIFTY_METAL'|'NIFTY_FMCG'|'BSE_SENSEX'|'POPULAR_INDICES';
export type VisitorScannerFilter = 'ALL'|'BULLISH'|'OVERSOLD'|'BREAKOUT'|'GOLDEN_CROSS';
export type VisitorScannerScope = {
  tab: VisitorScannerTab; universe: VisitorScannerUniverse; date: string;
  trendFilter: VisitorScannerFilter; search: string; page: number;
};
export type VisitorModelPanel = 'option_chain'|'volume_profile'|'gtt_bracket';
export type VisitorModelSymbol = {symbolId:number;ticker:string};
export type VisitorGttPrefill = {capitalAllocated:number;riskPct:number;rewardRatio:number;trailPct:number};
type ModelOptions = {modelRefresh?:true; modelPrefill?:VisitorGttPrefill};
export type VisitorModelSelection = {tab:VisitorModelPanel;symbol:VisitorModelSymbol} & ModelOptions;
export type VisitorScannerFocus = 'gainers'|'losers'|'volume'|'highs'|'lows'|'sectors';
type ViewSelection = {kind:'view';focus?:VisitorScannerFocus;volumeMeaning?:'surges-only';modelSymbol?:VisitorModelSymbol} & ModelOptions & Partial<Omit<VisitorScannerScope,'page'>> & {page?:number|'next'|'previous'};
export type VisitorScannerSelection = ViewSelection |
  {kind:'calendar'} | ({kind:'row'} & ({ticker:string}|{match:number}));
export type VisitorScannerRow = {symbolId:number; ticker:string; asOf:string};
export const DEFAULT_VISITOR_SCANNER_SCOPE: Readonly<VisitorScannerScope> = Object.freeze({
  tab:'movers', universe:'NIFTY_50', date:'', trendFilter:'ALL', search:'', page:1,
});

export function applyVisitorScannerView(current: VisitorScannerScope, action: VisitorScannerSelection): VisitorScannerScope {
  if (action.kind !== 'view') return current;
  const {page} = action;
  const next = {...current};
  if (action.tab !== undefined) next.tab = action.tab;
  if (action.universe !== undefined) next.universe = action.universe;
  if (action.date !== undefined) next.date = action.date;
  if (action.trendFilter !== undefined) next.trendFilter = action.trendFilter;
  if (action.search !== undefined) next.search = action.search;
  const changed = next.universe !== current.universe || next.date !== current.date ||
    next.trendFilter !== current.trendFilter || next.search !== current.search;
  const prev = changed ? 1 : current.page;
  next.page = Math.max(1, Math.min(100,page === 'next' ? prev+1 : page === 'previous' ? prev-1 : page ?? prev));
  return next;
}

const universes: Readonly<Partial<Record<string,VisitorScannerUniverse>>> = {
  all:'ALL', 'all markets':'ALL', 'nse + bse':'ALL', nse:'NSE', 'all nse stocks':'NSE', bse:'BSE', 'all bse stocks':'BSE',
  'nifty 50':'NIFTY_50', nifty50:'NIFTY_50', 'bank nifty':'BANK_NIFTY', banknifty:'BANK_NIFTY', 'nifty bank':'BANK_NIFTY',
  'nifty it':'NIFTY_IT', 'nifty auto':'NIFTY_AUTO', 'nifty pharma':'NIFTY_PHARMA', 'nifty metal':'NIFTY_METAL',
  'nifty fmcg':'NIFTY_FMCG', 'bse sensex':'BSE_SENSEX', 'bse sensex 30':'BSE_SENSEX', 'sensex':'BSE_SENSEX',
  'popular indices':'POPULAR_INDICES', 'major indices':'POPULAR_INDICES',
};
const tabs: Readonly<Partial<Record<string,VisitorScannerTab>>> = {
  ...Object.fromEntries(Object.entries(SCANNER_TABS).map(([tab,label]) => [label.toLowerCase(),tab])),
  'market watch':'movers', 'movers':'movers', 'top gainers':'movers', 'top losers':'movers', 'gainers and losers':'movers',
  'volume shockers':'volume_52w', 'volume surges':'volume_52w', 'top volume':'volume_52w',
  '52w radar':'volume_52w', '52-week radar':'volume_52w', '52-week highs':'volume_52w', '52-week lows':'volume_52w',
  'derivatives':'derivatives_oi', 'derivatives oi':'derivatives_oi', 'option chain':'option_chain',
  'volume profile':'volume_profile', 'gtt calculator':'gtt_bracket', 'basis spreads':'basis_spreads',
  'market breadth':'breadth_sectors', 'sector heatmap':'breadth_sectors',
  'trends':'trends', 'strategy matches':'strategy_matches', 'matches':'strategy_matches',
};
const modelTabs: Readonly<Record<string,VisitorModelPanel>> = {
  'option chain':'option_chain', 'option chain & greeks':'option_chain',
  'volume profile':'volume_profile', 'volume profile & vwap':'volume_profile',
  'gtt calculator':'gtt_bracket', 'gtt bracket':'gtt_bracket', 'bracket risk calculator':'gtt_bracket',
};

/** Models are opt-in, use the app's bundled pickers, and never infer a ticker or exchange. */
function exactModelSymbol(tab: VisitorModelPanel, ticker: string): VisitorModelSymbol | undefined {
  const matches = NSE_SYMBOLS.filter(s => s.ticker === ticker &&
    (tab === 'option_chain' ? typeof s.lotSize === 'number' && s.lotSize > 0 : !s.ticker.startsWith('^')));
  if (matches.length !== 1) return;
  return {symbolId:matches[0].id,ticker:matches[0].ticker};
}

// Model commands never fall through to an ordinary market or strategy scan,
// even when a missing ticker makes a request invalid.
export function hasVisitorModelIntent(selection: VisitorScannerSelection | undefined): boolean {
  return selection?.kind === 'view' && ('modelSymbol' in selection || 'modelRefresh' in selection || 'modelPrefill' in selection);
}

// Match the visible slider ticks, not the wider server schema. Never adjust a
// user's number silently, allow a side/preview flag, or interpret it as an order.
function validPrefill(value: VisitorGttPrefill): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 4 ||
      !['capitalAllocated','riskPct','rewardRatio','trailPct'].every(key => Object.hasOwn(value,key))) return false;
  const {capitalAllocated,riskPct,rewardRatio,trailPct} = value;
  return Number.isSafeInteger(capitalAllocated) && capitalAllocated >= 1 && capitalAllocated <= 100000000 &&
    Number.isFinite(riskPct) && riskPct >= 0.5 && riskPct <= 5 && Number.isInteger(riskPct*10) &&
    Number.isFinite(rewardRatio) && rewardRatio >= 1 && rewardRatio <= 5 && Number.isInteger(rewardRatio*4) &&
    Number.isFinite(trailPct) && trailPct >= 0.2 && trailPct <= 2 && Number.isInteger(trailPct*10);
}

export function scannerVisitorModel(selection: VisitorScannerSelection | undefined): VisitorModelSelection | undefined {
  if (selection?.kind !== 'view' || !selection.modelSymbol ||
      (selection.tab !== 'option_chain' && selection.tab !== 'volume_profile' && selection.tab !== 'gtt_bracket') ||
      selection.date !== undefined || selection.universe !== undefined || selection.focus !== undefined ||
      selection.volumeMeaning !== undefined || selection.search !== undefined || selection.trendFilter !== undefined ||
      selection.page !== undefined) return;
  const symbol = exactModelSymbol(selection.tab,selection.modelSymbol.ticker);
  if (!symbol || symbol.symbolId !== selection.modelSymbol.symbolId ||
      Object.keys(selection).some(key => !['kind','modelSymbol','tab','modelRefresh','modelPrefill'].includes(key))) return;
  if ('modelRefresh' in selection) {
    if (selection.modelRefresh !== true || selection.tab === 'gtt_bracket' || 'modelPrefill' in selection) return;
    return {tab:selection.tab,symbol,modelRefresh:true};
  }
  if ('modelPrefill' in selection) {
    if (selection.tab !== 'gtt_bracket' || !selection.modelPrefill || !validPrefill(selection.modelPrefill)) return;
    return {tab:selection.tab,symbol,modelPrefill:{...selection.modelPrefill}};
  }
  return {tab:selection.tab,symbol};
}

const focuses: Readonly<Partial<Record<string,VisitorScannerFocus>>> = {
  'top gainers':'gainers', 'top losers':'losers', 'volume shockers':'volume', 'volume surges':'volume',
  'top volume':'volume', '52-week highs':'highs', '52-week lows':'lows', 'sector heatmap':'sectors',
};
const filters: Readonly<Partial<Record<string,VisitorScannerFilter>>> = {
  all:'ALL', 'all regimes':'ALL', bullish:'BULLISH', 'strong bullish':'BULLISH',
  oversold:'OVERSOLD', 'rsi < 40 dip':'OVERSOLD', breakout:'BREAKOUT', 'golden cross':'GOLDEN_CROSS',
};
const ownValue = <T>(records: Readonly<Partial<Record<string,T>>>, key: string) => Object.hasOwn(records,key) ? records[key] : undefined;
const dateWords = 'today|latest(?: available(?: cutoff)?)?|[0-9]{4}-[0-9]{2}-[0-9]{2}';
const dateTail = new RegExp(' (?:as of|through) (' + dateWords + ')$','i');
const formLabel = (value: string) => value.toLowerCase().replace(/_/g,' ').trim();
const response = (selection: VisitorScannerSelection) => ({selection});
const clarify = (message: string) => ({clarify:message});
const exactDate = (value: string) => {
  if (/^(?:today|latest(?: available(?: cutoff)?)?)$/.test(value)) return '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const parsed = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0,10) === value ? value : undefined;
};
const ask = 'Choose one scanner panel, stock universe, or cutoff in YYYY-MM-DD format. Nothing changed.';

/** Plain market research prompts such as “Show NIFTY_50 top gainers” go to market tools, not navigation. */
export function visitorScanner(text: string): {selection:VisitorScannerSelection}|{clarify:string}|null {
  if (typeof text !== 'string') return null;
  const sample = text.slice(0,300).toLowerCase();
  const explicit = /\b(?:market watch|scanner)\b/.test(sample) &&
    /^(?:(?:please|do not|don['’]t|never)\s+)*(?:open|show|switch|set|change|clear|filter|search|reset|refresh|prefill|review|choose|select|next|previous|close)\b/.test(sample.trim());
  if (!explicit) return null;
  if (text.length > 260 || /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069;?]/.test(text) ||
    /^(?:please\s+)?(?:do not|don['’]t|never)\s/i.test(text.trim()) ||
    /\b(?:and (?:then )?|then |also )(?:run|backtest|place|submit|buy|sell|open|clear|update|delete|send|transfer|trade|load)\b|\b(?:if|unless|provided that)\s/i.test(text)) {
    return clarify('Send one direct scanner action without a condition or a second instruction. Nothing changed.');
  }
  const line = text.trim().replace(/^please\s+/i,'').replace(/[.!]+$/,'').toLowerCase().replace(/ {2,}/g,' ');
  if (/^prefill\b/.test(line)) {
    const fields = /^prefill (?:the )?demo gtt calculator for ([a-z0-9][a-z0-9&._-]{0,29}) in (?:the )?(?:market )?scanner with capital (?:₹ ?)?([1-9]\d{0,8}), ?risk (\d(?:\.\d{1,2})?)%, ?reward (\d(?:\.\d{1,2})?)r, ?trail (\d(?:\.\d{1,2})?)%$/.exec(line);
    if (!fields) return clarify('Give all four demo inputs, e.g. “Prefill demo GTT calculator for TCS in Scanner with capital 80000, risk 1.2%, reward 2.5R, trail 0.6%”. No preview or order.');
    const modelSymbol = exactModelSymbol('gtt_bracket',fields[1].toUpperCase());
    if (!modelSymbol) return clarify('Choose one exact demo stock ticker. No preview or order.');
    const modelPrefill = {capitalAllocated:Number(fields[2]),riskPct:Number(fields[3]),rewardRatio:Number(fields[4]),trailPct:Number(fields[5])};
    if (!validPrefill(modelPrefill)) return clarify('Use whole rupees from 1 to 100000000, risk 0.5–5% and trail 0.2–2% in 0.1 steps, reward 1–5R in 0.25 steps. Nothing changed.');
    return response({kind:'view',tab:'gtt_bracket',modelSymbol,modelPrefill});
  }
  const modeled = /^(?:open|show|refresh) (?:the )?(?:demo|modeled) ([a-z &]+?) for ([a-z^][a-z0-9^&._-]{0,29}) in (?:the )?(?:market )?scanner$/.exec(line);
  const selectModeled = /^(?:select|choose) ([a-z^][a-z0-9^&._-]{0,29}) for (?:the )?(?:demo|modeled) ([a-z &]+?) in (?:the )?(?:market )?scanner$/.exec(line);
  if (modeled || selectModeled) {
    const label = (modeled?.[1] ?? selectModeled![2]).replace(/ and /g,' & ');
    const tab = ownValue(modelTabs,label);
    const refresh = line.startsWith('refresh ');
    if (refresh && tab !== 'option_chain' && tab !== 'volume_profile') return clarify('Refresh supports only the demo option chain or volume profile for one exact ticker. No data was requested.');
    if (!tab) return clarify('Choose one demo model: option chain, volume profile, or GTT calculator. No data was requested.');
    const modelSymbol = exactModelSymbol(tab,(modeled?.[2] ?? selectModeled![1]).toUpperCase());
    return modelSymbol ? response({kind:'view',tab,modelSymbol,...(refresh ? {modelRefresh:true as const} : {})}) : clarify(
      'Use one exact eligible ticker shown in that demo model’s picker. No data was requested.');
  }
  if (/^(?:open|show) (?:the )?(?:(?:market )?scanner calendar|calendar in (?:the )?(?:market )?scanner)$/.test(line)) {
    return response({kind:'calendar'});
  }
  const row = /^(?:review|choose) (?:(?:the )?scanner match ([1-9]|[12]\d|3[0-5])|([a-z^][a-z0-9^&._-]{0,29}) in (?:the )?(?:market )?scanner)$/.exec(line);
  if (row) return response(row[1] ? {kind:'row',match:Number(row[1])} : {kind:'row',ticker:row[2].toUpperCase()});
  if (/^refresh\b/.test(line)) return clarify('Name one ticker and demo model, e.g. “Refresh demo option chain for TCS in Scanner”. No data was requested.');
  const scope = /^(?:set|switch) (?:the )?(?:(?:market )?scanner|market watch) universe to (.+)$/.exec(line);
  if (scope) {
    const universe = ownValue(universes,formLabel(scope[1]));
    return universe ? response({kind:'view',universe}) : clarify('Choose one configured universe from Market Scanner. Nothing changed.');
  }
  const cutoff = /^(?:set|change) (?:the )?(?:(?:market )?scanner|market watch) (?:date|cutoff)(?: to)? (.+)$/.exec(line);
  if (cutoff || /^reset (?:the )?(?:(?:market )?scanner|market watch) to latest(?: available(?: cutoff)?)?$/.test(line)) {
    const date = cutoff ? exactDate(cutoff[1]) : '';
    return date === undefined ? clarify('Choose a valid YYYY-MM-DD cutoff or say “Reset scanner to latest”. Nothing changed.')
      : response({kind:'view',date});
  }
  const filter = /^(?:filter|set) (?:the )?scanner (?:trend|trends|regime|regimes)(?: filter)? to (.+)$/.exec(line);
  if (filter) {
    const trendFilter = ownValue(filters,formLabel(filter[1]));
    return trendFilter ? response({kind:'view',tab:'trends',trendFilter})
      : clarify('Choose All Regimes, Bullish, Oversold, Breakout, or Golden Cross. Nothing changed.');
  }
  const search = /^search (?:the )?scanner (?:trends|regimes) for ([a-z0-9^][a-z0-9^& ._-]{0,59})$/.exec(line);
  if (search || /^clear (?:the )?scanner (?:trends|trend|regime) search$/.test(line)) {
    return response({kind:'view',tab:'trends',search:search?.[1] ?? ''});
  }
  const page = /^(?:show|open) (?:the )?scanner (?:trend|regime) page ([1-9][0-9]?)$/.exec(line);
  if (page || /^(?:next|previous) scanner (?:trend|regime) page$/.test(line)) {
    return response({kind:'view',tab:'trends',page:page ? Number(page[1]) : line.startsWith('next') ? 'next' : 'previous'});
  }

  const dateMatch = dateTail.exec(line) ?? / (today)$/.exec(line);
  const first = dateMatch ? line.slice(0,-dateMatch[0].length) : line;
  const scopeMatch = / for (.+)$/.exec(first);
  const target = scopeMatch ? first.slice(0,-scopeMatch[0].length) : first;
  const panel = /^(?:open|show) (?:the )?(.+?)(?: tab)? in (?:the )?(?:market )?scanner$/.exec(target)
    ?? /^(?:open|show) (?:the )?(?:market )?scanner (.+?)(?: tab)?$/.exec(target)
    ?? /^switch (?:the )?(?:market )?scanner to (.+?)(?: tab)?$/.exec(target);
  const marketWatch = /^(?:open|show) (?:the )?market watch$/.test(target);
  const scanner = /^(?:open|show) (?:the )?(?:market )?scanner$/.test(target);
  if (panel || marketWatch || scanner) {
    const tab = marketWatch ? 'movers' : panel ? ownValue(tabs,formLabel(panel[1]).replace(/ and /g,' & ')) ?? ownValue(tabs,formLabel(panel[1])) : undefined;
    const universe = scopeMatch ? ownValue(universes,formLabel(scopeMatch[1])) : undefined;
    const date = dateMatch ? exactDate(dateMatch[1]) : undefined;
    if ((panel && !tab) || (scopeMatch && !universe) || (dateMatch && date === undefined)) return clarify(ask);
    const focus = panel ? ownValue(focuses,formLabel(panel[1])) : undefined;
    const volumeMeaning = panel && formLabel(panel[1]) === 'top volume' ? 'surges-only' : undefined;
    return response({kind:'view',...(tab ? {tab} : {}),...(focus ? {focus} : {}),...(volumeMeaning ? {volumeMeaning} : {}),...(universe ? {universe} : {}),...(date === undefined ? {} : {date})});
  }
  return clarify(ask);
}
