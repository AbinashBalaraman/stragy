import { exportSavedStrategy, getSavedStrategy, readStrategyLibrary, type SavedStrategy, type SavedStrategyRevision } from './strategyLibrary';
import { STRATEGY_TEMPLATES } from '../shared/strategy/templates';
import { renderRuleInPlainLanguage } from '../shared/strategy/renderPlainLanguage';
import { validateStrategy } from '../shared/strategy/schema';
import type { StrategyAST } from '../shared/strategy/types';

type LibraryReply = { message: string };
const reply = (message: string): LibraryReply => ({ message });
const named = '(?:"([^"]{1,80})"|“([^”]{1,80})”)';
const revision = '(?: revision ([1-9][0-9]?))?';
const inspection = new RegExp('^(?:inspect|show|describe) (?:my )?saved strategy ' + named + revision + '$', 'i');
const exportRequest = new RegExp('^(?:download|export) (?:my )?saved strategy ' + named + revision + ' as JSON$', 'i');
const revisions = new RegExp('^(?:list|show) revisions (?:for|of) (?:(?:my )?saved strategy )?' + named + '$', 'i');
const revisionFirst = new RegExp('^(?:inspect|show|describe) (?:saved )?revision ([1-9][0-9]?) of (?:(?:my )?saved strategy )?' + named + '$', 'i');
const listSaved = /^(?:(?:list|show) (?:my )?saved strategies|what strategies have i saved)$/i;
const categories = /^(?:list|show) (?:the )?(?:strategy )?template categories$/i;
const templateList = /^(?:(?:list|show) (?:the )?(?:(?:strategy|backtest) )?templates(?: (?:in|from|under|by) (?:the )?(?:category )?(.+))?|what templates are available)$/i;
const categoryFirst = /^(?:list|show) (?:the )?(.+?) (?:strategy )?templates$/i;
const inspectTemplate = /^(?:inspect|show|describe) (?:the )?(?:strategy )?template(?: (.+))?$/i;
const knownCategory = Array.from(new Set(STRATEGY_TEMPLATES.map(item => item.category))).sort();
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const invisible = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const savedIntent = /^(?:(?:list|show) (?:my )?saved strategies\b|(?:inspect|show|describe|download|export) (?:my )?saved strategy\b|(?:list|show) revisions (?:for|of)\b|(?:inspect|show|describe) (?:saved )?revision\b|what strategies have i saved\b)/i;
const templateIntent = /^(?:(?:list|show) (?:the )?(?:strategy )?templates?\b|(?:list|show) [^;\r\n]{1,60} (?:strategy )?templates\b|(?:inspect|show|describe) (?:the )?(?:strategy )?template\b|what templates are available\b)/i;
const noAction = /^(?:do not|don['’]t|never|not|cancel|stop) +/i;
const clean = (value: string) => value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '�');

function selectedName(a: string | undefined, b: string | undefined) {
  const value = (a ?? b ?? '').trim();
  return value && !invisible.test(value) ? value : undefined;
}

function pickStrategy(entries: readonly SavedStrategy[], name: string, onRevision?: number): SavedStrategy[] {
  // The latest name identifies a copy across its history. An explicit revision
  // can also match its name at save time; both match sets must be a singleton.
  return entries.filter(entry => {
    const latest = entry.revisions.at(-1)!;
    if (same(latest.strategy.name, name)) return true;
    const chosen = entry.revisions.find(item => item.revision === onRevision);
    return chosen !== undefined && same(chosen.strategy.name, name);
  });
}

function summarize(strategy: StrategyAST): string {
  const { stopLoss, takeProfit, trailingStop, positionSizing, maxDrawdownCutoff } = strategy.risk;
  const asPct = (fraction: number) => Number((fraction * 100).toPrecision(12)) + '%';
  const distance = (item: NonNullable<typeof trailingStop> | NonNullable<typeof takeProfit>) =>
    item.type === 'percent' ? item.value + '%' : item.type === 'points' ? item.value + ' price points'
      : item.type === 'rr' ? item.value + '× the initial stop distance' : item.value + '×ATR(' + (('atrPeriod' in item ? item.atrPeriod : undefined) ?? 14) + ')';
  const sizing = positionSizing.type === 'fixedQty' ? positionSizing.quantity + ' whole units'
    : positionSizing.type === 'fixedRisk' ? asPct(positionSizing.riskPerTrade!) + ' cash risk per trade'
      : asPct(positionSizing.fraction!) + ' of available cash';
  const ruleList = (rules: StrategyAST['rules']['entry']) => rules.length
    ? rules.slice(0, 3).map(rule => clean(renderRuleInPlainLanguage(rule, strategy.indicators)).slice(0, 180)).join('; ')
      + (rules.length > 3 ? '; ' + (rules.length - 3) + ' more' : '')
    : 'none';
  const instrument = strategy.universe.ticker ? clean(strategy.universe.ticker).slice(0, 30) + ' (#' + strategy.universe.symbolId + ')'
    : 'Instrument #' + strategy.universe.symbolId;
  return [
    instrument + ' · Daily · ' + strategy.indicators.length + ' indicators.',
    'Entry (all): ' + ruleList(strategy.rules.entry) + '.',
    'Rule-based exit (all): ' + ruleList(strategy.rules.exit) + '.',
    'Risk: stop ' + distance(stopLoss) + '; target ' + (takeProfit ? distance(takeProfit) : 'off')
      + '; trailing ' + (trailingStop ? distance(trailingStop) + (trailingStop.activation ? ' after ' + trailingStop.activation + '% favorable move' : '') : 'off')
      + '; drawdown cutoff ' + (maxDrawdownCutoff == null ? 'off' : maxDrawdownCutoff + '%') + '; sizing ' + sizing + '.',
    'Per fill: ' + strategy.costs.slippageBps + ' bps slippage and ₹' + strategy.costs.brokerageFlat + ' flat brokerage; '
      + (strategy.costs.applyIndianTaxes ? 'illustrative cash fees included.' : 'illustrative cash fees excluded.'),
  ].join('\n');
}

function download(entry: SavedStrategy, selected: SavedStrategyRevision): LibraryReply {
  let url: string | undefined;
  let anchor: HTMLAnchorElement | undefined;
  try {
    const data = exportSavedStrategy(entry, selected.revision);
    const safeName = selected.strategy.name.replace(/[^a-z0-9_-]+/gi, '_').replace(/^_+|_+$/g, '') || 'stragy-saved-strategy';
    url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
    anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = safeName + '-r' + selected.revision + '.json';
    document.body.appendChild(anchor);
    anchor.click();
    return reply('Requested a local JSON download for “' + clean(selected.strategy.name) + '” revision ' + selected.revision + '.');
  } catch {
    return reply('The local JSON export did not start. Check the browser’s download settings or use Export JSON in My Strategies.');
  } finally {
    anchor?.remove();
    if (url) {
      const allocated = url;
      setTimeout(() => URL.revokeObjectURL(allocated), 0);
    }
  }
}

function savedCommand(line: string): LibraryReply {
  const history = revisions.exec(line);
  const inspect = inspection.exec(line);
  const reordered = revisionFirst.exec(line);
  const exp = exportRequest.exec(line);
  const isList = listSaved.test(line);
  const name = reordered ? selectedName(reordered[2], reordered[3])
    : selectedName((history ?? inspect ?? exp)?.[1], (history ?? inspect ?? exp)?.[2]);
  if (!isList && !name) return reply('Use one exact quoted name, for example Inspect saved strategy “Sandstone” revision 1. For JSON, say Download saved strategy “Sandstone” revision 1 as JSON.');
  const requested = reordered?.[1] ?? inspect?.[3] ?? exp?.[3];
  const requestedRevision = requested ? Number(requested) : undefined;
  try {
    const state = readStrategyLibrary(localStorage);
    if (state.corrupt) return reply('My Strategies is unreadable. The original library is unchanged. Open My Strategies to review recovery options.');
    const entries = state.entries.filter(entry => entry.deletedAt === null);
    if (isList) {
      if (!entries.length) return reply('No saved strategies in this browser.');
      return reply(entries.length + ' saved ' + (entries.length === 1 ? 'strategy' : 'strategies') + ' in this browser:\n'
        + entries.map(entry => entry.revisions.at(-1)!).sort((a,b) => a.strategy.name.localeCompare(b.strategy.name))
          .map(row => '• “' + clean(row.strategy.name) + '” · latest revision ' + row.revision).join('\n'));
    }
    const matches = pickStrategy(entries, name!, requestedRevision);
    if (matches.length > 1) return reply('Multiple saved copies match that name. Select the intended copy in My Strategies. Nothing was opened or downloaded.');
    if (!matches.length) return reply('No saved copy matches that exact name in this browser. Check My Strategies for its current name.');
    const entry = matches[0];
    const latest = entry.revisions.at(-1)!;
    if (history) {
      return reply('Revisions of “' + clean(latest.strategy.name) + '” in this browser:\n'
        + entry.revisions.map(row => '• r' + row.revision + ' · “' + clean(row.strategy.name) + '” · saved ' + row.savedAt.slice(0, 10) + ' UTC').join('\n'));
    }
    const selected = requestedRevision === undefined ? latest : entry.revisions.find(row => row.revision === requestedRevision);
    if (!selected) return reply('That revision does not exist for the selected saved copy. Ask to list its revisions. Nothing was downloaded.');
    if (exp) return download(entry, selected);
    return reply('Saved “' + clean(selected.strategy.name) + '” · revision ' + selected.revision + ' · saved ' + selected.savedAt.slice(0, 10) + ' UTC.\n'
      + summarize(getSavedStrategy(entry, selected.revision)) + '\nBuilder is unchanged.');
  } catch {
    return reply('My Strategies could not be read in this browser. Nothing changed.');
  }
}

function templateCommand(line: string): LibraryReply {
  if (categories.test(line)) {
    return reply('Built-in template categories:\n' + knownCategory.map(cat =>
      '• ' + cat + ' (' + STRATEGY_TEMPLATES.filter(item => item.category === cat).length + ')').join('\n'));
  }
  const list = templateList.exec(line);
  const prefix = categoryFirst.exec(line);
  if (list || prefix) {
    const category = (list ? list[1] : prefix?.[1])?.trim();
    const match = category && !same(category, 'all') ? knownCategory.find(cat => same(cat, category)) : undefined;
    if (category && !match && !same(category, 'all')) return reply('That is not an exact template category. Ask to list template categories.');
    const templates = STRATEGY_TEMPLATES.filter(item => !match || item.category === match);
    return reply(templates.length + ' built-in ' + (match ? match + ' ' : '') + 'templates:\n'
      + templates.map(item => '• ' + item.name + ' · ' + item.id).join('\n'));
  }
  const inspect = inspectTemplate.exec(line);
  const target = inspect?.[1]?.trim();
  if (target) {
    const quoted = /^(?:"([^"]+)"|“([^”]+)”)$/.exec(target);
    const identity = (quoted?.[1] ?? quoted?.[2] ?? target).trim();
    const matches = STRATEGY_TEMPLATES.filter(item => same(item.id, identity) || same(item.name, identity));
    if (matches.length !== 1) return reply('No unique template matches that exact name or ID. Ask to list templates.');
    const item = matches[0];
    const verified = validateStrategy(item.strategy);
    if (!verified.success || !verified.data) return reply('That template cannot be validated by this build. Nothing was loaded.');
    return reply(item.name + ' · ' + item.category + ' · ' + item.id + '.\n' + item.description + '\n'
      + summarize(verified.data) + '\nBuilt-in example; performance is unverified. Nothing was loaded or run.');
  }
  return reply('Ask for one template by exact name or ID, or say “List template categories”.');
}

/** Exact, synchronous visitor commands. No query, write, AI, or Builder action. */
export function visitorLibrary(text: string): LibraryReply | null {
  const raw = text.trim().replace(/^please +/i, '');
  const negative = noAction.exec(raw);
  const prefix = raw.slice(negative?.[0].length ?? 0, (negative?.[0].length ?? 0) + 500);
  const saved = savedIntent.test(prefix);
  const template = templateIntent.test(prefix);
  if (!saved && !template) return null;
  if (negative) return reply('No library action taken.');
  if (text.length > 500 || invisible.test(text)) return reply('Send one short library command on a single line. Nothing changed.');
  const line = raw.replace(/[.?!]$/, '').trimEnd();
  return saved ? savedCommand(line) : templateCommand(line.replace(/^show me /i, 'Show '));
}
