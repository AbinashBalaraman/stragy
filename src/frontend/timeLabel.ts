/** NSE/BSE desk clock. Pinned so a reader sees market time whatever the machine's zone. */
const MARKET_TZ = 'Asia/Kolkata';

/** OpenCode stamps messages in epoch milliseconds; a seconds value would render as 1970. */
function toEpochMs(value: number): number {
  return value < 1e12 ? value * 1000 : value;
}

function dayKey(ms: number): string {
  return new Date(ms).toLocaleDateString('en-CA', { timeZone: MARKET_TZ });
}

/** Message clock: time only for today, "23 Nov, 17:38" for earlier days. */
export function formatMessageTime(value?: number, now: number = Date.now()): string {
  if (!value) return '';
  const at = toEpochMs(value);
  const time = new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: MARKET_TZ });
  if (dayKey(at) === dayKey(now)) return time;
  const day = new Date(at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: MARKET_TZ });
  return `${day}, ${time}`;
}

export function formatSessionDate(value?: number): string {
  if (!value) return '—';
  return new Date(toEpochMs(value)).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: MARKET_TZ });
}

/** Whole calendar days since the epoch, bucketed by market date. Comparing
 *  these avoids DST/host-timezone drift when grouping by "day". Accepts epoch
 *  millis or seconds, matching the other helpers in this module. */
export function marketDayIndex(value?: number): number {
  const [y, m, d] = dayKey(toEpochMs(value ?? 0)).split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
}

/** Chat-log day marker: relative for today/yesterday, explicit date otherwise.
 *  All boundaries follow the same market clock as message timestamps. */
export function formatDaySeparator(value?: number, now: number = Date.now()): string {
  if (!value) return '';
  const at = toEpochMs(value);
  const diff = marketDayIndex(now) - marketDayIndex(at);
  if (diff <= 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return formatSessionDate(at);
}
