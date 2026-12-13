import { z } from 'zod';
import { UNIVERSE_OPTIONS, type MarketUniverseType } from '../data/symbols';
import { validateStrategy } from '../strategy/schema';

// Tool vocabulary based on Abinash Balaraman's OpenCode research plugin.
// These are native Stragy contracts, not a dependency on the plugin API.
const MAX_ARGUMENT_BYTES = 64 * 1024;
const MAX_STRATEGY_JSON_CHARS = 32 * 1024;
const bytes = (text: string) => new TextEncoder().encode(text).byteLength;
const boundedText = (max: number) => z.string().trim().min(1).max(max);
const count = (min: number, max: number) => z.int().min(min).max(max);
const symbolId = z.int().positive().max(2_147_483_647);
const ticker = z.string().trim().max(40).regex(/^\^?[A-Za-z0-9][A-Za-z0-9&._ -]*$/);
const template = z.string().trim().max(120).regex(/^[A-Za-z0-9_-]+$/);
const date = z.iso.date();
const universe = z.enum(UNIVERSE_OPTIONS.map(option => option.id) as [MarketUniverseType, ...MarketUniverseType[]]);
const strategy = z.union([z.record(z.string(), z.unknown()), boundedText(MAX_STRATEGY_JSON_CHARS)]).superRefine((input, ctx) => {
  try {
    const value: unknown = typeof input === 'string' ? JSON.parse(input) : input;
    if (bytes(JSON.stringify(value)) <= MAX_ARGUMENT_BYTES && validateStrategy(value).success) return;
  } catch {
    // No raw engine errors, malformed JSON or strategy values in a diagnostic.
  }
  ctx.addIssue({ code: 'custom', message: 'Expected a bounded, valid daily Stragy strategy.' });
});

const issue = (ctx: z.RefinementCtx, field: string, message: string) =>
  ctx.addIssue({ code: 'custom', path: [field], message });
const dates = (x: { start?: string; end?: string; asOf?: string }, ctx: z.RefinementCtx) => {
  if (x.start && x.end && x.start > x.end) issue(ctx, 'end', 'End must be on or after start.');
  if (x.start && x.asOf && x.start > x.asOf) issue(ctx, 'asOf', 'Cutoff must be on or after start.');
  if (x.end && x.asOf && x.end > x.asOf) issue(ctx, 'asOf', 'Cutoff must be on or after end.');
};
const unique = <T>(data: readonly T[]) => new Set(data).size === data.length;

export const marketToolArgs = {
  market_status: z.strictObject({}),
  market_universes: z.strictObject({}),
  market_symbols: z.strictObject({ query: boundedText(120), limit: count(1, 50).optional() }),
  market_strategy: z.strictObject({ id: template.optional() }),
  market_parse: z.strictObject({ rule: boundedText(4000), symbolId: symbolId.optional() }),
  market_calendar: z.strictObject({ date: z.union([date, z.enum(['today', 'yesterday'])]).optional() }),
  market_movers: z.strictObject({
    universe: universe.optional(), date: date.optional(), rows: count(1, 10).optional(), cacheOnly: z.boolean().optional(),
  }),
  market_trends: z.strictObject({
    universe: universe.optional(), date: date.optional(), rows: count(1, 50).optional(), cacheOnly: z.boolean().optional(),
  }),
  market_quote: z.strictObject({
    tickers: z.array(ticker).min(1).max(10).optional(), symbolIds: z.array(symbolId).min(1).max(10).optional(),
  }).superRefine((x, ctx) => {
    const all = (x.tickers?.length ?? 0) + (x.symbolIds?.length ?? 0);
    if (all < 1 || all > 10) issue(ctx, 'tickers', 'Provide one to ten ticker or symbol id references total.');
    if (!unique(x.tickers?.map(v => v.toUpperCase()) ?? []) || !unique(x.symbolIds ?? [])) issue(ctx, 'tickers', 'Duplicate references are not allowed.');
  }),
  market_series: z.strictObject({
    ticker: ticker.optional(), symbolId: symbolId.optional(), start: date.optional(), end: date.optional(),
    asOf: date.optional(), limit: count(1, 2000).optional(), cacheOnly:z.boolean().optional(),
  }).superRefine((x, ctx) => {
    if (!x.ticker && !x.symbolId) issue(ctx, 'ticker', 'Choose a ticker or symbol id.');
    dates(x, ctx);
  }),
  market_scan: z.strictObject({
    query: boundedText(4000).optional(), strategy: strategy.optional(), universe: universe.optional(),
    date: date.optional(), symbolId: symbolId.optional(), symbolOffset: count(0, 2500).optional(),
    limit: count(1, 100).optional(), maxSymbols: count(1, 2500).optional(), cacheOnly: z.boolean().optional(),
    fullCatalog: z.boolean().optional(), bhavcopyOverlay: z.boolean().optional(),
    symbolIds: z.array(symbolId).min(1).max(50).optional(), refreshSymbols: z.boolean().optional(),
  }).superRefine((x, ctx) => {
    if (Boolean(x.query) === Boolean(x.strategy)) issue(ctx, 'strategy', 'Provide exactly one of query or strategy.');
    if (x.symbolId !== undefined && !x.query) issue(ctx, 'symbolId', 'The parser symbol id can only be used with a query.');
    if (x.fullCatalog && (!x.cacheOnly || (x.universe !== 'NSE' && x.universe !== 'ALL'))) {
      issue(ctx, 'fullCatalog', 'A full-catalog sweep needs cacheOnly and an explicit NSE or ALL universe.');
    }
    if (x.bhavcopyOverlay && !x.cacheOnly) issue(ctx, 'bhavcopyOverlay', 'Bhavcopy overlay requires cacheOnly.');
    if (x.refreshSymbols && (!x.symbolIds?.length || x.symbolIds.length > 20 || x.cacheOnly)) {
      issue(ctx, 'refreshSymbols', 'Refresh requires one to twenty explicit symbols and cannot be combined with cacheOnly.');
    }
    if (x.symbolIds && (!unique(x.symbolIds) || x.fullCatalog || Boolean(x.symbolOffset))) {
      issue(ctx, 'symbolIds', 'A shortlist needs unique ids and cannot be paginated or expanded.');
    }
    if (!x.cacheOnly && x.maxSymbols && x.maxSymbols > 200) issue(ctx, 'maxSymbols', 'Provider-backed requests are limited to 200 symbols.');
  }),
  market_backtest: z.strictObject({
    strategy: strategy.optional(), template: template.optional(), ticker: ticker.optional(), symbolId: symbolId.optional(),
    initialCapital: z.number().finite().min(100).max(1_000_000_000).optional(),
    start: date.optional(), end: date.optional(), simulations: count(1, 500).optional(),
    robustness: z.boolean().optional(), includeEquityCurve: z.boolean().optional(), includeLedger: z.boolean().optional(),
  }).superRefine((x, ctx) => {
    if (Boolean(x.strategy) === Boolean(x.template)) issue(ctx, 'strategy', 'Provide exactly one of strategy or template.');
    if (x.ticker && x.symbolId !== undefined) issue(ctx, 'symbolId', 'Provide either the exact ticker or its id, not both.');
    dates(x, ctx);
  }),
} as const;

