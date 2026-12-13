import { planGeneratedBatch, type ComparisonBatch } from './comparisonBatch';
import type { BacktestResponse } from '../shared/strategy/types';
import { compareCompatibility, consolidateComparisonRuns, partitionComparisonRuns } from './comparisonCompatibility';

export type VisitorComparisonSortKey = 'sharpeRatio' | 'totalReturnPercent' | 'netPnl' | 'winRate' | 'maxDrawdownPercent';
export type VisitorComparisonSelection =
  | { operation: 'batch'; kind:ComparisonBatch }
  | { operation: 'sort'; key: VisitorComparisonSortKey; direction: 'asc' | 'desc' }
  | { operation: 'inspect' | 'remove'; runId: string }
  | { operation: 'series'; runId: string; visible: boolean }
  | { operation: 'chart'; metric: 'equity' | 'drawdown' };

export interface VisitorComparisonDisplayState {
  scopeKey: string;
  sortKey: VisitorComparisonSortKey;
  sortAsc: boolean;
  chartMetric: 'equity' | 'drawdown';
  visibleSeries: Record<string, boolean>;
}

export function comparisonDisplayDefaults(baselineRunId: string | undefined, eligibleRunIds: readonly string[]): VisitorComparisonDisplayState {
  return {
    scopeKey: JSON.stringify([baselineRunId ?? null, [...eligibleRunIds].sort()]),
    sortKey: 'sharpeRatio', sortAsc: false, chartMetric: 'equity', visibleSeries: {},
  };
}

export interface VisitorComparisonRequest {
  baselineRunId: string;
  requestId: number;
  selection: VisitorComparisonSelection;
}

type Failure = { ok: false; message: string };
type Resolution = Failure | { ok: true; selection: VisitorComparisonSelection; target?: BacktestResponse };
const fail = (message: string): Failure => ({ ok: false, message });

export const comparisonSortLabels: Record<VisitorComparisonSortKey, string> = {
  sharpeRatio: 'Sharpe',
  totalReturnPercent: 'Net return',
  netPnl: 'Net P&L',
  winRate: 'Win rate',
  maxDrawdownPercent: 'Max drawdown',
};

const metricMap: Record<string, VisitorComparisonSortKey> = {
  sharpe: 'sharpeRatio', 'sharpe ratio': 'sharpeRatio', 'net return': 'totalReturnPercent', 'net return %': 'totalReturnPercent',
  'return %': 'totalReturnPercent', 'net p&l': 'netPnl', 'net pnl': 'netPnl', 'net profit': 'netPnl',
  'win rate': 'winRate', 'max drawdown': 'maxDrawdownPercent', 'max drawdown %': 'maxDrawdownPercent',
  'max dd': 'maxDrawdownPercent', 'max dd %': 'maxDrawdownPercent',
};
const knownMetric = Object.keys(metricMap).sort((a, b) => b.length - a.length).join('|');
const sortSyntax = new RegExp('^sort (?:the )?(?:comparison(?: (?:matrix|grid))?|matrix) by (' + knownMetric
  + ')(?:[,\\s]+(asc(?:ending)?|desc(?:ending)?|highest first|lowest first))?$', 'i');
const owned = /^(?:sort\s+(?:(?:the|my)\s+)?(?:comparisons?\b|matrix\b)|inspect\s+(?:the\s+)?(?:comparison\b|run\b.*\b(?:comparison|matrix)\b)|remove\s+(?:the\s+)?(?:comparison\b|run\b.*\b(?:comparison|matrix)\b)|(?:show|hide)\s+(?:the\s+)?comparison\s+(?:series|overlay|equity|drawdown)\b)/i;
const idOnly = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const clarify = (message: string) => ({ clarify: message });
const useId = 'Copy one full run ID from the comparison matrix. Names, row numbers, and ID prefixes cannot target a row.';

