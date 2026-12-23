import { test, expect } from '@playwright/test';

// Text to animation in the HyperFrames workspace (After Effects-style panels):
// a sentence becomes layers, a stopwatch adds keyframes, the composition plays
// in the official HyperFrames player and renders on this device into a clip
// in the video — with GSAP and the runtime served by Kaatchat, never a CDN.
test('HyperFrames: describe an animation, keyframe it, add it to the video', async ({ page }) => {
  const external: string[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.protocol.startsWith('http') && !['localhost', '127.0.0.1'].includes(u.hostname)) external.push(r.url());
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: 'HyperFrames' }).click();
  await expect(page).toHaveURL(/#\/p\/[A-Za-z0-9_-]+\/hyperframes$/);

  await page.getByLabel('Describe an animation').fill('"Launch Day" "Join us live" letter by letter in yellow on navy, 4 seconds');
  await page.getByRole('button', { name: 'Animate', exact: true }).click();
  await expect(page.getByText(/Built-in rules understood: .*letters animation/)).toBeVisible();
  const layers = page.getByRole('complementary', { name: 'Layers' });
  await expect(layers.getByText('Launch Day')).toBeVisible();
  await expect(layers.getByText('Join us live')).toBeVisible();
  await expect(page.getByTestId('hfw-time')).toContainText('/ 0:04.00');

  // The stopwatch: animate Scale, change it later on, see the keyframe diamonds.
  await layers.getByText('Launch Day').click();
  await page.getByRole('button', { name: 'Stopwatch for Scale' }).click();
  const ruler = page.getByRole('slider', { name: 'Playhead' });
  const box = (await ruler.boundingBox())!;
  await ruler.click({ position: { x: box.width * 0.3, y: 8 } });
  await page.getByLabel('Scale', { exact: true }).fill('150');
  await expect(page.getByRole('button', { name: /^Keyframe Scale at/ })).toHaveCount(2);

  // Code shows the HyperFrames composition the layers compile to.
  await page.getByRole('tab', { name: 'Code' }).click();
  await expect(page.getByLabel('Composition HTML')).toHaveValue(/window\.__timelines\["kaatchat-scene"\]/);

  await page.getByRole('button', { name: 'Add to video' }).click();
  await expect(page).toHaveURL(/#\/p\/[A-Za-z0-9_-]+$/, { timeout: 150_000 });
  await expect(page.getByText('HyperFrames clip added to the timeline.')).toBeVisible();
  await expect(page.locator('.asset')).toHaveCount(1);
  expect(external).toEqual([]);
});

test('HyperFrames: hand-edited code without a timeline cannot be added, and layers come back', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: 'HyperFrames' }).click();
  await page.getByRole('tab', { name: 'Code' }).click();
  await page.getByLabel('Composition HTML').fill('<!doctype html><html><head></head><body><div data-composition-id="x" data-width="640" data-height="360"><p>No timeline</p></div></body></html>');
  await expect(page.getByText(/edited the code by hand/).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add to video' })).toBeDisabled();
  await page.getByRole('button', { name: 'Back to layers' }).click();
  await expect(page.getByRole('complementary', { name: 'Layers' }).getByRole('listitem')).not.toHaveCount(0);
});
