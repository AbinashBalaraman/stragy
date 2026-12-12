import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

async function freePort() {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const address = socket.address();
  socket.close();
  await once(socket, 'close');
  if (!address || typeof address === 'string') throw new Error('No loopback port');
  return address.port;
}

test('provider cooldown spans workers and manual retry restores only one synthetic price', async ({ page }) => {
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  const cwd = await mkdtemp(join(tmpdir(), 'stragy-recovery-'));
  const build = resolve('dist/server');
  const fixture = resolve('e2e/fixtures/provider-recovery.cjs');
  const log = async (name: string) => (await readFile(join(cwd, name + '.log'), 'utf8')).trim().split('\n');
  let stop: (() => Promise<void>) | undefined;
  try {
    await mkdir(join(cwd, 'dist/server'), { recursive: true });
    await symlink(resolve('dist/client'), join(cwd, 'dist/client'), 'dir');
    await writeFile(join(cwd, 'dist/server/worker.cjs'),
      `require(${JSON.stringify(fixture)}); require(${JSON.stringify(join(build, 'worker.cjs'))});\n`);
    const server = spawn(process.execPath, ['--require', fixture, join(build, 'server.cjs')], {
      cwd, stdio: ['ignore','pipe','pipe'],
      env: { TEST_BUILD: build, NODE_ENV: 'production', HOST: '127.0.0.1', PORT: String(port),
        PUBLIC_ORIGIN: origin, DATA_MODE: 'real', MARKET_PROVIDER: 'yahoo', EXPOSURE_MODE: 'public-research',
        STORAGE_MODE: 'ephemeral', AI_PROVIDER: 'none' },
    });
    const closed = once(server, 'close');
    stop = async () => { server.kill('SIGTERM'); await closed; };
    let output = '';
    server.stdout.on('data', chunk => { output += chunk; });
    server.stderr.on('data', chunk => { output += chunk; });
    await expect.poll(() => output).toContain('"server_ready"');
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const posts: string[] = [];
    page.on('request', req => { if (req.method() === 'POST') posts.push(new URL(req.url()).pathname); });
    await page.goto(origin);
    await expect(page.getByLabel('Strategy name')).toBeVisible();
    const drawer = page.getByRole('button', { name: 'Open navigation' });
    if (await drawer.isVisible()) await drawer.click();
    const endpoint = '/api/v2/market-snapshots';
    const receipt = page.waitForResponse(origin + endpoint);
    await page.getByRole('navigation', {name:'Primary'}).getByRole('button', {name:'Market scanner', exact:true}).click();
    const first = await (await receipt).json();
    const job = async (id: string) => (await page.request.get(origin + '/api/v2/jobs/' + id)).json();
    await expect(page.getByText(/Coverage: 0 of 50 evaluated/).first()).toBeVisible();
    const retry = page.getByRole('button', {name:/Retry market snapshot/}).first();
    const gainers = page.getByTitle('Backtest active strategy on this gainer');
    await expect(retry).toBeDisabled();
    await expect(gainers).toHaveCount(0);
    await expect(page.getByText(/Generated sessions:|DETERMINISTIC_DEMO_V1/)).toHaveCount(0);
    const initial = (await job(first.jobId)).result;
    expect(initial).toMatchObject({mode:'real', status:'unavailable', trends:[], coverage:{requested:50,succeeded:0,unavailable:50}});
    expect(initial.retryAt).toBeGreaterThan(Date.now());

    // Exercise a fresh worker and a direct HTTP lookup during the very same cooldown.
    const probe = await page.request.post(origin + endpoint, {data:{universe:'NIFTY_50'}});
    expect(probe.status()).toBe(202);
    const second = await probe.json();
    expect(second.jobId).not.toBe(first.jobId);
    await expect.poll(async () => (await job(second.jobId)).result?.retryAt, {timeout:4500}).toBe(initial.retryAt);
    expect(new Set((await log('workers')).filter(id => id !== '0')).size).toBe(2);
    const bars = await page.request.get(origin + '/api/symbols/9/bars');
    expect(bars.status()).toBe(503);
    expect((await bars.json()).error.code).toBe('PROVIDER_HTTP');
    expect(bars.headers()['retry-after']).toMatch(/^[1-6]$/);
    await expect(retry).toBeEnabled();
    expect(await log('attempts')).toHaveLength(1);
    expect(posts).toEqual([endpoint]);

    await writeFile(join(cwd, 'allow-one'), '');
    const retried = page.waitForResponse(origin + endpoint);
    await retry.click();
    const third = await (await retried).json();
    await expect(page.getByText(/Coverage: 1 of 50 evaluated/).first()).toBeVisible();
    const result = (await job(third.jobId)).result;
    expect(result).toMatchObject({mode:'real', status:'partial', coverage:{requested:50,succeeded:1,unavailable:49},
      sourceCoverage:{YAHOO_PUBLIC_CHART:1}, trends:[{ticker:'RELIANCE',ltp:399,dataSource:'OHLCV_ANALYSIS'}]});
    expect(result.errors).toHaveLength(49);
    await expect(gainers).toHaveCount(1);
    await expect(page.getByText('₹399.00', {exact:true}).first()).toBeVisible();
    expect(await log('attempts')).toHaveLength(3);
    expect(posts).toEqual([endpoint, endpoint]);
  } finally {
    await stop?.();
    await rm(cwd, {recursive:true,force:true});
  }
});
