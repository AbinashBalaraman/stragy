export type VisitorTradeFilter = 'ALL' | 'WINS' | 'LOSSES' | 'FLAT';
export type VisitorDiagnosticPanel = 'monteCarlo' | 'trainTestSplit' | 'sensitivityHeatmap';

export type VisitorAnalyticsSelection =
  | { tab: 'overview' | 'compare' }
  | { tab: 'trades'; filter?: VisitorTradeFilter; page?: number }
  | { tab: 'costs'; details?: 'show' | 'hide' }
  | { tab: 'robustness'; panel?: VisitorDiagnosticPanel };

export interface VisitorAnalyticsRequest {
  runId: string;
  requestId: number;
  selection: VisitorAnalyticsSelection;
}

const tradeFilters: Record<string, VisitorTradeFilter> = {
  all: 'ALL', win: 'WINS', wins: 'WINS', winning: 'WINS', profitable: 'WINS',
  loss: 'LOSSES', losses: 'LOSSES', losing: 'LOSSES', unprofitable: 'LOSSES',
  flat: 'FLAT', 'break-even': 'FLAT', 'break even': 'FLAT',
};
const filterExp = Object.keys(tradeFilters).join('|');
const verb = /^(?:show(?: me)?|open|view|display|go to)\s+(?:(?:the|my)\s+)?/i;
const related = /^(?:(?:all|win\w*|loss\w*|losing|profitable|unprofitable|flat|break[- ]even|closed)\s+(?:closed\s+)?trades\b|trades?\s+(?:log\b|journal\b|page\b)|trades(?:\s+to\b|$)|trade log\b|fee explanations?\b|cost (?:waterfall|breakdown|details|explanations?)\b|(?:nse )?costs?\b|robustness\b|monte carlo\b|train[ /-]test\b|holdout\b|sensitivity\b|page\s+\d|(?:next|previous)\s+(?:trade log |trade )?page\b|comparison matrix\b|overview & charts\b|backtest charts\b)/i;
const filtered = new RegExp('^(' + filterExp + ')\\s+(?:closed\\s+)?trades(?:\\s+(?:on\\s+)?page\\s+(\\d+))?$', 'i');
const log = new RegExp('^(?:trade (?:log|journal)|(?:closed )?trades)(?:\\s+(?:with|for|filtered to)\\s+(' + filterExp + ')(?:\\s+trades)?)?(?:\\s+(?:on\\s+)?page\\s+(\\d+))?$', 'i');
const filterCommand = new RegExp('^filter\\s+(?:(?:the|my)\\s+)?(?:trade log|trades)\\s+to\\s+(' + filterExp + ')(?:\\s+trades)?$', 'i');
const pageHint = 'Ask for a numbered trade-log page, for example “Show winning trades on page 2”. No view was changed.';

function tradeSelection(filter?: string, rawPage?: string): { selection: VisitorAnalyticsSelection } | { clarify: string } {
  if (rawPage !== undefined && !/^[1-9]\d{0,5}$/.test(rawPage)) return { clarify: pageHint };
  const page = rawPage === undefined ? undefined : Number(rawPage);
  return { selection: { tab: 'trades', ...(filter ? { filter: tradeFilters[filter.toLowerCase()] } : {}), ...(page ? { page } : {}) } };
}

/** Navigation/display only. An App caller must bind the selection to its currently verified completed run. */
export function visitorAnalytics(text: string): { selection: VisitorAnalyticsSelection } | { clarify: string } | null {
  const raw = text.trim();
  const ask = /^(?:(?:please|(?:can|could|would)\s+you)\s+)+/i;
  const command = raw.replace(ask, '');
  const reduced = command.replace(/^(?:(?:no,\s*)?(?:do not|don['’]t|never)\s+|no,\s*)/i, '');
  const start = reduced.replace(verb, '').replace(/^(?:hide|toggle|filter)\s+(?:(?:the|my)\s+)?/i, '');
  if (!related.test(start) || start === reduced) return null;
  if (reduced !== command) return { clarify: 'No results view changed. Ask again if you want to open that view.' };
  if (/\b(?:in|from)\s+(?:the\s+)?(?:strategy\s+)?builder[.!?]?$/i.test(command)) return null;
  if (raw.length > 180 || /[;\p{Cc}\p{Cf}]/u.test(raw) || (/\?$/.test(raw) && !/^(?:please\s+)?(?:can|could|would)\s+you\s+/i.test(raw))) {
    return { clarify: 'Ask for one results view at a time. No view was changed.' };
  }

  const phrase = command.replace(/[.!?]$/, '').trim()
    .replace(/\s+in\s+(?:the\s+)?(?:backtest\s+)?(?:analytics|results)$/i, '');
  const body = phrase.replace(verb, '');
  if (/^(?:hide)\s+(?:the\s+)?(?:fee explanations?|cost (?:details|explanations?))$/i.test(phrase))
    return { selection: { tab: 'costs', details: 'hide' } };
  if (/^toggle\b/i.test(phrase)) return { clarify: 'Say “Show fee explanations” or “Hide fee explanations”. No view was changed.' };
  const filtering = filterCommand.exec(phrase);
  if (filtering) return tradeSelection(filtering[1]);
  if (/^filter\b/i.test(phrase)) return { clarify: 'Choose all, winning, losing or flat trades. No view was changed.' };
  if (body === phrase) return null;

  const trades = filtered.exec(body) ?? log.exec(body);
  if (trades) return tradeSelection(trades[1], trades[2]);
  if (/^page\s+\d+$|^(?:next|previous)\s+(?:trade log |trade )?page$|^trade log\s+(?:next|previous)\s+page$/i.test(body))
    return { clarify: pageHint };
  if (/^(?:overview & charts|backtest charts)$/i.test(body)) return { selection: { tab: 'overview' } };
  if (/^comparison matrix$/i.test(body)) return { selection: { tab: 'compare' } };
  if (/^(?:nse )?cost(?:s| waterfall| breakdown)$/i.test(body)) return { selection: { tab: 'costs' } };
  if (/^(?:fee explanations?|cost (?:details|explanations?))$/i.test(body)) return { selection: { tab: 'costs', details: 'show' } };
  if (/^robustness(?: & monte carlo)?$/i.test(body)) return { selection: { tab: 'robustness' } };
  if (/^monte carlo(?: diagnostics)?$/i.test(body)) return { selection: { tab: 'robustness', panel: 'monteCarlo' } };
  if (/^(?:train[ /-]test(?: holdout)?|holdout(?: diagnostic)?)$/i.test(body))
    return { selection: { tab: 'robustness', panel: 'trainTestSplit' } };
  if (/^sensitivity(?: grid| heatmap)?$/i.test(body)) return { selection: { tab: 'robustness', panel: 'sensitivityHeatmap' } };

  return { clarify: 'Give one exact results view or filter. No view was changed.' };
}
