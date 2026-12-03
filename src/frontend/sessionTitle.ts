import type { SessionInfo } from './opencode/client';
import { formatMessageTime } from './timeLabel';

export const baseTitle = (s: SessionInfo): string => s.title || 'Untitled research';

/**
 * The first prompt is a better title than "New research chat" while the server
 * is still generating one. Keep it to one short line; the transcript itself
 * remains the full question.
 */
export function provisionalTitle(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim().replace(/^\/\w+\s+/, '');
  if (!clean) return '';
  const first = clean.split(/(?<=[.!?])\s/)[0] || clean;
  return first.length > 64 ? `${first.slice(0, 61).trimEnd()}…` : first;
}

/** Titles that repeat in the list. Sessions auto-title from their first prompt,
 *  so a run of "Greeting" threads is otherwise indistinguishable. */
export function duplicatedTitles(sessions: SessionInfo[]): Set<string> {
  const counts = new Map<string, number>();
  for (const s of sessions) {
    const title = baseTitle(s);
    counts.set(title, (counts.get(title) ?? 0) + 1);
  }
  return new Set([...counts].filter(([, count]) => count > 1).map(([title]) => title));
}

/** Row label: repeated titles carry their updated time so every row can be
 *  told apart without rewriting stored titles. */
export function displayTitle(s: SessionInfo, duplicated: Set<string>): string {
  const title = baseTitle(s);
  const at = s.time?.updated;
  if (!duplicated.has(title) || !at) return title;
  return `${title} · ${formatMessageTime(at)}`;
}
