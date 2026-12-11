import { test, expect } from '@playwright/test';
import { ensureFixtures } from './fixtures';

const fx = ensureFixtures();

test('point at the preview, pin a comment, and send it to Ask with where and when', async ({ page }) => {
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles(fx.talk);
  await expect(page.locator('.asset').first().getByText('Loudness')).toBeVisible();
  await page.getByRole('button', { name: 'Comment' }).click();
  const canvas = page.locator('.viewer canvas');
  const box = (await canvas.boundingBox())!;
  await page.getByRole('button', { name: 'Click the preview to pin a comment' }).click({ position: { x: box.width * 0.15, y: box.height * 0.15 } });
  await page.getByLabel('Comment', { exact: true }).fill('Make this brighter');
  await page.getByRole('button', { name: 'Pin', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Comments on this video' })).toContainText('Make this brighter');
  await page.locator('.note-pin').first().hover();
  await page.getByRole('button', { name: 'Ask AI to do this' }).click();
  await expect(page.getByRole('tab', { name: /Ask/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('textarea').first()).toHaveValue(/Make this brighter \(at 00:00:00(:\d\d)?, the top left of the frame\)/);
  // Comments are kept per project in this browser.
  const saved = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('kaatchat.notes.')).map((k) => localStorage.getItem(k)).join(''));
  expect(saved).toContain('Make this brighter');
});

test('Blocks: search the catalog and insert a title through Ask', async ({ page }) => {
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles(fx.talk);
  await expect(page.locator('.asset').first().getByText('Loudness')).toBeVisible();
  await page.getByRole('tab', { name: 'Blocks' }).click();
  await page.getByLabel('Search blocks').fill('kinetic');
  await expect(page.locator('.blocks .chip')).toHaveCount(1);
  await page.getByRole('button', { name: 'Kinetic title' }).click();
  await page.getByLabel('Title text').fill('Launch Day');
  await page.getByRole('button', { name: 'Add kinetic title' }).click();
  await expect(page.getByText('Kaatchat wants to:')).toBeVisible();
  await expect(page.getByText(/Launch Day/).first()).toBeVisible();
});
