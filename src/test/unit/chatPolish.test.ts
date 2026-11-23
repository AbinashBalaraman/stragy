import { describe, expect, it } from 'vitest';
import { groupSessions } from '../../frontend/sessionGroups';
import { formatDaySeparator } from '../../frontend/timeLabel';
import type { SessionInfo } from '../../frontend/opencode/client';

// 23 Nov 2026 12:08:06 UTC == 17:38 IST. All sample stamps are mid-day UTC so
// they land on the same Asia/Kolkata calendar day unless noted otherwise.
const NOW = Date.UTC(2026, 10, 23, 12, 8, 6);
const session = (id: string, updated?: number) => ({ id, title: id, time: updated === undefined ? undefined : { created: updated, updated } }) as SessionInfo;

describe('groupSessions', () => {
  it('orders recency buckets Today / Yesterday / Previous 7 days / Earlier', () => {
    const sessions = [
      session('today', NOW - 60_000),
      session('yesterday', Date.UTC(2026, 10, 22, 12, 0)),
      session('two-days', Date.UTC(2026, 10, 21, 12, 0)),
      session('seven-days', Date.UTC(2026, 10, 16, 12, 0)),
      session('eight-days', Date.UTC(2026, 10, 15, 12, 0)),
    ];
    const groups = groupSessions(sessions, NOW);
    expect(groups.map(g => g.key)).toEqual(['groupToday', 'groupYesterday', 'groupPrevious7', 'groupEarlier']);
    expect(groups.map(g => g.label)).toEqual(['Today', 'Yesterday', 'Previous 7 days', 'Earlier']);
    expect(groups.map(g => g.sessions.map(s => s.id))).toEqual([
      ['today'], ['yesterday'], ['two-days', 'seven-days'], ['eight-days'],
    ]);
  });

  it('uses market-time day boundaries, not the host or UTC calendar', () => {
    // 22 Nov 20:00 UTC is already 23 Nov in Asia/Kolkata.
    const lateUtc = Date.UTC(2026, 10, 22, 20, 0);
    expect(groupSessions([session('ist-today', lateUtc)], NOW)[0].key).toBe('groupToday');
    expect(formatDaySeparator(lateUtc, NOW)).toBe('Today');
  });

  it('preserves the incoming sort order inside each bucket and omits empty buckets', () => {
    const sessions = [
      session('newer', Date.UTC(2026, 10, 21, 12, 0)),
      session('older', Date.UTC(2026, 10, 17, 12, 0)),
    ];
    const groups = groupSessions(sessions, NOW);
    expect(groups).toHaveLength(1);
    expect(groups[0].sessions.map(s => s.id)).toEqual(['newer', 'older']);
  });

  it('keeps sessions without a timestamp visible in Earlier', () => {
    const groups = groupSessions([session('no-time'), session('old', Date.UTC(2026, 10, 1, 12, 0))], NOW);
    expect(groups).toHaveLength(1);
    expect(groups[0].key).toBe('groupEarlier');
    expect(groups[0].sessions.map(s => s.id)).toEqual(['no-time', 'old']);
  });

  it('localizes bucket labels in Tamil', () => {
    const groups = groupSessions([session('today', NOW - 60_000)], NOW, 'ta');
    expect(groups[0].label).toBe('இன்று');
  });
});

describe('formatDaySeparator', () => {
  it('says Today for a message on the same market day', () => {
    expect(formatDaySeparator(NOW - 3_600_000, NOW)).toBe('Today');
  });

  it('says Yesterday for the previous market day', () => {
    expect(formatDaySeparator(Date.UTC(2026, 10, 22, 8, 0), NOW)).toBe('Yesterday');
  });

  it('shows an explicit date for anything older', () => {
    expect(formatDaySeparator(Date.UTC(2026, 10, 21, 12, 30), NOW)).toBe('21 Nov 2026');
  });

  it('renders nothing for a missing stamp', () => {
    expect(formatDaySeparator(undefined, NOW)).toBe('');
    expect(formatDaySeparator(0, NOW)).toBe('');
  });

  it('treats a seconds-based stamp as seconds, not 1970', () => {
    expect(formatDaySeparator(Math.floor(NOW / 1000), NOW)).toBe('Today');
  });
});
