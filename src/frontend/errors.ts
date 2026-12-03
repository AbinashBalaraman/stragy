/** Plain-language failure copy for the transcript. Raw API payloads stay in the
 *  console and in the server log; the reader gets the problem and the recovery. */
export function friendlyError(error: unknown): string {
  const raw = (error instanceof Error ? error.message : String(error || '')).trim();
  if (!raw) return 'Something went wrong. Your draft is safe — try again.';
  const detail = raw.replace(/^OpenCode \d+:\s*/, '').trim();
  const payload = /^[[{]/.test(detail);
  if (/\b401\b|\b403\b/.test(raw)) return 'Your session expired. Reload the desk and sign in again.';
  if (/\b429\b|rate.?limit/i.test(raw)) {
    return payload || !detail ? 'The desk is rate-limited right now. Wait a moment, then retry.' : detail.slice(0, 200);
  }
  if (/\b(?:500|502|503|504)\b|internal server/i.test(raw)) {
    return payload || !detail ? 'The engine returned an error. Your draft is safe — retry in a moment.' : detail.slice(0, 200);
  }
  if (/failed to fetch|networkerror|network error|load failed/i.test(raw)) return 'Cannot reach the desk. Check your connection, then retry.';
  if (/\b400\b/.test(raw)) {
    return payload || !detail ? 'The request was rejected. Try rephrasing it, or start a new thread.' : detail.slice(0, 240);
  }
  return (payload ? '' : detail).slice(0, 240) || 'Something went wrong. Your draft is safe — try again.';
}
