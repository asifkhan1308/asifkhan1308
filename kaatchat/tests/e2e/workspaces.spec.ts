import { test, expect } from '@playwright/test';

// One editor, two workspaces: Video and Motion (the After Effects-style
// compositor), switched from the same top bar. Each project keeps its own
// motion composition.
test('switch a project between the Video and Motion workspaces', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(page).toHaveURL(/#\/p\/[A-Za-z0-9_-]+$/);
  const id = /#\/p\/([A-Za-z0-9_-]+)$/.exec(page.url())![1];
  const ws = page.getByRole('navigation', { name: 'Workspace' });
  await expect(ws.getByRole('link', { name: 'Video' })).toHaveAttribute('aria-current', 'page');

  await ws.getByRole('link', { name: 'Motion' }).click();
  await expect(page).toHaveURL(new RegExp(`#/p/${id}/motion$`));
  await expect(page.locator('.motionlab-v1')).toBeVisible();
  const mws = page.getByRole('navigation', { name: 'Workspace' });
  await expect(mws.getByRole('link', { name: 'Motion' })).toHaveAttribute('aria-current', 'page');
  // The composition belongs to this project and takes its name.
  await expect(page.getByLabel('Project name')).toHaveValue(/· motion$/);

  await mws.getByRole('link', { name: 'Video' }).click();
  await expect(page).toHaveURL(new RegExp(`#/p/${id}$`));
  await expect(page.locator('.editor')).toBeVisible();
});

test('old motion addresses open the one Motion workspace', async ({ page }) => {
  await page.goto('/#/motionlab');
  await expect(page.locator('.motionlab-v1')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: 'Motion' })).toHaveAttribute('aria-current', 'page');
});
