import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function download(page: Page, label: string) {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: label }).click();
  const file = await pending;
  return readFile(await file.path(), 'utf8');
}

async function navigate(page: Page, label: string) {
  const drawer = page.getByRole('button', { name: 'Open navigation' });
  if (await drawer.isVisible()) await drawer.click();
  const nav = page.getByRole('navigation', { name: 'Primary' });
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
  await expect(page.getByLabel('Strategy name')).toBeVisible();
  await navigate(page, 'Conversation');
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
  await expect(review.getByText('Review before running')).toBeInViewport();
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
  await send('Why no trades?');
  await expect(page.getByText(/0 closed trades.*An entry needs every entry condition/)).toBeVisible();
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
  // Exercise the real builder and ledger using a deliberately permissive test
  // rule on the generated bars. This isn't an investment strategy.
  await expect(page.getByLabel('Strategy name')).toBeVisible();
  await page.getByLabel('Strategy name').fill('Positive volume fixture');
  for (const i of [1, 2, 3]) {
    await page.getByLabel('entry left operand ' + i).selectOption('volume');
    await page.getByLabel('entry operator ' + i).selectOption('gt');
    await page.getByLabel('entry right operand ' + i).selectOption('__constant');
    await expect(page.getByLabel('entry right constant ' + i)).toHaveValue('0');
  }
  const calendarRequests: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/market/dates') calendarRequests.push(request.url());
  });
  await navigate(page, 'Market scanner');
  const date = page.locator('input[type=date]');
  await expect(date).toHaveAttribute('max', '2026-09-30');
  const gainer = page.getByTitle('Backtest active strategy on this gainer').first();
  await expect(gainer).toBeVisible();
  await expect(page.getByText(/Generated sessions: .*2026-09-30/)).toBeVisible();
  await expect(page.getByText(/Coverage: 85 of 85 evaluated; 0 unavailable/)).toBeVisible();
  await expect(page.getByText('84 stocks in rankings', { exact: true })).toBeVisible();
  await expect(page.getByText(/Stock rankings exclude benchmark indices/)).toBeVisible();
  await date.fill('2026-07-15');
  await expect(page.getByText(/^Historical Session:/)).toBeVisible();
  await expect(date).toHaveAttribute('max', '2026-09-30');
  await expect(page.getByRole('button', { name: 'Reset to Latest' })).toBeVisible();
  expect(calendarRequests).toEqual([]);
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

test('resume a screen on another stock without restoring consent, recalculating or changing the workspace', async ({page}) => {
  const posted: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST') posted.push(new URL(request.url()).pathname);
  });
  const ask = async (text: string) => {
    await page.getByLabel('Research request').fill(text);
    await page.getByLabel('Research request').press('Enter');
  };
  await page.goto('/');
  const builderName = await page.getByLabel('Strategy name').inputValue();
  await navigate(page, 'Conversation');
  await expect(page.getByText(/Demo workspace/)).toBeVisible();
  await page.getByRole('button', {name:/Find Nifty 50 RSI/}).click();
  await expect(page.getByLabel('Screen results')).toContainText('DETERMINISTIC_DEMO_V1');
  await ask('backtest this on RELIANCE');
  const review = page.getByRole('article', {name:'Backtest review'});
  await expect(review).toContainText('Backtest RELIANCE');
  await page.reload();
  await expect(page.getByLabel('Strategy name')).toHaveValue(builderName);
  await navigate(page, 'Conversation');
  await expect(page.getByLabel('Research context')).toContainText('Restored');
  await expect(page.getByLabel('Screen results')).toHaveCount(0);
  await expect(review).toHaveCount(0);
  await ask('run it');
  await expect(page.getByText(/no current backtest review to approve/)).toBeVisible();
  await ask('What are we testing?');
  await expect(page.getByText(/RELIANCE · Daily screen through 2026-09-30/)).toBeVisible();
  await ask('same for TCS');
  await expect(review).toContainText('Backtest TCS');
  await expect(review).toContainText('2026-09-30');
  await expect(review).toContainText('preceding 20 completed bars');
  await page.getByRole('button', {name: 'Inspect context'}).click();
  await expect(page.getByLabel('Remembered rules')).toContainText('TCS');
  await page.getByRole('button', {name:'Forget context'}).click();
  await expect(review).toHaveCount(0);
  await expect(page.getByText('same for TCS', {exact:true})).toBeVisible();
  await page.reload();
  await navigate(page, 'Conversation');
  await expect(page.getByLabel('Research context')).toHaveCount(0);
  await ask('same for TCS');
  await expect(page.getByText(/No confirmed screen or draft/)).toBeVisible();
  expect(posted).toEqual(['/api/v2/research-chat', '/api/v2/scans']);
});

