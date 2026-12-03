// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { cacheSummary } from '../../frontend/shell/AppShell';
import { plainRuleId } from '../../client/plainRules';
import { displayTitle, duplicatedTitles } from '../../frontend/sessionTitle';
import type { SessionInfo } from '../../frontend/opencode/client';

describe('cache ribbon label', () => {
  it('reports a missing snapshot as unavailable instead of "0 symbols"', () => {
    expect(cacheSummary(null)).toBe('cache unavailable');
  });

  it('names the coverage and observation date when the snapshot loaded', () => {
    expect(cacheSummary({ symbols: 203, lastDate: '2026-11-20' } as never)).toBe('203 symbols · EOD 2026-11-20');
  });
});

describe('plainRuleId', () => {
  it('translates engine ids into the same language as the strategy summary', () => {
    expect(plainRuleId('close gt ema200')).toBe('Close above 200-day EMA');
    expect(plainRuleId('volume gt vol_sma_20')).toBe('Volume above 20-day average volume');
    expect(plainRuleId('close lt stf1')).toBe('Close below Supertrend');
  });

  it('keeps unknown ids readable rather than leaking underscores', () => {
    expect(plainRuleId('close crossesAbove custom_level')).toBe('Close crosses above custom level');
  });

  it('returns the raw string when it is not a simple three-part rule', () => {
    expect(plainRuleId('not a rule')).toBe('not a rule');
  });
});

describe('session title disambiguation', () => {
  const at = Date.UTC(2026, 10, 21, 18, 32);

  it('leaves a unique title untouched', () => {
    const sessions = [{ id: 'a', title: 'RSI entry signals', time: { updated: at } }] as SessionInfo[];
    expect(displayTitle(sessions[0], duplicatedTitles(sessions))).toBe('RSI entry signals');
  });

  it('adds the updated time to repeated titles so rows stay distinguishable', () => {
    const sessions = [
      { id: 'a', title: 'Greeting', time: { updated: at } },
      { id: 'b', title: 'Greeting', time: { updated: at + 3600_000 } },
    ] as SessionInfo[];
    const duplicated = duplicatedTitles(sessions);
    expect([...duplicated]).toEqual(['Greeting']);
    const first = displayTitle(sessions[0], duplicated);
    const second = displayTitle(sessions[1], duplicated);
    expect(first).toMatch(/^Greeting · /);
    expect(second).toMatch(/^Greeting · /);
    expect(first).not.toBe(second);
  });

  it('treats a missing title as Untitled research', () => {
    const sessions = [{ id: 'a', time: { updated: at } }] as SessionInfo[];
    expect(displayTitle(sessions[0], duplicatedTitles(sessions))).toBe('Untitled research');
  });
});
