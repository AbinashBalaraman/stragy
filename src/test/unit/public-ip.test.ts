import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetPublicIpCache, serverPublicIp } from '../../server/data/publicIp';

afterEach(() => {
  resetPublicIpCache();
  vi.unstubAllGlobals();
});

describe('Angel One public IP resolution', () => {
  it('prefers an explicit ANGEL_PUBLIC_IP override', async () => {
    const fetch = vi.fn();
    const ip = await serverPublicIp({ env: { ANGEL_PUBLIC_IP: '203.0.113.7' }, fetchImpl: fetch });
    expect(ip).toBe('203.0.113.7');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('discovers the egress IP, rejects malformed echo replies and caches the result', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response('<html>blocked</html>', { status: 200 }))
      .mockResolvedValueOnce(new Response('198.51.100.24\n', { status: 200 }));
    const first = await serverPublicIp({ env: {}, fetchImpl: fetch, forceRefresh: true });
    expect(first).toBe('198.51.100.24');
    const second = await serverPublicIp({ env: {}, fetchImpl: fetch });
    expect(second).toBe('198.51.100.24');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('returns null when no echo service yields a valid IP', async () => {
    const fetch = vi.fn(async () => { throw new Error('offline'); });
    expect(await serverPublicIp({ env: {}, fetchImpl: fetch, forceRefresh: true })).toBeNull();
  });
});