async function ask(page: Page, text: string) {
  await page.getByLabel('Research request').fill(text);
  await page.getByRole('button', {name:'Send request'}).click();
}

test('the review target stays separate from the Builder stock and template name without submitting', async ({page}) => {
  const writes: string[] = [];
  await page.route('**/*', route => {
    if (route.request().method() === 'GET') return route.continue();
    writes.push(route.request().method());
    return route.abort();
  });
  await page.goto('/');
  const builderStock = page.locator('#btn-symbol-pill-trigger');
  await expect(builderStock).toContainText('RELIANCE');
  const template = await page.getByLabel('Strategy name').inputValue();
  await expect(page.getByLabel('Strategy name')).toHaveValue(/Reliance/i);
  // Change the actual Builder instrument without renaming the original template.
  await builderStock.click();
  await page.getByRole('button', {name: /^INFY\b/}).first().click();
  await expect(builderStock).toContainText('INFY');
  await navigate(page, 'Conversation');
  await ask(page, 'Backtest my strategy on TCS');
  const review = page.getByRole('article', {name: 'Backtest review'});
  await expect(review.getByRole('heading', {name: 'Backtest TCS', exact: true})).toBeInViewport();
  await expect(review.getByText('Builder stays on INFY.')).toBeInViewport();
  await expect(review).toContainText('Workspace strategy “' + template + '”');
  await ask(page, 'What are we testing?');
  await expect(page.getByText(/Workspace review · TCS/)).toContainText('Builder stays on INFY.');
  await review.getByRole('button', {name: 'Cancel review'}).click();
  await expect(review).toHaveCount(0);
  await navigate(page, 'Strategy builder');
  await expect(builderStock).toContainText('INFY');
  await expect(page.getByLabel('Strategy name')).toHaveValue(template);

  // A valid, unbroken name must not push the review beyond a phone screen.
  const longName = 'INFY' + 'x'.repeat(190);
  await page.getByLabel('Strategy name').fill(longName);
  await navigate(page, 'Conversation');
  await ask(page, 'Backtest my strategy');
  await expect(review.getByRole('heading', {name: 'Backtest INFY', exact: true})).toBeVisible();
  await expect(review).toContainText(longName);
  await expect(review).not.toContainText('Builder stays on');
  expect(await review.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect(writes).toEqual([]);
});

test('review the builder against a different stock and recap the actual completed run', async ({page}) => {
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST') writes.push(new URL(request.url()).pathname);
  });
  await page.goto('/');
  await expect(page.getByRole('button',{name:'Run backtest',exact:true})).toBeEnabled();
  await page.getByLabel('Strategy name').fill('My saved setup');
  await navigate(page,'Conversation');
  await ask(page,'What are we testing?');
  await expect(page.getByText(/Workspace strategy · RELIANCE/)).toBeVisible();
  await ask(page,'Backtest my strategy on TCS');
  const review = page.getByRole('article',{name:'Backtest review'});
  await expect(review.getByRole('heading', {name: 'Backtest TCS', exact: true})).toBeVisible();
  await expect(review).toContainText('Workspace strategy “My saved setup”');
  await expect(review).toContainText('Generated demo bars only');
  await ask(page,'use these assumptions');
  expect(writes).toEqual([]);
  const receipt = page.waitForResponse('**/api/v2/backtests');
  await review.getByRole('button',{name:'Use these assumptions and run'}).click();
  expect((await receipt).status()).toBe(202);
  await expect(page.getByRole('article',{name:'Backtest result'})).toContainText('TCS');
  await ask(page,'What are we testing?');
  const summary = page.getByText(/Completed backtest · TCS · cutoff 2026-09-30/);
  await expect(summary).toContainText('generated bars, not observed market prices');
  await navigate(page,'Strategy builder');
  await expect(page.getByLabel('Strategy name')).toHaveValue('My saved setup');
  await expect(page.getByText('RELIANCE',{exact:true}).first()).toBeVisible();
  expect(writes).toEqual(['/api/v2/backtests']);
});

