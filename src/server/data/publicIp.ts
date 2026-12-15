/**
 * Angel One SmartAPI requires X-ClientPublicIP to match the public IP making
 * the request. The old code shipped a hard-coded residential IP; on Render or
 * any other host that caused candle calls to fail with HTTP 403 "Access denied
 * because of exceeding access rate" (misleadingly mapped to an auth error).
 *
 * Resolution order:
 *   1. explicit ANGEL_PUBLIC_IP / SMARTAPI_PUBLIC_IP override (stable egress)
 *   2. short-lived discovery from public echo services
 *
 * Nothing here is secret; the value is only the caller's own egress IP.
 */

const ENDPOINTS = [
  'https://api.ipify.org',
  'https://checkip.amazonaws.com',
  'https://ifconfig.me/ip',
] as const;

const TTL_MS = 5 * 60_000;
const TIMEOUT_MS = 3_500;

let cached: { ip: string; at: number } | null = null;
let pending: Promise<string | null> | null = null;

function validIp(raw: string): string | null {
  const value = raw.trim();
  if (!value || value.length > 45 || /[^0-9a-fA-F:.]/.test(value)) return null;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
  if (ipv4) return ipv4.slice(1).every(part => Number(part) >= 0 && Number(part) <= 255) ? value : null;
  if (value.includes(':') && !value.includes('..')) return value;
  return null;
}

export function resetPublicIpCache(): void {
  cached = null;
  pending = null;
}

export interface PublicIpOptions {
  env?: Record<string, string | undefined>;
  fetchImpl?: (input: string, init?: any) => Promise<any>;
  timeoutMs?: number;
  forceRefresh?: boolean;
}

export async function serverPublicIp(options: PublicIpOptions = {}): Promise<string | null> {
  const env = options.env ?? process.env;
  const configured = (env.ANGEL_PUBLIC_IP ?? env.SMARTAPI_PUBLIC_IP ?? '').trim();
  if (configured) {
    const valid = validIp(configured);
    if (valid) return valid;
  }
  if (!options.forceRefresh && cached && Date.now() - cached.at < TTL_MS) return cached.ip;
  if (pending) return pending;

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  pending = (async () => {
    for (const url of ENDPOINTS) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(url, {
          method: 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store',
          headers: { Accept: 'text/plain' }, signal: controller.signal,
        });
        if (!response || !response.ok) {
          try { await response?.body?.cancel?.(); } catch { /* best effort */ }
          continue;
        }
        const text = await response.text();
        const ip = validIp(text);
        if (ip) {
          cached = { ip, at: Date.now() };
          return ip;
        }
      } catch {
        // Try the next echo endpoint; never block the request indefinitely.
      } finally {
        clearTimeout(timer);
      }
    }
    return cached?.ip ?? null;
  })();
  try {
    return await pending;
  } finally {
    pending = null;
  }
}