export type MarketToolName = keyof typeof marketToolArgs;
export type MarketToolArgs<N extends MarketToolName> = z.output<(typeof marketToolArgs)[N]>;
export type MarketToolCall = { [N in MarketToolName]: { name: N; args: MarketToolArgs<N> } }[MarketToolName];
export const MARKET_TOOL_NAMES = Object.freeze(Object.keys(marketToolArgs) as MarketToolName[]);

const descriptions: Record<MarketToolName, string> = {
  market_status: 'Read data mode, evidence coverage, and cache/provider availability. Does not fetch or refresh data.',
  market_universes: 'List supported research universes and their actual evaluated limits.',
  market_symbols: 'Find catalog instruments by ticker or company name; does not quote a price.',
  market_strategy: 'List built-in research templates or open a specific validated strategy.',
  market_parse: 'Use local pattern rules, not AI, to suggest a strategy from a plain-English rule.',
  market_calendar: 'Resolve a date against available daily sessions without claiming a holiday or new observation.',
  market_movers: 'Show upward and downward movers, volume and breadth, with coverage and observation date.',
  market_trends: 'Summarize trends, sector counts and momentum using available daily data.',
  market_quote: 'Check a configured authorized broker for a poll of last-traded prices, or report unavailable. No streaming.',
  market_series: 'Read bounded daily bars for one catalog instrument with provenance, if available.',
  market_scan: 'Plan one bounded research screen; execution depends on local demo permission.',
  market_backtest: 'Plan one daily simulation for a single instrument; execution depends on local demo permission.',
};

export function marketToolDefinitions(names: readonly MarketToolName[] = MARKET_TOOL_NAMES) {
  return names.map(name => ({
    type: 'function' as const,
    function: {
      name, description: descriptions[name],
      // Runtime validation remains authoritative for constraints like matching dates.
      parameters: { ...z.toJSONSchema(marketToolArgs[name], { target: 'draft-7', io: 'input' }), $schema: undefined },
    },
  }));
}

export type MarketToolParseResult =
  | { success: true; data: MarketToolCall }
  | { success: false; error: { code: 'UNKNOWN_TOOL' | 'INVALID_TOOL_ARGUMENTS'; message: string } };

export function parseMarketToolCall(name: unknown, args: unknown): MarketToolParseResult {
  if (typeof name !== 'string' || !Object.hasOwn(marketToolArgs, name)) {
    return { success: false, error: { code: 'UNKNOWN_TOOL', message: 'Unknown market research tool.' } };
  }
  const tool = name as MarketToolName;
  const bad: MarketToolParseResult = { success: false, error: { code: 'INVALID_TOOL_ARGUMENTS', message: 'Invalid or oversized market research arguments.' } };
  try {
    const json = typeof args === 'string' ? args : JSON.stringify(args);
    if (!json || bytes(json) > MAX_ARGUMENT_BYTES) return bad;
    const checked = marketToolArgs[tool].safeParse(JSON.parse(json));
    if (!checked.success) return bad;
    return { success: true, data: { name: tool, args: checked.data } as MarketToolCall };
  } catch {
    return bad;
  }
}

export interface MarketToolEvidence {
  mode: 'demo' | 'real' | 'local' | 'unknown';
  source?: string;
  asOf?: string;
  warnings?: string[];
}
export type MarketToolResult<N extends MarketToolName = MarketToolName, T = unknown> =
  | { tool: N; status: 'ok'; data: T; evidence?: MarketToolEvidence }
  | { tool: N; status: 'unavailable' | 'error' | 'needs_confirmation'; code: string; message: string; evidence?: MarketToolEvidence };