test('manual instrument recovery keeps the draft and never submits a backtest', async ({page}) => {
  let recovered = false;
  let submissions = 0;
  page.on('request', req => { if (req.method() === 'POST') submissions++; });
  await page.route('**/api/symbols', route => recovered ? route.continue() : route.fulfill({status:503, json:{error:{code:'MEMBERSHIP_UNAVAILABLE'}}}));
  await page.goto('/');
  const retry = page.getByRole('button',{name:'Retry instruments'});
  const run = page.getByRole('button',{name:'Run backtest',exact:true});
  await expect(retry).toBeVisible();
  await expect(run).toBeDisabled();
  await page.getByLabel('Strategy name').fill('Preserved during outage');
  await navigate(page,'Backtest analytics');
  await expect(page.getByRole('button',{name:'Run Backtest Now'})).toBeDisabled();
  await navigate(page,'Conversation');
  await ask(page,'Backtest my strategy on TCS');
  await expect(page.getByText(/Choose Retry instruments/)).toBeVisible();
  recovered = true;
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(page.getByText(/Choose Retry instruments/)).toBeVisible();
  await navigate(page,'Strategy builder');
  await expect(run).toBeEnabled();
  await expect(page.getByLabel('Strategy name')).toHaveValue('Preserved during outage');
  expect(submissions).toBe(0);
});

test('a verified instrument alone is not price coverage; retain a failed review without retry', async ({page}) => {
  let attempts = 0;
  const symbol = {id:9, ticker:'RELIANCE', name:'Reliance Industries', sector:'Energy', exchange:'NSE', currentPrice:0, changePercent:0};
  await page.route('**/api/symbols', route => route.fulfill({json:{mode:'real', symbols:[symbol]}}));
  await page.route('**/api/v2/backtests', route => {
    attempts++;
    return route.fulfill({status:503, headers:{'Retry-After':'120'}, json:{error:{code:'PROVIDER_HTTP', message:'Public data HTTP 429'}}});
  });
  await page.goto('/');
  await expect(page.getByText(/Instrument list loaded. Price history is checked separately/)).toBeVisible();
  await expect(page.getByText(/Observed public daily data|Delayed daily data/)).toHaveCount(0);
  await navigate(page,'Conversation');
  await ask(page,'Backtest my strategy');
  const review = page.getByRole('article',{name:'Backtest review'});
  await review.getByRole('button',{name:'Use these assumptions and run'}).click();
  await expect(review.getByRole('alert')).toContainText(/HTTP 429.*No generated prices.*manually after/);
  await expect(page.getByRole('alert')).toHaveCount(1);
  await expect(page.getByRole('article',{name:'Backtest result'})).toHaveCount(0);
  await navigate(page,'Strategy builder');
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(attempts).toBe(1);
});

