import { test, expect } from '@playwright/test';
import { ensureFixtures } from './fixtures';

const fx = ensureFixtures();

test('share for review: link → reviewer comments → feedback link → notes in the editor', async ({ page, context }) => {
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles(fx.talk);
  await expect(page.locator('.asset').first().getByText('Loudness')).toBeVisible();

  // Creator: make a review link. It carries the edit, not the footage.
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Share for review' });
  await expect(dialog.getByText(/Your videos stay on this device/)).toBeVisible();
  const linkBox = dialog.getByLabel('Review link');
  await expect(linkBox).toHaveValue(/#\/review\/k1\.[A-Za-z0-9_-]+$/);
  const link = await linkBox.inputValue();
  await expect(dialog.getByTestId('share-meta')).toContainText('Version 1');
  await dialog.getByRole('button', { name: 'Close' }).click(); // the dialog's own ×

  // Reviewer, in a new page: the edit's structure over a placeholder frame.
  const rv = await context.newPage();
  await rv.goto(link);
  await expect(rv.getByText('No footage in this link')).toBeVisible();
  await expect(rv.getByTestId('review-clip')).toContainText(/Clip 1 of 1 · talk\.webm/);
  await expect(rv.getByTestId('review-version')).toContainText('Version 1');
  await expect(rv.getByText(/out of date/)).toHaveCount(0);
  await rv.getByLabel('Playhead').fill('2');
  await rv.getByLabel('Your name').fill('Sam');
  const frame = rv.locator('.review-frame');
  const box = (await frame.boundingBox())!;
  await frame.click({ position: { x: box.width * 0.85, y: box.height * 0.15 } });
  await expect(rv.getByText('Pointing at the top right of the frame.')).toBeVisible();
  await rv.getByLabel('Comment', { exact: true }).fill('Logo is too small here');
  await rv.getByRole('button', { name: /Add comment at/ }).click();
  await rv.getByLabel('Comment', { exact: true }).fill('Cut this pause');
  await rv.getByRole('button', { name: /Add comment at/ }).click();
  await expect(rv.getByRole('list', { name: 'Your comments' }).locator('li')).toHaveCount(2);
  await rv.getByRole('button', { name: /Send feedback/ }).click();
  const reply = await rv.getByLabel('Feedback link').inputValue();
  expect(reply).toMatch(/#\/p\/[A-Za-z0-9_-]+\/feedback\/k1\./);

  // Creator opens the feedback link: the comments become preview notes.
  await page.goto(reply);
  const fb = page.getByRole('dialog', { name: 'Feedback from Sam' });
  await expect(fb.getByText('2 new comments added to the preview.')).toBeVisible();
  await expect(fb.getByRole('list', { name: 'Reviewer comments' })).toContainText('Logo is too small here');
  await expect(fb.getByText(/Out of date/)).toHaveCount(0);
  await fb.getByRole('button', { name: 'Show on the preview' }).click();
  const notes = page.getByRole('list', { name: 'Comments on this video' });
  await expect(notes).toContainText('Logo is too small here');
  await expect(notes).toContainText('Cut this pause');
  await expect(page).toHaveURL(/#\/p\/[A-Za-z0-9_-]+$/);
  const saved = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('kaatchat.notes.')).map((k) => localStorage.getItem(k)).join(''));
  expect(saved).toContain('Logo is too small here');

  // The edit changes: the old link now says it is out of date.
  await page.getByRole('button', { name: /Done commenting/ }).click();
  await page.getByLabel('Aspect').selectOption('9:16');
  await page.waitForTimeout(1500); // autosave
  await rv.goto('about:blank');
  await rv.goto(link);
  await expect(rv.getByText(/This link is out of date/)).toBeVisible();
});

test('a damaged review link shows a clear error', async ({ page }) => {
  await page.goto('/#/review/k1.not-a-real-link');
  await expect(page.getByText('Can’t open this review link')).toBeVisible();
  await expect(page.getByRole('alert')).toContainText(/incomplete or damaged/);
});
