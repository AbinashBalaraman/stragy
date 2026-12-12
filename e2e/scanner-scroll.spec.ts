import { test, expect } from '@playwright/test';

test('the scanner scrolls to its rows without a browser-assisted click', async ({ page, isMobile }) => {
  await page.goto('/');
  await page.getByRole('button', { name: isMobile ? 'Scan' : 'Market scanner', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Market scanner' });
  const lastRow = panel.getByTitle('Backtest active strategy on this dip candidate').last();
  await expect(lastRow).toBeAttached();
  await expect(lastRow).not.toBeInViewport();
  const box = (await panel.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  // A locator click would implicitly scroll an overflow-hidden parent.
  await page.mouse.wheel(0, 5000);
  await expect(lastRow).toBeInViewport();
  expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await panel.focus();
  await page.keyboard.press('Home');
  await expect(panel.getByRole('button', { name: 'Reload snapshot' })).toBeInViewport();
});