test('a failed rerun keeps the previous evidence labelled until a confirmed retry succeeds', async ({ page }) => {
  const route = '**/api/v2/backtests';
  const capabilities = await page.request.get('/api/v2/capabilities');
  expect(await capabilities.json()).toMatchObject({ mode: 'demo', liveTrading: false });
  await page.goto('/');
  const run = page.getByRole('button', { name: 'Run backtest', exact: true });
  await expect(run).toBeVisible();
  await expect(page.getByText(/^Instrument #\d+ unavailable$/)).toHaveCount(0);
  await run.click();
  const evidence = page.getByRole('region', { name: 'Run evidence' });
  await expect(evidence).toBeVisible();
  const first = JSON.parse(await download(page, 'Download run JSON'));
  expect(first.dataset.mode).toBe('demo');
  expect(first.runId).toBeTruthy();

  const rerun = page.getByRole('button', { name: 'Re-Simulate', exact: true });
  await page.route(route, intercepted => intercepted.fulfill({
    status: 503,
    json: { error: { code: 'DATA_UNAVAILABLE', message: 'Daily bars temporarily unavailable.' } },
  }), { times: 1 });
  const failed = page.waitForResponse(route);
  await rerun.click();
  const rejected = await failed;
  expect(rejected.status()).toBe(503);
  const notice = page.getByRole('alert').filter({ hasText: 'Rerun failed' });
  await expect(notice).toContainText('Daily bars temporarily unavailable.');
  await expect(notice).toContainText('Showing the previous successful run for ' + first.instrument.ticker + ' through ' + first.dataset.evaluated.end);
  await expect(notice).toContainText('All metrics and downloads below belong to that run.');
  await expect(evidence).toBeVisible();
  expect(JSON.parse(await download(page, 'Download run JSON'))).toEqual(first);

  // The one-shot route has expired. Only this second click starts a new server job.
  const retry = page.waitForResponse(route);
  await rerun.click();
  const accepted = await retry;
  expect(accepted.status()).toBe(202);
  expect(accepted.request().postDataJSON()).toEqual(rejected.request().postDataJSON());
  await expect(rerun).toBeEnabled();
  await expect(notice).toHaveCount(0);
  const { jobId } = await accepted.json();
  const job = await (await page.request.get('/api/v2/jobs/' + jobId)).json();
  expect(job.status).toBe('succeeded');
  const recovered = JSON.parse(await download(page, 'Download run JSON'));
  expect(recovered.runId).toBe(job.result.backtestId);
  expect(recovered.runId).not.toBe(first.runId);
  expect(recovered.strategy).toEqual(first.strategy);
  expect(recovered.dataset.evaluated).toEqual(first.dataset.evaluated);
});

test('resetting a failed chat review removes only its warning and retains completed evidence', async ({page}) => {
  await page.goto('/');
  await page.getByRole('button', {name:'Run backtest',exact:true}).click();
  const evidence = page.getByRole('region',{name:'Run evidence'});
  await expect(evidence).toBeVisible();
  const previous = JSON.parse(await download(page,'Download run JSON'));
  let attempts = 0;
  await page.route('**/api/v2/backtests', route => {
    attempts++;
    return route.fulfill({status:503,json:{error:{code:'DATA_UNAVAILABLE',message:'Fixture unavailable.'}}});
  });
  for (const name of ['New chat','Delete this chat']) {
    await navigate(page,'Conversation');
    await ask(page,'Backtest my strategy on TCS');
    const review = page.getByRole('article',{name:'Backtest review'});
    await review.getByRole('button',{name:'Use these assumptions and run'}).click();
    await expect(review.getByRole('alert')).toContainText('Fixture unavailable.');
    await navigate(page,'Backtest analytics');
    await expect(page.getByRole('alert')).toContainText('Chat backtest failed for TCS');
    await navigate(page,'Conversation');
    await page.getByRole('button',{name,exact:true}).first().click();
    await expect(review).toHaveCount(0);
    await navigate(page,'Backtest analytics');
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(JSON.parse(await download(page,'Download run JSON'))).toEqual(previous);
  }
  expect(attempts).toBe(2);
});

test('a rejected ticker is not a selection while clarifying the stock', async ({page}) => {
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST') writes.push(new URL(request.url()).pathname);
  });
  await page.goto('/');
  await expect(page.getByRole('button', {name: 'Run backtest', exact: true})).toBeEnabled();
  await navigate(page, 'Conversation');
  await ask(page, 'What are we testing?');
  await ask(page, 'Backtest my strategy on');
  await expect(page.getByText(/Which stock should I test/)).toBeVisible();
  const review = page.getByRole('article', {name: 'Backtest review'});
  await ask(page, 'no TCS');
  await expect(page.getByText(/No backtest was prepared/)).toBeVisible();
  await expect(review).toHaveCount(0);
  await ask(page, 'Backtest my strategy on no TCS');
  await expect(page.getByText(/Which stock should I use instead/)).toBeVisible();
  await expect(review).toHaveCount(0);
  for (const refusal of ['please, no TCS', 'not TCS', 'anything except TCS', 'not TCS, use INFY']) {
    await ask(page, refusal);
    await expect(page.getByText(/Which stock should I use instead/).last()).toBeVisible();
    await expect(review).toHaveCount(0);
  }
  await ask(page, 'run it');
  await expect(page.getByText(/no current backtest review to approve/)).toBeVisible();
  await ask(page, 'INFY');
  await expect(review).toContainText('Backtest INFY');
  expect(writes).toEqual([]);
});

