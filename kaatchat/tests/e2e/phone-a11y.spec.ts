import { test, expect } from '@playwright/test';
import { ensureFixtures } from './fixtures';

const fx = ensureFixtures();

/* Fixes from the Kaatchat audit: phone top bar (U3), sequence tabs (A5),
 * checkbox targets (A7). */

test.describe('phone width', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });

  test('Editor: nothing is squeezed, clipped or scrolls sideways', async ({ page }) => {
    await page.goto('/');
    await page.locator('input[type=file]').setInputFiles(fx.talk);
    await expect(page).toHaveURL(/#\/p\//);
    await expect(page.locator('.asset').first().getByText('Loudness')).toBeVisible();

    const m = await page.evaluate(() => {
      const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      const bar = document.querySelector('.tl-bar')!;
      const tr = document.querySelector('.transport')!;
      return {
        page: document.documentElement.scrollWidth,
        tlBarOverflow: bar.scrollWidth - bar.clientWidth,
        transportOverflow: tr.scrollWidth - tr.clientWidth,
        play: { w: box('.transport .btn.icon').width, h: box('.transport .btn.icon').height },
        timecode: box('.timecode').height,
        zoom: box('.tl-bar input[type=range]').height,
        zoomRight: box('.tl-bar input[type=range]').right,
      };
    });
    expect(m.page).toBeLessThanOrEqual(375);
    expect(m.tlBarOverflow).toBe(0);          // was 148 px: Mix and Zoom were cut off
    expect(m.transportOverflow).toBe(0);
    expect(m.play.w).toBeGreaterThanOrEqual(24); // was squeezed to 20 px
    expect(m.play.h).toBeGreaterThanOrEqual(24);
    expect(m.timecode).toBeLessThan(20);      // was wrapping onto two lines
    expect(m.zoom).toBeGreaterThanOrEqual(24);
    expect(m.zoomRight).toBeLessThanOrEqual(375);
  });

  test('Editor: no top bar control covers another', async ({ page }) => {
    await page.goto('/');
    await page.locator('input[type=file]').setInputFiles(fx.talk);
    await expect(page).toHaveURL(/#\/p\//);
    await expect(page.locator('.topbar')).toBeVisible();
    // The Ask box used to shrink to an icon on top of the jobs button.
    const covered = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.topbar button, .topbar select, .topbar input')]
        .filter((el) => el.getClientRects().length > 0)
        .filter((el) => {
          const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return r.left < 0 || r.right > window.innerWidth || !(hit && el.contains(hit));
        })
        .map((el) => el.getAttribute('aria-label') ?? el.title));
    expect(covered).toEqual([]);

    // The AI prompt is still one tap away.
    await page.locator('.topbar .drawer-toggle.right').tap();
    await expect(page.locator('.panel.right.open textarea').first()).toBeVisible();
  });

  test('Studio: canvas settings fold behind ⋯ and the top bar stays short', async ({ page }) => {
    await page.goto('/#/studio');
    const bar = page.locator('.v1-topbar');
    await expect(bar).toBeVisible();
    const size = page.getByRole('combobox', { name: 'Canvas size' });
    await expect(size).toBeHidden();
    // 4 stacked rows used to eat 191 px of a 812 px screen.
    expect((await bar.boundingBox())!.height).toBeLessThan(130);

    const more = page.getByRole('button', { name: /^Canvas settings/ });
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await more.click();
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await expect(size).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Frame rate' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Motion blur' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

    await more.click();
    await expect(size).toBeHidden();
  });
});

test('Studio on desktop has no ⋯ button and always shows canvas settings', async ({ page }) => {
  await page.goto('/#/studio');
  await expect(page.getByRole('combobox', { name: 'Canvas size' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Canvas settings/ })).toBeHidden();
});

test('Settings checkboxes are at least 24 × 24 px', async ({ page }) => {
  await page.goto('/#/settings');
  const boxes = page.locator('input[type=checkbox]');
  await expect(boxes.first()).toBeVisible();
  for (const b of await boxes.all()) {
    const r = (await b.boundingBox())!;
    expect(r.width).toBeGreaterThanOrEqual(24);
    expect(r.height).toBeGreaterThanOrEqual(24);
  }
});

test('sequence tabs: one button per tab, arrow keys move between them, delete sits outside the tablist', async ({ page }) => {
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles(fx.talk);
  await expect(page).toHaveURL(/#\/p\//);
  await page.getByRole('button', { name: 'New', exact: true }).click();

  const list = page.getByRole('tablist', { name: 'Sequences' });
  const tabs = list.getByRole('tab');
  await expect(tabs).toHaveCount(2);
  // A tab contains no other interactive element (was: buttons nested inside the tab).
  expect(await list.locator('[role=tab] button, [role=tab] input').count()).toBe(0);
  expect(await list.locator('button:not([role=tab])').count()).toBe(0);

  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(tabs.nth(1)).toHaveAttribute('tabindex', '0');
  await expect(tabs.nth(0)).toHaveAttribute('tabindex', '-1');

  await tabs.nth(1).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');
  await expect(tabs.nth(0)).toBeFocused();
  await page.keyboard.press('End');
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Home');
  await expect(tabs.nth(0)).toBeFocused();

  // Delete acts on the active sequence and lives next to, not inside, the list.
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: /^Delete sequence/ }).click();
  await expect(tabs).toHaveCount(1);
});
