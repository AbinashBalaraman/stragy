import type { SessionInfo } from './opencode/client';

export const baseTitle = (s: SessionInfo): string => s.title || 'Untitled research';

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
  return `${title} · ${new Date(at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`;
}
