import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function download(page: Page, label: string) {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: label }).click();
  const file = await pending;
  return readFile(await file.path(), 'utf8');
}

async function navigate(page: Page, label: string, advanced = false) {
  const drawer = page.getByRole('button', { name: 'Open navigation' });
  if (await drawer.isVisible()) await drawer.click();
  const nav = page.getByRole('navigation', { name: 'Primary' });
  if (advanced && !await nav.getByRole('button', { name: label, exact: true }).isVisible()) {
    await nav.getByRole('button', { name: 'Advanced tools' }).click();
  }
  await nav.getByRole('button', { name: label, exact: true }).click();
}

test('review a generated screen, confirm one backtest and retain its exact evidence and strategy', async ({ page }) => {
  const writes: string[] = [], errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.method() === 'POST') writes.push(new URL(request.url()).pathname);
  });
  const send = async (text: string) => {
    await page.getByLabel('Research request').fill(text);
    await page.getByRole('button', { name: 'Send request' }).click();
  };
  const caps = await page.request.get('/api/v2/capabilities');
  expect(await caps.json()).toMatchObject({ mode: 'demo', liveTrading: false });
  await page.goto('/');
  await expect(page.getByText(/Demo workspace/)).toBeVisible();
  await page.getByRole('button', { name: /Find Nifty 50 RSI/ }).click();
  const screen = page.getByRole('article', { name: 'Research screen' });
  await expect(screen).toContainText('Demo data — not observed');
  await expect(screen).toContainText('Illustrative universe');
  const results = screen.getByLabel('Screen results');
  await expect(results).toContainText('DETERMINISTIC_DEMO_V1');
  await expect(results).toContainText('generated through 2026-09-30');
  await screen.getByText('Screen assumptions and provenance').click();
  await expect(screen.getByText(/RSI period 14/)).toBeVisible();

  await send('backtest this on RELIANCE');
  const review = page.getByRole('article', { name: 'Backtest review' });
  await expect(review).toContainText('Backtest RELIANCE');
  await expect(review).toContainText('2026-09-30');
  await expect(review).toContainText('preceding 20 completed bars');
  await send('use these assumptions');
  await expect(page.getByText(/assumptions are selected, but nothing was run/)).toBeVisible();
  expect(writes).toEqual(['/api/v2/research-chat', '/api/v2/scans']);

  const receipt = page.waitForResponse('**/api/v2/backtests');
  await review.getByRole('button', { name: 'Use these assumptions and run' }).click();
  const accepted = await receipt;
  expect(accepted.status()).toBe(202);
  const input = accepted.request().postDataJSON();
  expect(input).toMatchObject({ asOf: '2026-09-30', end: '2026-09-30', strategy: { universe: { symbolId: 9 } } });
  const headline = page.getByRole('article', { name: 'Backtest result' });
  await expect(headline).toContainText('generated demo bars');
  await expect(review).toHaveCount(0);
  const { jobId } = await accepted.json();
  const job = await (await page.request.get('/api/v2/jobs/' + jobId)).json();
  expect(job).toMatchObject({ id: jobId, kind: 'backtest', status: 'succeeded',
    result: { symbol: { ticker: 'RELIANCE' }, provenance: { mode: 'demo', asOf: input.asOf }, trades: [], ledger: [] } });
  await headline.getByRole('button', { name: 'Save tested strategy' }).click();
  await expect(headline.getByText(/Saved in this browser/)).toBeVisible();
  await headline.getByRole('button', { name: 'View details' }).click();

  const record = JSON.parse(await download(page, 'Download run JSON'));
  expect(record.runId).toBe(job.result.backtestId);
  expect(record.fills).toEqual(job.result.ledger);
  expect(record.dataset.checksum).toBe(job.result.provenance.checksum);
  expect(record.dataset.evaluated.count).toBe(job.result.bars.length);
  expect(record.strategy).toEqual(job.result.strategy);
  const csv = await download(page, 'Download trades CSV');
  expect(csv).toContain('"run","' + record.runId + '","RELIANCE","demo"');
  expect(csv.trim().split(/\r?\n/)).toHaveLength(2);
  expect(writes).toEqual(['/api/v2/research-chat', '/api/v2/scans', '/api/v2/backtests']);

  await page.reload();
  await navigate(page, 'Saved strategies');
  const saved = page.getByRole('article', { name: record.strategy.name });
  await saved.getByRole('button', { name: 'Load saved revision' }).click();
  await expect(page.getByLabel('Strategy name')).toHaveValue(record.strategy.name);
  await expect(page.getByLabel('entry lookback bars 2')).toHaveValue('20');
  expect(errors).toEqual([]);
});

