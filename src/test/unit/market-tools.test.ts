import { describe, expect, it } from 'vitest';
import { STRATEGY_TEMPLATES } from '../../shared/strategy/templates';
import { MARKET_TOOL_NAMES, marketToolDefinitions, parseMarketToolCall, type MarketToolName } from '../../shared/contracts/market-tools';

const strategy = STRATEGY_TEMPLATES[0].strategy;
const calls: Record<MarketToolName, unknown> = {
  market_status: {},
  market_universes: {},
  market_symbols: { query: 'Reliance Industries', limit: 10 },
  market_strategy: { id: STRATEGY_TEMPLATES[0].id },
  market_parse: { rule: 'RSI below 30', symbolId: 7 },
  market_calendar: { date: 'yesterday' },
  market_movers: { universe: 'NIFTY_50', date: '2026-09-30', rows: 5, cacheOnly: true },
  market_trends: { universe: 'NSE', rows: 8 },
  market_quote: { tickers: ['TCS'], symbolIds: [7] },
  market_series: { ticker: 'RELIANCE', start: '2025-01-01', asOf: '2026-09-30' },
  market_scan: { strategy: JSON.stringify(strategy), universe: 'NSE', cacheOnly: true, fullCatalog: true, bhavcopyOverlay: true, maxSymbols: 2500 },
  market_backtest: { strategy, ticker: 'INFY', start: '2025-01-01', end: '2026-09-30', simulations: 100 },
};

describe('Stragy market tool boundary', () => {
  it('exports exactly the twelve expected tools and serializable, closed definitions', () => {
    expect(new Set(MARKET_TOOL_NAMES)).toEqual(new Set(Object.keys(calls)));
    const defs = marketToolDefinitions();
    expect(defs).toHaveLength(12);
    expect(defs.map(x => x.function.name)).toEqual(MARKET_TOOL_NAMES);
    expect(defs.every(x => x.function.parameters.additionalProperties === false)).toBe(true);
    expect(JSON.stringify(defs)).not.toMatch(/api.?key|http:\/\/|https:\/\/(?!json-schema)/i);
  });

  it.each(MARKET_TOOL_NAMES)('validates direct and native JSON arguments for %s', name => {
    expect(parseMarketToolCall(name, calls[name])).toMatchObject({ success: true, data: { name } });
    expect(parseMarketToolCall(name, JSON.stringify(calls[name]))).toMatchObject({ success: true, data: { name } });
    expect(parseMarketToolCall(name, { ...calls[name] as object, url: 'https://example.invalid' })).toMatchObject({ success: false });
  });

  it.each([
    ['market_status', '{"__proto__":{"status":"ok"}}'], ['market_quote', {}],
    ['market_quote', { tickers: ['TCS', 'tcs'] }], ['market_quote', { tickers: ['TCS'], symbolIds: [1,2,3,4,5,6,7,8,9,10] }],
    ['market_calendar', { date: '2026-02-31' }], ['market_series', { ticker: 'TCS', start: '2026-10-01', end: '2026-09-30' }],
    ['market_series', { ticker: 'TCS', start: '2026-01-01', limit: 2001 }], ['market_series', { ticker: 'TCS', asOf: 'yesterday' }],
    ['market_movers', { rows: 11 }], ['market_trends', { universe: 'UNSUPPORTED' }], ['market_symbols', { query: '', limit: 5 }],
    ['market_scan', { query: 'RSI', symbolIds: [] }],
    ['market_scan', { query: 'RSI', symbolIds: [7], cacheOnly: true, refreshSymbols: true }],
    ['market_scan', { query: 'RSI', unset: true }], ['market_scan', { query: 'RSI', universe: 'ALL', fullCatalog: true }],
    ['market_scan', { query: 'RSI', universe: 'NIFTY_50', cacheOnly: true, fullCatalog: true }],
    ['market_scan', { query: 'RSI', bhavcopyOverlay: true }], ['market_scan', { query: 'RSI', maxSymbols: 201 }],
    ['market_scan', { query: 'RSI', symbolIds: [7], symbolOffset: 1 }],
    ['market_backtest', { strategy, ticker: 'TCS', symbolId: 7 }],
    ['market_backtest', { strategy, template: 'another_template' }], ['market_backtest', { strategy: '{' }],
    ['market_backtest', { strategy: { ...strategy, universe: { ...strategy.universe, timeframe: '5m' } } }],
    ['market_backtest', { strategy, simulations: 501 }], ['market_backtest', { strategy, url: '/api/forbidden' }],
  ])('fails closed for invalid %s input', (name, payload) => {
    expect(parseMarketToolCall(name, payload)).toMatchObject({ success: false, error: { code: 'INVALID_TOOL_ARGUMENTS' } });
  });

  it.each(['constructor', '__proto__', 'market_order', 'shell', 'http_fetch'])('rejects unregistered tools: %s', name => {
    expect(parseMarketToolCall(name, {})).toMatchObject({ success: false, error: { code: 'UNKNOWN_TOOL' } });
  });

  it('rejects malformed and oversized input without echoing it', () => {
    const tooLarge = 'a'.repeat(70_000);
    expect(parseMarketToolCall('market_strategy', tooLarge)).toEqual({
      success: false, error: { code: 'INVALID_TOOL_ARGUMENTS', message: 'Invalid or oversized market research arguments.' },
    });
    expect(parseMarketToolCall('market_status', null).success).toBe(false);
    expect(parseMarketToolCall('market_status', undefined).success).toBe(false);
  });
});
