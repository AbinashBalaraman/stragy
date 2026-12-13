import { chartWindows, type ChartInterval } from '../shared/chartIntervals';
import { SIM_SCOPE } from '../shared/chartSimulation';
import type { SessionInterval } from '../shared/chartSession';
import type { MarketUniverseType } from '../shared/data/symbols';

export type ChartAttachment = { file: File; id: number; prompt?: string };
type Frame = ChartInterval | SessionInterval;
type Scope = MarketUniverseType | typeof SIM_SCOPE;
export type ChartIntake = {
  interval?: Frame;
  window?: number;
  scope?: Scope;
  messages: string[];
  file: boolean;
  fileGroup?: 'ALL' | 'NIFTY_50' | 'NSE' | 'BSE';
};

const named: [RegExp, Scope][] = [
  [/\b(?:nifty[ -]?50|nifty fifty)\b/i, 'NIFTY_50'],
  [/\b(?:nifty[ -]?bank|bank[ -]?nifty)\b/i, 'BANK_NIFTY'],
  [/\bnifty[ -]?it\b/i, 'NIFTY_IT'],
  [/\bnifty[ -]?auto\b/i, 'NIFTY_AUTO'],
  [/\bnifty[ -]?pharma\b/i, 'NIFTY_PHARMA'],
  [/\bnifty[ -]?metal\b/i, 'NIFTY_METAL'],
  [/\bnifty[ -]?fmcg\b/i, 'NIFTY_FMCG'],
  [/\b(?:bse[ -]?)?sensex(?:[ -]?30)?\b/i, 'BSE_SENSEX'],
];
const broad = /\b(?:(?:full|whole|entire|all|every|across the) (?:stock )?(?:markets?|universe|catalog(?:ue)?|exchanges?|stocks?|equities|symbols?|instruments?|nse|bse)|market[ -]?wide|(?:2,?000|2,?051|two thousand)\+? *(?:stocks?|equities|tickers?|instruments?|symbols?)|(?:all|entire|whole|across|scan|search) (?:the )?(?:2,?000|2,?051|two thousand))\b/i;
const cadence = /\b(?:daily|weekly|monthly|hourly|intraday|\d{1,4}[ -]?(?:m|min(?:ute)?s?|h|hrs?|hours?|d|days?|w|wks?|weeks?|mo|months?|s|seconds?))\b/g;
function frame(label: string): Frame | undefined {
  if (label === '1M') return '1M';
  if (/\d[ -]?M$/.test(label)) return;
  const value = label.toLowerCase().replace(/[ -]/g,'');
  if (/^(?:daily|1d|1day)$/.test(value)) return '1D';
  if (/^(?:weekly|1w|1wk|1week)$/.test(value)) return '1W';
  if (/^(?:monthly|1mo|1month)$/.test(value)) return '1M';
  const minutes = /^(5|15)(?:m|min(?:ute)?s?)$/.exec(value);
  if (minutes) return minutes[1] === '5' ? '5m' : '15m';
}

/** Only a non-executable form prefill. No text, file data or parsed settings
 * leave the tab until the user explicitly confirms a supported comparison. */
