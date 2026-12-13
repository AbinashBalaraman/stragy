import { z } from 'zod';
import { ApiError, readJson } from './api';
import type { MarketToolName } from '../shared/contracts/market-tools';

export const examples: Record<MarketToolName, [string, Record<string, unknown>]> = {
  market_status: ['Data status', {}],
  market_universes: ['Stock universes', {}],
  market_symbols: ['Find a symbol', {query:'TCS'}],
  market_strategy: ['Strategy templates', {}],
  market_parse: ['Parse a rule', {rule:'RSI(14) above 60'}],
  market_calendar: ['Trading calendar', {date:'2026-07-18'}],
  market_movers: ['Gainers & losers', {universe:'NIFTY_50', date:'2026-07-15', rows:3}],
  market_trends: ['Momentum trends', {universe:'NIFTY_50', date:'2026-07-15', rows:3}],
  market_quote: ['Check quote availability', {tickers:['TCS']}],
  market_series: ['Daily price history', {ticker:'TCS', asOf:'2026-07-15', limit:5}],
  market_scan: ['Screen stocks', {query:'RSI(14) above 50', universe:'NIFTY_50', date:'2026-07-15', maxSymbols:8, limit:3}],
  market_backtest: ['Run a simulation', {template:'reliance_supertrend_ema_volume', ticker:'TCS', start:'2026-06-01', end:'2026-07-15', simulations:15}],
};
const status = z.enum(['ok','unavailable','error','needs_confirmation']);
const output = z.object({
  status, message:z.string().min(1).max(6000), method:z.enum(['direct','native']).optional(),
  result:z.object({
    tool:z.enum(Object.keys(examples) as MarketToolName[]), status,
    evidence:z.object({mode:z.enum(['demo','local','unknown']), asOf:z.iso.date().optional(), source:z.string().max(160).optional(),
      warnings:z.array(z.string().max(2000)).max(20).optional()}).optional(),
    code:z.string().optional(), data:z.record(z.string(),z.unknown()).optional(),
  }).optional(),
});

export async function requestMarketTool(request:string, trusted:boolean, signal:AbortSignal, privateAccess?:string) {
  const headers:Record<string,string> = {'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID()};
  const direct = /^market_/i.test(request);
  if (!direct) {
    if (privateAccess === undefined) throw new ApiError('Choose a direct tool, or unlock private AI in Request options for plain English.');
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(privateAccess) || privateAccess.startsWith('sk-')) throw new ApiError('Use the separate Stragy passphrase, not an API key.');
    headers['X-Stragy-AI-Provider'] = 'openrouter';
    headers['X-Stragy-AI-Consent'] = 'yes';
    headers['X-Stragy-AI-Access'] = privateAccess;
  }
  const data = output.safeParse(await readJson(await fetch('/api/v2/market-tools', {
    method:'POST', mode:'same-origin', redirect:'error', headers, body:JSON.stringify({request, trusted}),
    signal:AbortSignal.any([signal, AbortSignal.timeout(90000)]),
  })));
  if (!data.success || (data.data.result && (data.data.result.status !== data.data.status
    || data.data.method !== (direct ? 'direct' : 'native')
    || (direct && data.data.result.tool !== request.split(/\s+/)[0])))
    || (data.data.status === 'ok' && (!data.data.result?.data || !data.data.result.evidence?.source || data.data.result.evidence.mode === 'unknown'))) {
    throw new ApiError('No verified tool result was returned.');
  }
  return data.data;
}
