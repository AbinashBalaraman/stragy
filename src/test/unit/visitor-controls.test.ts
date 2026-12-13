import { describe, expect, it } from 'vitest';
import { visitorControlEdit } from '../../client/visitorControls';
import { parseStrategy } from '../../client/workspace';
import { INDICATOR_REGISTRY } from '../../shared/strategy/registry';
import { STRATEGY_TEMPLATES } from '../../shared/strategy/templates';
import type { StrategyAST } from '../../shared/strategy/types';

const base = parseStrategy(STRATEGY_TEMPLATES[0].strategy);
const bare = parseStrategy({ ...base, indicators: [], rules: { entry: [{ leftIndicator: 'close', operator: 'gt', rightValue: 100 }], exit: [] } });

function propose(text: string, strategy = base) {
  const result = visitorControlEdit(text, strategy);
  if (!result || !('next' in result)) throw new Error('No prepared Builder draft for: ' + text + ' (' + JSON.stringify(result) + ')');
  return result;
}
function clarification(text: string, strategy = base) {
  const result = visitorControlEdit(text, strategy);
  if (!result || !('clarify' in result)) throw new Error('Expected clarification for: ' + text + ' (' + JSON.stringify(result) + ')');
  return result.clarify;
}

describe('exact local visitor controls', () => {
  it.each([
    ['Set fixed quantity to 10 shares', { type: 'fixedQty', quantity: 10 }],
    ['Please set position size to 12 whole units.', { type: 'fixedQty', quantity: 12 }],
    ['Set quantity to 1', { type: 'fixedQty', quantity: 1 }],
    ['Set allocation to 25% of available cash', { type: 'fixedFraction', fraction: 0.25 }],
    ['Set position sizing to 12.5% allocation', { type: 'fixedFraction', fraction: 0.125 }],
    ['Change the risk per trade to 1.25%', { type: 'fixedRisk', riskPerTrade: 0.0125 }],
    ['Could you set stop-risk percent to 2 percent?', { type: 'fixedRisk', riskPerTrade: 0.02 }],
  ] as const)('sets only the named position-sizing mode: %s', (text, positionSizing) => {
    const source = structuredClone(base);
    const result = propose(text, source);
    expect(result.next).toEqual({ ...source, risk: { ...source.risk, positionSizing } });
    expect(result.next.rules).not.toBe(source.rules);
    expect(source).toEqual(base);
  });

  it.each([
    'Set position size to 12', 'Set position size to 10%', 'Set fixed quantity to 2.5 units',
    'Set fixed quantity to -10 shares', 'Set fixed quantity to 0', 'Set fixed quantity to 1e6',
    'Set fixed quantity to 999999999999999999', 'Set allocation to 0%',
    'Set allocation to 100.1%', 'Set allocation to 0.4', 'Set risk per trade to -1%', 'Set risk per trade to 101%',
  ])('requires unambiguous explicit units and safe sizing: %s', text => {
    expect(clarification(text)).toBeTruthy();
  });

  it('checks the instrument quantity step without rounding the input', () => {
    const step = parseStrategy({ ...base, universe: { ...base.universe, metadata: {
      exchange: 'NSE', assetClass: 'EQUITY', quoteCurrency: 'INR', tickSize: 0.05, quantityStep: 5, tradingTimezone: 'Asia/Kolkata',
    } } });
    expect(clarification('Set fixed quantity to 11 shares', step)).toContain('quantity step is 5');
    expect(propose('Set fixed quantity to 15 shares', step).next.risk.positionSizing).toEqual({ type:'fixedQty', quantity:15 });
  });

  it('updates and disables the equity drawdown cutoff without changing any stop, target or sizing', () => {
    const result = propose('Set maximum drawdown cutoff to 11.5%');
    expect(result.next.risk).toEqual({ ...base.risk, maxDrawdownCutoff: 11.5 });
    expect(result.summary).toContain('drawdown cutoff to 11.5%');
    expect(propose('Disable maximum drawdown', result.next).next.risk).toEqual({ ...base.risk, maxDrawdownCutoff: null });
    expect(clarification('Set drawdown cutoff to 0%')).toMatch(/Disable drawdown cutoff/);
    expect(clarification('Set drawdown cutoff to 120%')).toBeTruthy();
  });

  it.each([
    ['Set take profit to 2R', { type:'rr', value:2 }],
    ['Set take profit to 1.5 times the initial stop distance', { type:'rr', value:1.5 }],
    ['Change the take-profit to 16 price points', { type:'points', value:16 }],
    ['Enable take profit at 7%', { type:'percent', value:7 }],
  ] as const)('sets the exact target distance or initial-stop multiple: %s', (text, takeProfit) => {
    expect(propose(text).next.risk).toEqual({ ...base.risk, takeProfit });
    expect(propose('Turn off take profit', propose(text).next).next.risk.takeProfit).toBeNull();
  });

  it('sets price points or explicit previous-ATR stop distance with no guessed period', () => {
    expect(propose('Set stop loss to 12 points').next.risk.stopLoss).toEqual({ type:'points', value:12 });
    const atr = propose('Set stop loss to 2×ATR(14)').next;
    expect(atr.risk).toEqual({ ...base.risk, stopLoss:{type:'atr',value:2,atrPeriod:14} });
    expect(propose('Set stop loss ATR period to 21', atr).next.risk.stopLoss).toEqual({ type:'atr',value:2,atrPeriod:21 });
    expect(clarification('Set stop loss ATR period to 14')).toContain('does not use ATR');
    for (const bad of ['Set stop loss to 2×ATR', 'Set stop loss to 12', 'Set stop loss to -2 points', 'Set stop loss to 0×ATR(14)', 'Set stop loss to 2×ATR(0)']) {
      expect(clarification(bad)).toBeTruthy();
    }
  });

  it('safely chains trailing activation, distance and disable without silently losing constraints', () => {
    const noTrail = parseStrategy({ ...base, risk: { ...base.risk, trailingStop: null } });
    expect(clarification('Set trailing activation to 3%', noTrail)).toContain('distance first');
    const trail = propose('Enable trailing stop at 2%', noTrail).next;
    const active = propose('Set trailing stop activation to 3%', trail).next;
    expect(active.risk.trailingStop).toEqual({ type:'percent', value:2, activation:3 });
    const pointTrail = propose('Set trailing stop to 12 points', active).next;
    expect(pointTrail.risk.trailingStop).toEqual({ type:'points', value:12, activation:3 });
    const atrTrail = propose('Set trailing stop to 1.8 times ATR(10)', pointTrail).next;
    expect(atrTrail.risk.trailingStop).toEqual({ type:'atr', value:1.8, atrPeriod:10, activation:3 });
    expect(propose('Set trailing stop ATR period to 12', atrTrail).next.risk.trailingStop).toEqual({ type:'atr', value:1.8, atrPeriod:12, activation:3 });
    expect(propose('Disable trailing activation', active).next.risk.trailingStop).toEqual({ type:'percent', value:2, activation:0 });
    expect(propose('Set trailing activation to 0%', active).next.risk.trailingStop).toEqual({ type:'percent', value:2, activation:0 });
    expect(propose('Disable trailing stop', active).next.risk).toEqual({ ...active.risk, trailingStop:null });
    expect(clarification('Set trailing activation to -1%', active)).toBeTruthy();
  });

  it.each([
    ['Add EMA(20)', 'EMA', {period:20}, 'ema20'],
    ['Add an SMA indicator with a period of 30', 'SMA', {period:30}, 'sma30'],
    ['Insert a 14-day ATR as atr_daily', 'ATR', {period:14}, 'atr_daily'],
    ['Add MACD(fastPeriod=5, slowPeriod=30, signalPeriod=7)', 'MACD', {fastPeriod:5,slowPeriod:30,signalPeriod:7}, 'macd'],
    ['Add RSI SMA(14, 7)', 'RSI_SMA', {rsiPeriod:14,period:7}, 'rsi_sma'],
    ['Add VOLUME_SMA with defaults', 'VOLUME_SMA', {period:20}, 'volume_sma20'],
    ['Add default BBANDS', 'BBANDS', {period:20,stdDev:2}, 'bbands'],
  ] as const)('adds exactly one validated registry indicator: %s', (text, type, params, id) => {
    const result = propose(text, bare);
    expect(result.next).toEqual({ ...bare, indicators:[{ type, params, id }] });
    expect(result.summary).toContain('Entry and exit rules stay unchanged.');
  });

  it('supports explicit defaults from the whole registry without overriding the existing RSI parser', () => {
    for (const [type, { defaults }] of Object.entries(INDICATOR_REGISTRY)) {
      if (type === 'RSI') continue;
      const result = propose('Add default ' + type, bare);
      expect(result.next.indicators[0]).toMatchObject({ type, params: defaults });
    }
    expect(visitorControlEdit('Add RSI(14)', bare)).toBeNull();
  });

  it('protects reserved and output IDs, rejects duplicate parameter sets and never guesses missing settings', () => {
    const occupied = propose('Add MACD(12,26,9) as momentum', bare).next;
    expect(clarification('Add an EMA(20) as momentum_signal', occupied)).toContain('already used');
    expect(clarification('Add EMA(20) as close', bare)).toContain('already used');
    const previous = propose('Add SMA(22) as ema20', bare).next;
    expect(propose('Add EMA(20)', previous).next.indicators.at(-1)?.id).toBe('ema20_2');
    for (const input of ['Add EMA', 'Add default EMA(20)', 'Add EMA(0)', 'Add EMA(20.5)', 'Add EMA(10001)',
      'Add Supertrend(10)', 'Add MACD(30,12,9)', 'Add MACD(fastPeriod=12,slowPeriod=26,slowPeriod=9)', 'Add BBANDS(20,-3)',
      'Add EMA(20) as constructor', 'Add EMA(20) as __proto__', 'Add RSI_TRENDLINE(14, 90, 60, 70)', 'Add MACD(12,26,9)']) {
      expect(clarification(input, occupied), input).toBeTruthy();
    }
  });

  it('deletes only an exact unused indicator ID and protects aliased operands on both sides', () => {
    const extra = propose('Add default BBANDS as targetBand', bare).next;
    expect(clarification('Remove indicator targetband', extra)).toContain('case-sensitive');
    expect(propose('Delete indicator ID targetBand', extra).next.indicators).toEqual([]);
    const entry = parseStrategy({ ...extra, rules: { ...extra.rules, entry:[{ leftIndicator:'targetBand_lower', operator:'lt', rightIndicator:'close' }] } });
    const exit = parseStrategy({ ...extra, rules: { ...extra.rules, exit:[{ leftIndicator:'close', operator:'gt', rightIndicator:'targetBand_upper' }] } });
    expect(clarification('Remove indicator targetBand', entry)).toContain('entry rules reference');
    expect(clarification('Remove indicator targetBand', exit)).toContain('exit rules reference');
    expect(exit.indicators).toHaveLength(1);
  });

  it.each([
    'Set trailing activation to 2% and apply this', 'Set take profit to 2R; run a backtest',
    'Add EMA(20) and SMA(30)', 'Disable take profit\nOpen Market Scanner',
    'Do not set max drawdown to 2%', 'Do not set trailing activation to 4%\nRun tomorrow', 'Don’t add EMA(20)', 'Never remove indicator anything',
    'Set fixed quantity to 12 shares if tomorrow is green', 'Add EMA(20) or 30',
    'Set risk per trade to 1\u200b%',
  ])('never stages a negative, conditional, compound or hidden-control edit: %s', text => {
    expect(clarification(text)).toBeTruthy();
  });

  it.each([
    'Set stop loss to 2.5%', 'Change take profit to 5%', 'Set trailing stop to 2%',
    'Set slippage to 4 bps', 'Set brokerage to ₹10 per fill', 'Disable Indian taxes',
    'What is ATR(14)?', 'Open the Risk panel', 'Update the EMA period to 21',
    'Add a 14-day RSI', 'Add entry rule close above EMA(20)', 'Change my ticker to TCS',
  ])('leaves legacy and unrelated routes untouched: %s', text => {
    expect(visitorControlEdit(text, bare)).toBeNull();
  });

  it('refuses to prepare a proposal on an invalid Builder', () => {
    expect(clarification('Set drawdown cutoff to 10%', { ...base, rules:{entry:[],exit:[]} } as StrategyAST)).toMatch(/valid daily strategy/);
  });
});
