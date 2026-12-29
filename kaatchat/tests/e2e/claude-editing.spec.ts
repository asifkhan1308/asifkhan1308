// Bugs found by driving the editor the way Claude does (28 December 2026).
import { test, expect, type Page } from '@playwright/test';
import { ensureFixtures } from './fixtures';

const fx = ensureFixtures();
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS' };

async function importTalk(page: Page) {
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles(fx.talk);
  await expect(page.locator('.asset').first().getByText('Loudness')).toBeVisible();
  await expect(page.locator('.asset').first().getByText('Framing')).toBeVisible();
}

for (const wait of [0, 900])
  test(`an edit survives a reload ${wait} ms later, with no recovery question`, async ({ page }) => {
    await importTalk(page);
    await page.getByRole('combobox', { name: 'Aspect' }).selectOption('1:1');
    await page.waitForTimeout(wait);
    await page.reload();
    await expect(page.getByRole('combobox', { name: 'Aspect' })).toHaveValue('1:1');
    await expect(page.getByText('Recovered project')).toHaveCount(0);
    // The temporary copy is gone once it has been saved properly.
    expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('kaatchat:leaving:')))).toEqual([]);
    // It is really in the saved project, not only in memory.
    await page.reload();
    await expect(page.getByRole('combobox', { name: 'Aspect' })).toHaveValue('1:1');
  });

test('an edit made just before closing the tab is there on the next visit', async ({ page, context }) => {
  await importTalk(page);
  const url = page.url();
  await page.getByRole('combobox', { name: 'Aspect' }).selectOption('4:5');
  await page.close({ runBeforeUnload: true });
  const next = await context.newPage();
  await next.goto(url);
  await expect(next.getByRole('combobox', { name: 'Aspect' })).toHaveValue('4:5');
});

test('Claude: a plan that would do nothing cannot be applied, and an overloaded reply is explained', async ({ page }) => {
  await importTalk(page);
  const editor = page.url();
  let status = 200;
  let commands: unknown[] = [];
  await page.route('https://api.anthropic.com/**', async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const body =
      status === 200
        ? { id: 'm', type: 'message', role: 'assistant', model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: `For the {talk} clip: ${JSON.stringify({ summary: 's', commands })}` }] }
        : { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } };
    return route.fulfill({ status, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  });
  await page.goto('/#/settings');
  const card = page.locator('.provider', { has: page.getByRole('heading', { name: 'Anthropic Claude' }) });
  await card.getByLabel('Enabled').check();
  await card.getByLabel('Anthropic Claude API key').fill('sk-ant-test');
  await card.getByRole('button', { name: 'Save key' }).click();
  await card.getByRole('button', { name: 'Use this' }).click();
  await page.goto(editor);
  const studio = page.locator('.panel.right');
  const ask = async () => {
    await studio.getByRole('textbox', { name: 'Request' }).fill('do it');
    await studio.getByRole('button', { name: 'Plan it' }).click();
  };

  commands = [{ type: 'set_transitions', kind: 'dissolve' }];
  await ask();
  await expect(studio.getByText('This would not change anything in your edit')).toBeVisible();
  await expect(studio.getByRole('button', { name: 'Apply' })).toBeDisabled();

  commands = [{ type: 'remove_ranges', ranges: [{ start: 50, end: 60 }] }];
  await ask();
  await expect(studio.getByText(/That range is outside the edit, which is 10\.0s long/)).toBeVisible();
  await expect(studio.getByRole('button', { name: 'Apply' })).toBeDisabled();

  status = 529;
  await ask();
  await expect(studio.getByText(/Claude is overloaded right now/)).toBeVisible();
});