test('a historical scanner run and its re-simulation retain the selected cutoff and reconcile fills', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText(/Demo workspace/)).toBeVisible();
  // Exercise the real builder and ledger using a deliberately permissive test
  // rule on the generated bars. This isn't an investment strategy.
  await navigate(page, 'Strategy builder', true);
  await page.getByLabel('Strategy name').fill('Positive volume fixture');
  for (const i of [1, 2, 3]) {
    await page.getByLabel('entry left operand ' + i).selectOption('volume');
    await page.getByLabel('entry operator ' + i).selectOption('gt');
    await page.getByLabel('entry right operand ' + i).selectOption('__constant');
    await expect(page.getByLabel('entry right constant ' + i)).toHaveValue('0');
  }
  await navigate(page, 'Market scanner', true);
  const date = page.locator('input[type=date]');
  await expect(date).toHaveAttribute('max', '2026-09-30');
  const gainer = page.getByTitle('Backtest active strategy on this gainer').first();
  await expect(gainer).toBeVisible();
  await date.fill('2026-07-15');
  await expect(page.getByText(/^Historical Session:/)).toBeVisible();
  await expect(date).toHaveAttribute('max', '2026-09-30');
  await expect(page.getByRole('button', { name: 'Reset to Latest' })).toBeVisible();
  const request = page.waitForResponse('**/api/v2/backtests');
  await gainer.click();
  const accepted = await request;
  expect(accepted.status()).toBe(202);
  const original = accepted.request().postDataJSON();
  expect(original).toMatchObject({ asOf: '2026-07-15', end: '2026-07-15' });
  await expect(page.getByRole('region', { name: 'Run evidence' })).toBeVisible();
  const first = JSON.parse(await download(page, 'Download run JSON'));
  expect(first.dataset).toMatchObject({mode:'demo', evaluated: { end: original.end }});
  expect(first.closedTrades.length).toBeGreaterThan(0);
  expect(first.accounting.openQuantity).toBe(0);
  expect(first.fills.length).toBe(first.closedTrades.length * 2);
  expect(first.accounting.finalCash).toBeCloseTo(first.metrics.finalEquity, 6);
  const csv = await download(page, 'Download trades CSV');
  expect(csv.trim().split(/\r?\n/)).toHaveLength(first.closedTrades.length + 2);

  const repeated = page.waitForResponse('**/api/v2/backtests');
  await page.getByRole('button', { name: 'Re-Simulate' }).click();
  const rerun = await repeated;
  expect(rerun.status()).toBe(202);
  const submitted = rerun.request().postDataJSON();
  expect(submitted).toMatchObject({ asOf: original.asOf, end: original.end, strategy: { universe: original.strategy.universe } });
  await expect(page.getByRole('button', { name: 'Re-Simulate' })).toBeEnabled();
  const second = JSON.parse(await download(page, 'Download run JSON'));
  expect(second.runId).not.toEqual(first.runId);
  expect(second.fills).toEqual(first.fills);
  expect(second.dataset.checksum).toBe(first.dataset.checksum);
  expect(second.metrics).toEqual(first.metrics);
  expect(second.strategy).toEqual(first.strategy);
});