export function chartIntake(
  prompt: string | undefined,
  options: { observed: boolean; sessions: boolean; simulation: boolean },
): ChartIntake {
  const plan: ChartIntake = { messages: [], file: false };
  if (!prompt?.trim()) return plan;
  if (prompt.length > 800 || /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f]|:\/\/|\b(?:without|not|no|don't|don’t|skip|exclude|except|cancel|ignore|send|place|orders?|trade|trading|execute|buy|sell|delete|share|api[_ -]?key|password|secret)\b/i.test(prompt)) {
    plan.messages.push('Nothing was filled in. Select one scope and interval for a chart comparison.');
    return plan;
  }
  const clean = prompt.replaceAll('_',' ').replace(/\s+/g,' ').trim();
  // The original case matters: one minute is not one month.
  const frames = clean.match(new RegExp(cadence,'gi')) ?? [];
  const chosen = frames.length === 1 ? frame(frames[0]) : undefined;
  if (frames.length && (!chosen || (options.observed && chosen !== '1D') ||
      (!options.sessions && (chosen === '5m' || chosen === '15m')))) {
    plan.messages.push('That interval is unsupported or ambiguous here. No interval was substituted.');
  } else if (chosen) plan.interval = chosen;

  const counts = [...clean.matchAll(/\b(\d{1,4})[ -]+(?:(?:daily|weekly|monthly|1D|1W|1M) )?(?:bars?|candles?|sessions?|closes?)\b/gi)];
  if (counts.length === 1 && chosen && chosen !== '5m' && chosen !== '15m' &&
    plan.interval && chartWindows(chosen).includes(Number(counts[0][1]))) plan.window = Number(counts[0][1]);
  else if (counts.length) plan.messages.push('Check the window length. Only the listed bar counts are supported.');

  const scopes = named.filter(([pattern]) => pattern.test(clean)).map(([,id]) => id);
  const askWhole = broad.test(clean);
  const exchange = /\bnse\b/i.test(clean) ? 'NSE' : /\bbse\b/i.test(clean) ? 'BSE' : undefined;
  const venueConflict = /\bnse\b/i.test(clean) && /\bbse\b/i.test(clean);
  const asksFile = /\b(?:csv|my file|my own data)\b/i.test(clean);
  const wantsLive = /\b(?:real|today|current|latest|live|observed|actual)\b/i.test(clean);
  if (scopes.length > 1 || (askWhole && scopes.length) || venueConflict ||
      (exchange==='BSE' && scopes.length && scopes[0]!=='BSE_SENSEX') ||
      (exchange==='NSE' && scopes[0]==='BSE_SENSEX') ||
      /\b(?:nifty[ -]?(?:100|200|500|next)|mid[ -]?cap|small[ -]?cap)\b/i.test(clean)) {
    plan.messages.push('That basket is ambiguous or unavailable. Choose one scope; nothing was expanded.');
    return plan;
  }
  const selected = scopes[0] ?? (askWhole ? SIM_SCOPE : exchange);
  if (wantsLive || ((options.observed || asksFile) && selected) || asksFile) {
    if (wantsLive || !asksFile) plan.messages.push('No exchange-wide feed is connected. You can compare daily closes in a file you’re allowed to use.');
    if (!chosen || chosen === '1D') {
      plan.file = true;
      plan.fileGroup = selected === SIM_SCOPE ? exchange??'ALL' :
        selected === 'NSE' || selected === 'BSE' || selected === 'NIFTY_50' ? selected : undefined;
      if (selected && !plan.fileGroup) plan.messages.push('This file format has no tag for the requested index. Select a supported scope yourself.');
    } else plan.messages.push('Local price files use daily closes only. No other interval was selected.');
    return plan;
  }
  if (selected && (chosen === '5m' || chosen === '15m')) {
    plan.messages.push('Intraday comparisons here cover six invented instruments, not that market or basket.');
    return plan;
  }
  if (selected === SIM_SCOPE) {
    if (exchange || !options.simulation || (chosen && chosen !== '1D')) {
      plan.messages.push('A full exchange scan is unavailable. The 2,051-stock simulation is daily only and separate from any exchange. No subset was substituted.');
    } else {
      plan.scope = SIM_SCOPE;
      plan.messages.push('The full demo has 2,051 invented instruments. Choose a dated snapshot for this simulation, not a live market scan.');
    }
  } else if (selected) plan.scope = selected;
  if (/\b(?:RSI|EMA|SMA|VWAP|volume|MACD|divergence|threshold|above|below)\b/i.test(clean)) {
    plan.messages.push('The text did not set a study filter. Review any supported image labels and confirm a rule separately.');
  }
  return plan;
}