function exactId(text: string): string | undefined {
  const quote = /^["'\x60]/.test(text) ? text[0] : '';
  const raw = quote && text.endsWith(quote) ? text.slice(1, -1) : text;
  return idOnly.test(raw) && !/^(?:\d+|all|any|the|that|this)$/i.test(raw) ? raw : undefined;
}

/** Resolve a source, never apply it. Only the entire immutable ID can match. */
export function comparisonDraftRequest(text:string):{runId:string}|{clarify:string}|null {
  const command=text.trim().replace(/^please +/i,'');
  const reduced=command.replace(/^(?:do not|don['’]t|never|not|cancel|stop) +/i,'');
  if(!/^(?:prepare (?:a |the )?draft from|copy|apply|load|use) (?:the )?comparison run\b/i.test(reduced))return null;
  if(command!==reduced)return clarify('No comparison was copied. Builder and any pending draft are unchanged.');
  if(text.length>220||/[;\p{Cc}\p{Cf}]/u.test(text))return clarify(useId);
  const match=/^prepare (?:a |the )?draft from (?:the )?comparison run(?: ID)? (\S+)$/i.exec(command)
    ?? /^(?:copy|apply|load) (?:the )?comparison run(?: ID)? (\S+) (?:to|into) (?:the )?(?:strategy )?builder[.!]?$/i.exec(command);
  const runId=match && exactId(match[1]);
  return runId?{runId}:clarify('Use “Prepare a draft from comparison run” followed by one full run ID. Nothing changed.');
}

/** Exact, local comparison commands. Parsing never opens, mutates, downloads, or starts a run. */
export function visitorComparison(text: string): { selection: VisitorComparisonSelection } | { clarify: string } | null {
  const source = text.trim();
  const polite = /^(?:(?:please|(?:could|can|would)\s+you)\s+)+/i;
  const command = source.replace(polite, '');
  const affirmative = command.replace(/^(?:(?:no,\s*)?(?:do not|don['’]t|never)\s+|no,\s*)/i, '');
  // Never start a job from a phrase. Only stage one of the app's reviewed presets.
  if (/\b(?:comparisons?|matrix)\b.*\b(?:sweeps?|batches|batch|re-?runs?)\b|\b(?:sweeps?|batch|re-?runs?)\b.*\b(?:comparisons?|matrix)\b|\b(?:run|start|confirm) \d+ generated backtests?\b/i.test(source)) {
    const form=/^(?:please +)?(?:prepare|review) (?:the )?comparison (stop[ -]?loss sweep|trailing[ -]?stop sweep|template sweep|re-?run)\.?$/i.exec(source);
    if (!form || text.length>160 || /[;\p{Cc}\p{Cf}]/u.test(text))
      return clarify('Ask for one batch review, such as “Prepare comparison stop-loss sweep”. Only the button in Compare starts jobs. Nothing was run.');
    const label=form[1].toLowerCase();
    return {selection:{operation:'batch',kind:label.startsWith('stop')?'stoploss':label.startsWith('trailing')?'trailing':label.startsWith('template')?'templates':'rerun'}};
  }
  if (!owned.test(affirmative)) return null;
  if (command !== affirmative) return clarify('Nothing changed in the comparison. Ask again only if you want to make that change.');
  if (source.length > 220 || /[;\p{Cc}\p{Cf}]/u.test(source) || (/\?$/.test(source) && !/^(?:please\s+)?(?:can|could|would)\s+you\s+/i.test(source)))
    return clarify('Ask for one specific comparison action at a time. Nothing changed.');
  const plain = command.replace(/[!?]$/, '').trim();

  if (/^sort\b/i.test(plain)) {
    const sort = sortSyntax.exec(plain.replace(/\.$/, ''));
    if (!sort) return clarify('Sort by Sharpe, net return, net P&L, win rate, or max drawdown. You can say ascending or descending.');
    const key = metricMap[sort[1].toLowerCase()];
    const direction = sort[2] ? (/^asc|^lowest/i.test(sort[2]) ? 'asc' : 'desc') : key === 'maxDrawdownPercent' ? 'asc' : 'desc';
    return { selection: { operation: 'sort', key, direction } };
  }

  const chart = /^show (?:the )?comparison (equity|drawdown)(?: (?:chart|overlay))?\.?$/i.exec(plain);
  if (chart) return { selection: { operation: 'chart', metric: chart[1].toLowerCase() as 'equity' | 'drawdown' } };

  const series = /^(show|hide) (?:the )?comparison (?:series|overlay) (?:for )?run(?: ID)?\s+(.+)$/i.exec(plain);
  if (series) {
    const runId = exactId(series[2]);
    return runId ? { selection: { operation: 'series', runId, visible: /^show$/i.test(series[1]) } } : clarify(useId);
  }

  const inspect = /^inspect (?:the )?comparison run(?: ID)?\s+(.+)$/i.exec(plain)
    ?? /^inspect (?:the )?run(?: ID)?\s+(.+?)\s+in (?:the )?(?:comparison(?: matrix)?|matrix)$/i.exec(plain);
  if (inspect) {
    const runId = exactId(inspect[1]);
    return runId ? { selection: { operation: 'inspect', runId } } : clarify(useId);
  }
  const remove = /^remove (?:the )?(?:comparison )?run(?: ID)?\s+(.+?)\s+from (?:the )?(?:comparison(?: matrix)?|matrix)$/i.exec(plain);
  if (remove) {
    const runId = exactId(remove[1]);
    return runId ? { selection: { operation: 'remove', runId } } : clarify(useId);
  }
  return clarify(useId);
}

/** Resolve only immutable, already loaded runs. The view rechecks this before acting. */
export function resolveVisitorComparison(
  request: VisitorComparisonRequest, current: BacktestResponse | null | undefined,
  comparisons: readonly BacktestResponse[],
): Resolution {
  if (!current?.backtestId || current.backtestId !== request.baselineRunId || !Number.isSafeInteger(request.requestId) || request.requestId <= 0)
    return fail('The comparison baseline changed or is not available. Open the current comparison and try again.');
  const { selection } = request;

  if (selection.operation === 'batch') {
    const plan=planGeneratedBatch(selection.kind,current,comparisons);
    return plan.ok ? {ok:true,selection} : fail(plan.message);
  }
  if (selection.operation === 'sort' || selection.operation === 'chart' || selection.operation === 'series') {
    const runs = consolidateComparisonRuns(current, [...comparisons]);
    const scope = partitionComparisonRuns(current, runs);
    if (scope.baselineIssues.length || scope.compatible.length < 2)
      return fail('No verified compatible comparison pair is loaded. Nothing was ranked or overlaid.');
    if (selection.operation !== 'series') return { ok: true, selection };
  }
  if (selection.operation === 'remove' && current.backtestId === selection.runId)
    return fail('The active baseline cannot be removed from its comparison.');

  const found = comparisons.filter(run => run?.strategy && run.backtestId === selection.runId);
  if (found.length > 1) return fail('More than one loaded record has that run ID. Nothing changed.');
  const target = current.backtestId === selection.runId ? current : found[0];
  if (!target) return fail('That full run ID is not loaded in this comparison. No run was fetched or changed.');
  if (!compareCompatibility(current, target).compatible)
    return fail('That run is excluded because its comparison assumptions differ or cannot be verified. Review its explanation in the matrix; nothing changed.');
  return { ok: true, selection, target };
}

export function sortVisitorComparisonRuns(runs: readonly BacktestResponse[], key: VisitorComparisonSortKey, asc: boolean): BacktestResponse[] {
  return [...runs].sort((a, b) => {
    const left = a.metrics?.[key], right = b.metrics?.[key];
    const valid = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
    if (!valid(left)) return valid(right) ? 1 : 0;
    if (!valid(right)) return -1;
    return asc ? left - right : right - left;
  });
}
