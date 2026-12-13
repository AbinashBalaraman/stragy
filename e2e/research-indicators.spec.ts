import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

test('loads both causal RSI presets and runs one generated backtest through the Builder', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const external: string[] = [];
  await page.route('**/*', async route => {
    if (new URL(route.request().url()).origin !== origin) {
      external.push(route.request().method());
      await route.abort();
    } else await route.continue();
  });
  await page.goto('/');
  let backtestPosts = 0;
  page.on('request',req=>{
    if (req.method()==='POST' && new URL(req.url()).pathname==='/api/v2/backtests') backtestPosts++;
  });
  for (const name of ['RSI Downtrend-Line Breakout Near Lows','RSI Trendline Breakout, Last 5 Sessions']) {
    const menu = page.getByRole('button',{name:'Open navigation'});
    if (await menu.isVisible()) await menu.click();
    await page.getByRole('navigation',{name:'Primary'}).getByRole('button',{name:'Saved strategies',exact:true}).click();
    const tpl = page.getByRole('heading',{name,exact:true}).locator('xpath=../../..');
    await expect(tpl.getByText(/Falling RSI/)).toBeVisible();
    await tpl.getByRole('button',{name:'Load Template into Builder'}).click();
    await expect(page.getByLabel('Strategy name')).toHaveValue(name);
    await expect(page.getByLabel('fallingRsi maxSpan')).toHaveValue('180');
    await expect(page.getByLabel('distanceFromLow period')).toHaveValue('250');
  }
  await page.getByRole('button',{name:'Run backtest',exact:true}).click();
  await expect(page.getByRole('region',{name:'Run evidence'})).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button',{name:'Download run JSON'}).click(),
  ]);
  const record = JSON.parse(await readFile(await download.path(),'utf8'));
  expect(record.dataset).toMatchObject({mode:'demo',source:'DETERMINISTIC_DEMO_V1'});
  expect(record.strategy.name).toBe('RSI Trendline Breakout, Last 5 Sessions');
  expect(backtestPosts).toBe(1);
  expect(external).toEqual([]);
});
