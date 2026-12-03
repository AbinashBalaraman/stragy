import { describe, expect, it } from 'vitest';
import { formatMessageTime, formatSessionDate } from '../../frontend/timeLabel';

// 23 Nov 2026 12:08:06 UTC == 17:38 IST
const NOW = Date.UTC(2026, 10, 23, 12, 8, 6);

describe('formatMessageTime', () => {
  it('shows only the market-time clock for a message from today', () => {
    expect(formatMessageTime(NOW - 60_000, NOW)).toBe('17:37');
  });

  it('adds the day for an earlier message so old threads are not ambiguous', () => {
    expect(formatMessageTime(Date.UTC(2026, 10, 21, 12, 30), NOW)).toBe('21 Nov, 18:00');
  });

  it('pins Indian market time regardless of the machine zone', () => {
    expect(formatMessageTime(Date.UTC(2026, 10, 23, 3, 45), NOW)).toBe('09:15');
  });

  it('treats a seconds-based stamp as seconds, not 1970', () => {
    expect(formatMessageTime(Math.floor(NOW / 1000), NOW)).toBe('17:38');
  });

  it('renders nothing for a missing stamp', () => {
    expect(formatMessageTime(undefined, NOW)).toBe('');
    expect(formatMessageTime(0, NOW)).toBe('');
  });
});

describe('formatSessionDate', () => {
  it('formats the session date in market time', () => {
    expect(formatSessionDate(Date.UTC(2026, 10, 22, 20, 0))).toBe('23 Nov 2026');
  });

  it('shows a dash when the session has no timestamp', () => {
    expect(formatSessionDate(undefined)).toBe('—');
  });
});
