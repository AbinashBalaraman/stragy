import { legacyOutputNames, RESERVED_SERIES } from '../shared/strategy/registry';
import { validateStrategy } from '../shared/strategy/schema';
import type { RuleNode, StrategyAST } from '../shared/strategy/types';

const windows = [20, 40, 60, 120];
const movement = 0.1; // For trace readability only; never a strategy threshold.
const directions = {
  rising: [true, true],
  falling: [false, false],
  recovery: [false, true],
  pullback: [true, false],
} as const;
export type ChartRuleChoice = keyof typeof directions;
export type ChartRuleProposal = { candidate: StrategyAST; summary: string } | { clarify: string };

const describes = (up: boolean) => up ? 'above' : 'below';
const sign = (change: number) => change > movement ? true : change < -movement ? false : null;

/** Stage an editable condition for a reviewed shape, not values inferred from an image.
 * Uses three completed closes: first, middle and last. For positive closes,
 * L/F - 1 > L/M - 1 iff M > F, so both adjacent directions can be represented
 * by native PCT_CHANGE operands without forward data or an approximate lookback. */
export function proposeChartRule(strategy: StrategyAST, trace: number[], sessions: number, choice: ChartRuleChoice): ChartRuleProposal {
  if (!windows.includes(sessions)) return { clarify: 'Choose a 20, 40, 60, or 120 daily session window.' };
  if (!Array.isArray(trace) || trace.length < 16 || trace.length > 128 ||
      !Array.from(trace).every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1)) {
    return { clarify: 'Review a readable chart trace before drafting entry conditions.' };
  }
  if (!Object.hasOwn(directions, choice)) return { clarify: 'Choose Rising, Falling, Recovery, or Pullback.' };
  const [firstUp, lastUp] = directions[choice];
  const whole = sessions - 1, earlier = Math.floor(whole / 2), recent = whole - earlier;
  const pivot = trace[Math.round(earlier / whole * (trace.length - 1))];
  const observedFirst = sign(pivot - trace[0]), observedLast = sign(trace.at(-1)! - pivot);
  if (observedFirst === null || observedLast === null) {
    return { clarify: 'At least one half looks nearly flat. Crop or redraw a clearer move before drafting a rule.' };
  }
  if (observedFirst !== firstUp || observedLast !== lastUp) {
    return { clarify: 'That choice does not match the two visible half-window directions. Choose another proxy or revise the trace.' };
  }
  if (!validateStrategy(strategy).success) {
    return { clarify: 'Use a valid daily Builder strategy before adding a chart-guided condition.' };
  }

  const candidate = structuredClone(strategy);
  const names = new Set<string>(RESERVED_SERIES);
  for (const indicator of candidate.indicators) for (const name of Object.keys(legacyOutputNames(indicator))) names.add(name);
  const percentOver = (period: number) => {
    const existing = candidate.indicators.find(i => i.type === 'PCT_CHANGE' && i.params.period === period);
    if (existing) return existing.id;
    const base = 'chart_change_' + period;
    let id = base;
    for (let index = 2; names.has(id); index++) id = base + '_' + index;
    names.add(id);
    candidate.indicators.push({ id, type: 'PCT_CHANGE', params: { period } });
    return id;
  };
  const totalChange = percentOver(whole), recentChange = percentOver(recent);
  const added: RuleNode[] = [
    { leftIndicator: totalChange, operator: firstUp ? 'gt' : 'lt', rightIndicator: recentChange },
    { leftIndicator: recentChange, operator: lastUp ? 'gt' : 'lt', rightValue: 0 },
  ];
  const sameOperands = (a: RuleNode, b: RuleNode) =>
    !a.lookback && a.leftValue === undefined && a.leftIndicator === b.leftIndicator &&
    a.rightIndicator === b.rightIndicator && a.rightValue === b.rightValue;
  if (added.some(rule => candidate.rules.entry.some(existing =>
    sameOperands(existing, rule) && existing.operator === (rule.operator === 'gt' ? 'lt' : 'gt')))) {
    return { clarify: 'This proxy would contradict an existing entry condition with the same operands. Edit the Builder first.' };
  }
  const missing = added.filter(rule => !candidate.rules.entry.some(existing =>
    sameOperands(existing, rule) && existing.operator === rule.operator));
  if (missing.length === 0) return { clarify: 'The Builder already contains these chart-guided entry conditions.' };
  candidate.rules.entry.push(...missing);
  if (!validateStrategy(candidate).success) {
    return { clarify: 'These conditions do not fit the current strategy. Check the Builder’s indicator and rule limits.' };
  }

  return {
    candidate,
    summary: `Editable ${sessions}-session daily-close proxy: the close ${recent} sessions ago must be ${describes(firstUp)} the close ${whole} sessions ago, and the latest completed close must be ${describes(lastUp)} the close ${recent} sessions ago. This adds ${missing.length === 1 ? 'one AND condition' : 'two AND conditions'} to the existing entry rules. It uses three closes, not exact image extraction, prices, or dates. Exits and risk are unchanged. Nothing has been run.`,
  };
}
