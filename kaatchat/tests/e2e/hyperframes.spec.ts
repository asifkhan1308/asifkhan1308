import { test, expect } from '@playwright/test';

// HyperFrames in the editor: a composition plays in the official player and
// renders on this device into a clip on the timeline — with GSAP and the
// HyperFrames runtime served by Kaatchat, never fetched from a CDN.
test('HyperFrames: preview a composition and add it to the timeline as a clip', async ({ page }) => {
  const external: string[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (!['localhost', '127.0.0.1'].includes(u.hostname) && u.protocol.startsWith('http')) external.push(r.url());
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByRole('button', { name: 'HyperFrames' }).click();
  const dlg = page.getByRole('dialog', { name: 'HyperFrames' });
  await dlg.getByLabel('Text for the templates').fill('Launch Day');
  await dlg.getByRole('button', { name: 'Lower third' }).click();
  await expect(dlg.getByLabel('Composition HTML')).toHaveValue(/Launch Day/);
  await expect(dlg.getByTestId('hf-meta')).toContainText(/1920×1080 · 4\.90 s/);
  await dlg.getByRole('button', { name: 'Add to timeline' }).click();
  await expect(dlg).toBeHidden({ timeout: 150_000 });
  await expect(page.getByText('HyperFrames clip added to the timeline.')).toBeVisible();
  await expect(page.locator('.asset')).toHaveCount(1);
  await expect(page.locator('.viewer canvas')).toBeVisible();
  expect(external).toEqual([]);
});

test('HyperFrames: a composition without a timeline says why it cannot be added', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByRole('button', { name: 'HyperFrames' }).click();
  const dlg = page.getByRole('dialog', { name: 'HyperFrames' });
  await dlg.getByLabel('Composition HTML').fill('<!doctype html><html><head><meta data-composition-id="x" data-width="640" data-height="360"></head><body><p>No timeline</p></body></html>');
  await expect(dlg.getByTestId('hf-meta')).toContainText('640×360');
  await expect(dlg.getByRole('alert')).toContainText('no GSAP timeline');
  await expect(dlg.getByRole('button', { name: 'Add to timeline' })).toBeDisabled();
});
