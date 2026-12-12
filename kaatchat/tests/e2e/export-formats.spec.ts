import { test, expect, type Page } from '@playwright/test';
import { statSync, readFileSync } from 'node:fs';
import { ensureFixtures, probe } from './fixtures';

// HandBrake-style output: presets, target size, MOV, looping GIF, repeats,
// stills and PNG sequences — each file checked after it is written.
const fx = ensureFixtures();

async function open(page: Page) {
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles(fx.talk);
  await expect(page.locator('.asset').first().getByText('Loudness')).toBeVisible();
  await page.getByRole('button', { name: 'Export' }).first().click();
  return page.getByRole('dialog', { name: 'Export' });
}

async function save(page: Page, dialog: ReturnType<Page['getByRole']>, name: string) {
  const link = dialog.getByRole('link', { name: 'Save file' });
  await expect(link).toBeVisible({ timeout: 150_000 });
  const dl = page.waitForEvent('download');
  await link.click();
  const path = test.info().outputPath(name);
  await (await dl).saveAs(path);
  return path;
}

test('Discord 10 MB preset: a 720p H.264 MP4 under the target size', async ({ page }) => {
  const dialog = await open(page);
  await dialog.getByRole('button', { name: 'Discord 10 MB' }).click();
  await expect(dialog.getByTestId('export-estimate')).toContainText(/about 9(\.\d)? MB/);
  await dialog.getByRole('button', { name: /^Export \d/ }).click();
  const f = await save(page, dialog, 'discord.mp4');
  expect(statSync(f).size).toBeLessThan(10_000_000);
  const info = probe(f);
  expect(info.video).toMatch(/h264/);
  expect(info.video).toMatch(/1280x720/);
});

test('MOV with a 2× repeat', async ({ page }) => {
  test.setTimeout(240_000);
  const dialog = await open(page);
  await dialog.getByLabel('Format').selectOption('mov');
  await dialog.getByLabel('Repeat').fill('2');
  await dialog.getByRole('button', { name: /^Export \d/ }).click();
  const mov = probe(await save(page, dialog, 'out.mov'));
  expect(mov.duration).toBeGreaterThan(19.5);
  expect(mov.video).toMatch(/h264|hevc/);
});

test('Looping GIF, a PNG frame and a PNG sequence', async ({ page }) => {
  test.setTimeout(240_000);
  const dialog = await open(page);
  await dialog.getByRole('button', { name: 'Looping GIF' }).click();
  await dialog.getByRole('button', { name: /^Export \d/ }).click();
  const gif = await save(page, dialog, 'loop.gif');
  const head = readFileSync(gif);
  expect(head.subarray(0, 6).toString()).toBe('GIF89a');
  expect(head.includes(Buffer.from('NETSCAPE2.0'))).toBe(true); // loops forever
  expect(probe(gif).video).toMatch(/gif.*480x270/);

  await dialog.getByRole('button', { name: 'PNG frame' }).click();
  await dialog.getByRole('button', { name: /^Export frame at/ }).click();
  const png = readFileSync(await save(page, dialog, 'frame.png'));
  expect(png.subarray(1, 4).toString()).toBe('PNG');

  await dialog.getByLabel('Format').selectOption('png-seq');
  await dialog.getByRole('button', { name: 'Custom' }).click();
  await dialog.getByLabel('Width').fill('320');
  await dialog.getByLabel('Height').fill('180');
  await dialog.getByRole('button', { name: /^Export \d/ }).click();
  const zip = readFileSync(await save(page, dialog, 'frames.zip'));
  expect(zip.readUInt32LE(0)).toBe(0x04034b50);
  expect(zip.readUInt16LE(zip.length - 22 + 10)).toBe(150); // 10 s × 15 fps (kept from the GIF preset)
});
