import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server/app';
import { parseConfig } from '../../server/config';
import { ANGEL_HISTORY_DAYS } from '../../server/data/angelProvider';
import { ANGEL_QUOTE_MAX_SYMBOLS, buildAngelQuoteBatches, parseAngelQuotes } from '../../server/data/angelQuotes';
import { getSmartApiRateLimitsAndSpecs } from '../../server/data/smartApi';
import type { AngelInstrument } from '../../server/data/angelSymbols';

afterEach(() => vi.unstubAllEnvs());

function instrument(token: string, exchange: 'NSE' | 'BSE', ticker = 'T' + token): AngelInstrument {
  return { ticker, token, exchange, symbol: ticker + '-EQ', kind: 'EQUITY' };
}

describe('Angel One SmartAPI batch quotes and endpoint specs', () => {
  it('splits exchange tokens into deduplicated batches of at most 50', () => {
    const instruments = Array.from({ length: 70 }, (_, index) => instrument(String(1000 + index), index % 2 ? 'BSE' : 'NSE'));
    const batches = buildAngelQuoteBatches([...instruments, instruments[0]]);
    expect(ANGEL_QUOTE_MAX_SYMBOLS).toBe(50);
    expect(batches.map(batch => Object.values(batch).flat().length)).toEqual([50, 20]);
    expect(new Set(batches.flatMap(batch => Object.entries(batch).flatMap(([exchange, tokens]) => tokens.map(token => exchange + ':' + token)))).size).toBe(70);
    expect(buildAngelQuoteBatches([instrument('', 'NSE')])).toEqual([]);
  });

  it('parses documented FULL quote fields without inventing missing values', () => {
    const quotes = parseAngelQuotes({
      status: true,
      message: 'SUCCESS',
      errorcode: '',
      data: {
        fetched: [{
          exchange: 'NSE', tradingSymbol: 'SBIN-EQ', symbolToken: '3045',
          ltp: 568.2, open: 567.4, high: 569.35, low: 566.1, close: 567.4,
          lastTradeQty: 10, exchFeedTime: '21-Jun-2023 10:46:10', exchTradeTime: '21-Jun-2023 10:46:09',
          netChange: 0.8, percentChange: 0.14, avgPrice: 567.83, tradeVolume: 3556150,
          opnInterest: '', upperCircuit: 624.1, lowerCircuit: 510.7,
          totBuyQuan: 839549, totSellQuan: 1284767, '52WeekHigh': 629.55, '52WeekLow': 430.7,
          depth: {
            buy: [{ price: 568.2, quantity: 511, orders: 12 }],
            sell: [{ price: 568.25, quantity: 3348, orders: 7 }],
          },
        }, { exchange: 'NSE', symbolToken: '', ltp: null }],
        unfetched: [{ exchange: 'MCX', symbolToken: '', message: 'Symbol token cannot be empty' }],
      },
    });
    expect(quotes).toHaveLength(1);
    expect(quotes[0]).toMatchObject({
      exchange: 'NSE', tradingSymbol: 'SBIN-EQ', symbolToken: '3045', ltp: 568.2,
      open: 567.4, high: 569.35, low: 566.1, prevClose: 567.4,
      exchFeedTime: '21-Jun-2023 10:46:10', exchTradeTime: '21-Jun-2023 10:46:09',
      netChange: 0.8, percentChange: 0.14, avgPrice: 567.83, tradeVolume: 3556150,
      openInterest: null, upperCircuit: 624.1, lowerCircuit: 510.7,
      totalBuyQty: 839549, totalSellQty: 1284767, week52High: 629.55, week52Low: 430.7,
      depth: { buy: [{ price: 568.2, quantity: 511, orders: 12 }], sell: [{ price: 568.25, quantity: 3348, orders: 7 }] },
    });
    expect(parseAngelQuotes({ status: true, data: { fetched: [] } })).toEqual([]);
    expect(parseAngelQuotes(null)).toEqual([]);
  });

  it('publishes verified Angel rate limits, 2000-day ONE_DAY cap and quote batch details', () => {
    expect(ANGEL_HISTORY_DAYS).toBeLessThanOrEqual(2000);
    expect(ANGEL_HISTORY_DAYS).toBeGreaterThanOrEqual(1900);
    const specs = getSmartApiRateLimitsAndSpecs();
    expect(specs.verified).toBe(true);
    expect(specs.rateLimits.find(row => row.api.endsWith('getCandleData'))).toMatchObject({ perSecond: 2, perMinute: 40, perHour: 2000 });
    expect(specs.rateLimits.find(row => row.api.endsWith('market/v1/quote'))).toMatchObject({ perSecond: 10, perMinute: 500, perHour: 5000, maxSymbolsPerRequest: 50 });
    expect(specs.historicalMaxDays.ONE_DAY).toBe(2000);
    expect(specs.capabilities.quote).toMatchObject({ modes: ['LTP', 'OHLC', 'FULL'], maxSymbolsPerRequest: 50 });
    expect(specs.capabilities.websocket).toMatchObject({ maxConnectionsPerClient: 3, maxTokenModeSubscriptionsPerSession: 1000 });
    expect(specs.capabilities.orders).toBe(false);
  });

  it('fails closed without Angel smartapi mode and validates symbols before any broker call', async () => {
    const yahoo = await createApp({
      config: parseConfig({ NODE_ENV: 'test', DATA_MODE: 'real', MARKET_PROVIDER: 'yahoo', EXPOSURE_MODE: 'public-research', AI_PROVIDER: 'none', AI_COST_POLICY: 'free-only' }),
    });
    const unavailable = await request(yahoo).get('/api/market/quotes').query({ symbols: 'RELIANCE' });
    expect(unavailable.status).toBe(503);
    expect(unavailable.body.error.code).toBe('QUOTES_UNAVAILABLE');

    vi.stubEnv('SMARTAPI_API_KEY', 'test-api-key');
    vi.stubEnv('SMARTAPI_CLIENT_CODE', 'test-client');
    vi.stubEnv('SMARTAPI_PASSWORD', 'test-password');
    vi.stubEnv('SMARTAPI_TOTP_KEY', 'JBSWY3DPEHPK3PXP');
    const angel = await createApp({
      config: parseConfig({ NODE_ENV: 'test', DATA_MODE: 'real', MARKET_PROVIDER: 'angel', EXPOSURE_MODE: 'public-research', AI_PROVIDER: 'none', AI_COST_POLICY: 'free-only' }),
    });
    const missing = await request(angel).get('/api/market/quotes');
    expect(missing.status).toBe(422);
    expect(missing.body.error.code).toBe('SYMBOLS_REQUIRED');
    const unknown = await request(angel).get('/api/market/quotes').query({ symbols: 'NOT_A_REAL_TICKER' });
    expect(unknown.status).toBe(422);
    expect(unknown.body.error.code).toBe('UNKNOWN_SYMBOL');
    const invalid = await request(angel).get('/api/market/quotes').query({ symbolIds: 'abc' });
    expect(invalid.status).toBe(422);
    expect(invalid.body.error.code).toBe('VALIDATION_FAILED');
  });
});
