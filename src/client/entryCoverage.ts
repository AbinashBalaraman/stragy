import { evaluateCondition } from '../shared/strategy/ruleChecks';
import { renderRuleInPlainLanguage } from '../shared/strategy/renderPlainLanguage';
import type { BacktestResponse } from '../shared/strategy/types';

function counter() {
  return { complete: 0, matched: 0, last: -1 };
}
function add(count: ReturnType<typeof counter>, index: number, matched: boolean) {
  count.complete++;
  if (matched) { count.matched++; count.last = index; }
}

/**
 * Inspect the completed run only. No synthetic pre-window prices, no new
 * indicators, no server calls. A lookback is counted only when EVERY candidate
 * (and any preceding crossover observation) has both operands. This deliberately
 * excludes partially observed windows rather than labelling them “false”.
 */
export function entryCoverage({ bars, strategy, indicatorsData }: Pick<BacktestResponse, 'bars' | 'strategy' | 'indicatorsData'>) {
  const decisions = Math.max(0, bars.length - 1); // No next open after the final close.
  const complete = new Uint16Array(decisions);
  const matched = new Uint16Array(decisions);
  const rows = strategy.rules.entry.map(rule => {
    const count = counter();
    const isCross = rule.operator === 'crossesAbove' || rule.operator === 'crossesBelow';
    const available = (i: number) => i >= 0 &&
      Number.isFinite(rule.leftValue ?? indicatorsData[rule.leftIndicator]?.[i]) &&
      Number.isFinite(rule.rightIndicator ? indicatorsData[rule.rightIndicator]?.[i] : rule.rightValue);
    const prior = rule.lookback?.bars ?? 0;
    const comparison = prior ? { ...rule, lookback: undefined } : rule;
    // Prefix totals avoid a nested 252-session loop for every decision.
    const valid = new Uint32Array(decisions + 1);
    const hits = new Uint32Array(decisions + 1);
    for (let i = 0; i < decisions; i++) {
      const known = available(i) && (!isCross || available(i - 1));
      valid[i + 1] = valid[i] + Number(known);
      hits[i + 1] = hits[i] + Number(known && evaluateCondition(comparison, i, indicatorsData));
      const start = i - prior;
      const end = prior ? i : i + 1;
      if (start < 0 || valid[end] - valid[start] !== end - start) continue;
      const yes = hits[end] > hits[start];
      complete[i]++;
      if (yes) matched[i]++;
      add(count, i, yes);
    }
    return { ...count, label: renderRuleInPlainLanguage(rule, strategy.indicators) };
  });
  const all = counter();
  if (rows.length) for (let i = 0; i < decisions; i++) {
    if (complete[i] === rows.length) add(all, i, matched[i] === rows.length);
  }
  return { rows, all, decisions };
}
