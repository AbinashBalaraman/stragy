import { ALL_SYMBOLS, filterSymbolsByUniverse, type MarketUniverseType } from './data/symbols';

// A fixed, explicitly illustrative 50-name cohort for chart demos only.
// Catalog aliases align with the existing mapping test for the repository's
// 2026-10-15 roster snapshot. This is NOT dated or live index membership:
// generated windows use earlier weekdays. Never pass this ID to a provider.
export const CHART_50 = 'CHART_50_DEMO';
export type ChartBasket = MarketUniverseType | typeof CHART_50;
const tickers = [
  'ADANIENT','ADANIPORTS','APOLLOHOSP','ASIANPAINT','AXISBANK','BSE','BAJAJ-AUTO','BAJFINANCE','BAJAJFINSV','BEL',
  'BHARTIARTL','CIPLA','COALINDIA','DRREDDY','EICHERMOT','ZOMATO','GRASIM','HCLTECH','HDFCBANK','HDFCLIFE',
  'HINDALCO','HINDUNILVR','ICICIBANK','ITC','INFY','INDIGO','JSWSTEEL','JIOFIN','KOTAKBANK','LT',
  'M&M','MARUTI','MAXHEALTH','NTPC','NESTLEIND','ONGC','POWERGRID','RELIANCE','SBILIFE','SHRIRAMFIN',
  'SBIN','SUNPHARMA','TCS','TATACONSUM','TMPV','TATASTEEL','TECHM','TITAN','TRENT','ULTRACEMCO',
] as const;
const cohort = new Set<string>(tickers);

export function chartMembers(group:ChartBasket) {
  if(group===CHART_50){
    const members=ALL_SYMBOLS.filter(row=>row.exchange==='NSE'&&cohort.has(row.ticker));
    if(members.length!==50 || new Set(members.map(m=>m.ticker)).size!==50 ||
      new Set(members.map(m=>m.id)).size!==50) return [];
    return members;
  }
  return filterSymbolsByUniverse(group).filter(row=>group==='POPULAR_INDICES'||!row.ticker.startsWith('^'));
}