test('visitor edits stay local through lookups, scanner navigation and a named revision download', async ({page}) => {
  const writes:string[]=[];
  page.on('request',r=>{if(r.method()==='POST')writes.push(new URL(r.url()).pathname);});
  await page.goto('/');
  await expect(page.getByLabel('Strategy name')).toBeVisible();
  await navigate(page,'Conversation');
  for (const edit of [
    'Set slippage to 4 bps','Set fixed quantity to 10 shares','Set drawdown cutoff to 11.5%',
    'Set take profit to 2R','Set trailing stop to 1.8 times ATR(10)','Set trailing activation to 3%',
    'Add EMA(20) as demoEma','Add entry rule: close crosses above demoEma','Set indicator demoEma period to 30',
  ]) await ask(page,edit);
  const proposal=page.getByRole('article',{name:'Draft proposal'}).locator('pre');
  const openDetails=async()=>{
    if (!await proposal.isVisible()) await page.getByText('Warnings, assumptions and complete strategy',{exact:true}).click();
    await expect(proposal).toBeVisible();
  };
  await openDetails();
  const draft=JSON.parse(await proposal.innerText());
  expect(draft.risk).toMatchObject({
    positionSizing:{type:'fixedQty',quantity:10},maxDrawdownCutoff:11.5,
    takeProfit:{type:'rr',value:2},trailingStop:{type:'atr',value:1.8,atrPeriod:10,activation:3},
  });
  expect(draft.indicators.at(-1)).toMatchObject({id:'demoEma',params:{period:30}});
  expect(draft.rules.entry.at(-1)).toMatchObject({leftIndicator:'close',operator:'crossesAbove',rightIndicator:'demoEma'});
  expect(draft.costs.slippageBps).toBe(4);
  await ask(page,'Do not set slippage to 95 bps');
  await ask(page,'List template categories');
  await ask(page,'Show me the strategy templates');
  await expect(page.getByText(/built-in templates:/)).toContainText('rsi_mean_reversion');
  await ask(page,'Show 52-week lows in scanner');
  await expect(page.getByText('Within 6% of the lowest price in up to 250 daily bars')).toBeVisible();
  await navigate(page,'Conversation');
  await ask(page,'Open volume profile in scanner');
  await expect(page.getByLabel('Model symbol').locator('option:checked')).toHaveText(/^TCS -/);
  await navigate(page,'Conversation');
  await openDetails();
  expect(JSON.parse(await proposal.innerText())).toEqual(draft);
  await ask(page,'Apply this draft');
  await expect(page.getByText(/Draft applied to the workspace/)).toBeVisible();
  await ask(page,'Save my strategy as Sandstone');
  await expect(page.getByText(/Saved the current Builder strategy/)).toBeVisible();
  await ask(page,'Rename saved strategy "Sandstone" to "Seawater"');
  await expect(page.getByText(/Renamed the saved copy/)).toBeVisible();
  const download=page.waitForEvent('download');
  await ask(page,'Download saved strategy "Seawater" revision 1 as JSON');
  expect(JSON.parse(await readFile(await (await download).path(),'utf8'))).toEqual({...draft,id:expect.stringMatching(/^[0-9a-f-]{36}$/i),name:'Sandstone'});
  expect(writes).toEqual(['/api/v2/market-snapshots']);
});

test('Analytics filters and saved copies use completed evidence, not a later Builder edit', async ({page})=>{
  const writes:string[]=[];
  page.on('request',r=>{if(r.method()==='POST')writes.push(new URL(r.url()).pathname);});
  await page.goto('/');
  await expect(page.getByLabel('Strategy name')).toBeVisible();
  await navigate(page,'Conversation');
  await ask(page,'Show losing trades on page 2');
  await expect(page.getByText(/No full Analytics evidence/)).toBeVisible();
  await ask(page,'Set slippage to 4 bps');
  await ask(page,'Apply this draft');
  await expect(page.getByText(/Draft applied to the workspace/)).toBeVisible();
  await ask(page,'Backtest my strategy on TCS');
  await page.getByRole('article',{name:'Backtest review'}).getByRole('button',{name:'Use these assumptions and run'}).click();
  await ask(page,'Set slippage to 12 bps');
  await ask(page,'Apply this draft');
  await expect(page.getByText(/Draft applied to the workspace/)).toBeVisible();
  await ask(page,'Do not save my last tested strategy as Cedar');
  await expect(page.getByText(/No action taken/)).toBeVisible();
  await ask(page,'Save my last tested strategy as Cedar');
  await expect(page.getByText(/Saved the tested strategy for TCS/)).toBeVisible();
  const pending=page.waitForEvent('download');
  await ask(page,'Download saved strategy "Cedar" revision 1 as JSON');
  expect(JSON.parse(await readFile(await (await pending).path(),'utf8'))).toMatchObject({
    name:'Cedar',costs:{slippageBps:4},universe:{symbolId:11},
  });
  await ask(page,'Show winning trades');
  await expect(page.getByRole('button',{name:/^Wins \(/,pressed:true})).toBeVisible();
  await navigate(page,'Conversation');
  await ask(page,'Show fee explanations');
  await expect(page.getByRole('button',{name:'Hide fee explanations'})).toBeVisible();
  await navigate(page,'Conversation');
  await ask(page,'Open the risk tab in Builder');
  await expect(page.getByLabel('Slippage basis points')).toHaveValue('12');
  expect(writes).toEqual(['/api/v2/backtests']);
});
