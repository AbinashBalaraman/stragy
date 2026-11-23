import type { SessionInfo } from './opencode/client';
import { t, type Lang } from './i18n';
import { marketDayIndex } from './timeLabel';

export type SessionGroupKey = 'groupToday' | 'groupYesterday' | 'groupPrevious7' | 'groupEarlier';
export type SessionGroup = { key: SessionGroupKey; label: string; sessions: SessionInfo[] };

const GROUP_ORDER: SessionGroupKey[] = ['groupToday', 'groupYesterday', 'groupPrevious7', 'groupEarlier'];

/** Recency buckets for the session list, measured in whole market days.
 *  Input order (already sorted by sortSessions) is preserved inside each
 *  bucket; empty buckets are omitted. Sessions with no timestamp stay visible
 *  in "Earlier" rather than disappearing from the list. */
export function groupSessions(sessions: SessionInfo[], now: number = Date.now(), lang: Lang = 'en'): SessionGroup[] {
  const today = marketDayIndex(now);
  const buckets = new Map<SessionGroupKey, SessionInfo[]>();

  for (const s of sessions) {
    const updated = s.time?.updated;
    let key: SessionGroupKey;
    if (!updated) {
      key = 'groupEarlier';
    } else {
      const daysAgo = today - marketDayIndex(updated);
      key = daysAgo <= 0 ? 'groupToday'
        : daysAgo === 1 ? 'groupYesterday'
        : daysAgo <= 7 ? 'groupPrevious7'
        : 'groupEarlier';
    }
    const bucket = buckets.get(key);
    if (bucket) bucket.push(s);
    else buckets.set(key, [s]);
  }

  return GROUP_ORDER
    .filter((key) => buckets.has(key))
    .map((key) => ({ key, label: t(lang, key), sessions: buckets.get(key)! }));
}
