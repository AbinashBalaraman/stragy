// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { sameOrigin } from '../../frontend/sameOrigin';

afterEach(() => {
  document.querySelectorAll('base').forEach((el) => el.remove());
});

describe('sameOrigin', () => {
  it('leaves ordinary paths relative', () => {
    expect(sameOrigin('/api/v2/market/cache')).toBe('/api/v2/market/cache');
  });

  it('resolves against the origin when the document base carries basic-auth userinfo', () => {
    const base = document.createElement('base');
    base.href = 'http://user:pass@localhost/';
    document.head.appendChild(base);
    expect(document.baseURI).toContain('@');

    const url = sameOrigin('/api/v2/market/cache');
    expect(url).toBe(`${window.location.origin}/api/v2/market/cache`);
    expect(url).not.toContain('@');
  });
});
