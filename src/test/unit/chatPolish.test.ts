import { describe, expect, it } from 'vitest';
import { groupSessions } from '../../frontend/sessionGroups';
import { formatDaySeparator } from '../../frontend/timeLabel';
import { cleanStreamingNarration, deriveMessages, sameViewMessages, stripLeadingNarration, type ViewMessage } from '../../frontend/opencode/sessionStore';
import type { Message, SessionInfo } from '../../frontend/opencode/client';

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

describe('narration stripping', () => {
  it('drops a leading process paragraph but keeps the answer', () => {
    expect(stripLeadingNarration("Let me check the cache.\n\nThe cache has 381 symbols."))
      .toBe('The cache has 381 symbols.');
  });

  it('returns empty when the whole message is narration', () => {
    expect(stripLeadingNarration("Good. I'll help you find today's top gainers. Let me search the market.")).toBe('');
    expect(stripLeadingNarration('Checking the cache now...')).toBe('');
  });

  it('keeps a short real answer', () => {
    expect(stripLeadingNarration('Good.')).toBe('Good.');
    expect(stripLeadingNarration('Infosys is at ₹1,103.40, up 0.49%.')).toBe('Infosys is at ₹1,103.40, up 0.49%.');
  });

  it('does not flash an unfinished narration lead while streaming', () => {
    expect(cleanStreamingNarration("Good. I'll")).toBe('');
    expect(cleanStreamingNarration("Let me search today's top gainers in NSE")).toBe('');
    expect(cleanStreamingNarration('The top gainer is INFY')).toBe('The top gainer is INFY');
  });

  it('drops an unfinished lead-in and present-tense sequencing', () => {
    expect(stripLeadingNarration('Let me...')).toBe('');
    expect(stripLeadingNarration('Now I check the cache.')).toBe('');
  });

  it('keeps a first-person opinion that is not process narration', () => {
    expect(stripLeadingNarration('I think the market is closed.')).toBe('I think the market is closed.');
  });

  it('removes thinking blocks from stored and streaming text', () => {
    expect(stripLeadingNarration('<thinking>secret process</thinking>\n\nThe cache has 381 symbols.'))
      .toBe('The cache has 381 symbols.');
    expect(cleanStreamingNarration('<thinking>secret')).toBe('');
  });

  it("strips an I'll-need-to plan before the answer", () => {
    expect(stripLeadingNarration("I'll need to build an RSI screen. Let me first check the cache.\n\nHere's the data."))
      .toBe("Here's the data.");
    // Interim text parts are sometimes concatenated without a space after the
    // full stop; the narration splitter must still see the boundary.
    expect(stripLeadingNarration("I'll need to build an RSI screen. Let me first check the cache.Here's the data."))
      .toBe("Here's the data.");
    expect(stripLeadingNarration("I'll set this up. First let me check the cache.\n\nHere's the data."))
      .toBe("Here's the data.");
  });

  it('drops a narration-only assistant turn but keeps a tool-only one', () => {
    const raw = [
      { id: 'u1', type: 'user', text: 'What is INFY at?', time: { created: 1 } },
      { id: 'a1', type: 'assistant', text: 'Let me check the quote.', time: { created: 2 } },
      {
        id: 'a2', type: 'assistant', text: 'Checking the cache now...', time: { created: 3 },
        content: [{ id: 't1', type: 'tool', name: 'get_quote', state: { status: 'completed', output: { price: 1103.4 } } }],
      },
    ] as Message[];
    const list = deriveMessages(raw);
    expect(list.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(list[1].text).toBe('');
    expect(list[1].tools.map((tool) => tool.name)).toEqual(['get_quote']);
  });

  it('strips a tool-failure status and status preambles from a merged turn', () => {
    // The exact shape from the live "top gainers" transcript: four interim
    // assistant messages, the first one a tool failure, all before the answer.
    const raw = [
      { id: 'u1', type: 'user', text: 'Top gainers?', time: { created: 1 } },
      { id: 'a1', type: 'assistant', text: 'The market snapshot job failed on the first attempt. Let me retry it.', time: { created: 2 } },
      { id: 'a2', type: 'assistant', text: "I have the top gainers' names and percentage moves. Now I need their actual prices.", time: { created: 3 } },
      { id: 'a3', type: 'assistant', text: 'Now let me get the NIFTY 50 index level for the found ticker.', time: { created: 4 } },
      { id: 'a4', type: 'assistant', text: "Here's the picture from the last completed session.\n\n| Symbol | Change |\n|---|---|\n| INFY | +1.2% |", time: { created: 5 } },
    ] as Message[];
    const list = deriveMessages(raw);
    expect(list).toHaveLength(2);
    expect(list[1].text.startsWith("Here's the picture")).toBe(true);
    expect(list[1].text).not.toContain('Let me');
    expect(list[1].text).not.toContain('job failed');
  });
});

describe('sameViewMessages', () => {
  it('treats an identical polling payload as equal and a tool change as different', () => {
    const base: ViewMessage[] = [{
      id: 'a1', role: 'assistant', text: 'Cache has 381 symbols.', imageUris: [],
      tools: [{ id: 't1', name: 'get_data_cache', status: 'running' }], time: 10,
    }];
    const copy = base.map((m) => ({ ...m, tools: m.tools.map((tool) => ({ ...tool })) }));
    expect(sameViewMessages(base, copy)).toBe(true);
    const changed = [{ ...base[0], tools: [{ ...base[0].tools[0], status: 'success' as const }] }];
    expect(sameViewMessages(base, changed)).toBe(false);
  });
});
