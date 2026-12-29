// Launches the real Electron app (desktop/main.cjs) and checks the security
// posture and a real import. Requires `npm --prefix desktop install` and a
// display (xvfb-run on Linux CI).

import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { ensureFixtures, ffmpeg, FIXTURES, probe } from '../e2e/fixtures';
import { replyText as text, startBridge } from '../mcp';

const here = dirname(fileURLToPath(import.meta.url));
const desktopDir = join(here, '..', '..', 'desktop');
// Electron is a dependency of desktop/, not of the web app.
const electronPath = createRequire(join(desktopDir, 'package.json'))('electron') as unknown as string;
const VERSION = (JSON.parse(readFileSync(join(desktopDir, 'package.json'), 'utf8')) as { version: string }).version;
let app: ElectronApplication;
let page: Page;
// Electron's stderr, renderer crashes and console errors, printed when a test fails
// so CI failures can be diagnosed from the log alone.
const log: string[] = [];

test.beforeAll(async () => {
  ensureFixtures();
  const mp4 = join(FIXTURES, 'talk.mp4');
  if (!existsSync(mp4))
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-i', join(FIXTURES, 'talk.webm'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', mp4]);
  app = await electron.launch({ executablePath: electronPath, args: [desktopDir, ...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])], env: { ...process.env, ELECTRON_ENABLE_LOGGING: '0' } });
  app.process().stderr?.on('data', (d) => log.push(String(d)));
  // Record external opens instead of launching the system browser: a real xdg-open
  // outlives the app, keeps its stdio open and stalls the test runner's shutdown.
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as unknown as { __opened: string[] }).__opened = opened;
    shell.openExternal = async (url: string) => {
      opened.push(url);
    };
  });
  page = await app.firstWindow();
  page.on('crash', () => log.push('[renderer crashed]\n'));
  page.on('console', (m) => {
    if (m.type() === 'error') log.push(`[console] ${m.text()}\n`);
  });
  page.on('pageerror', (e) => log.push(`[pageerror] ${e.message}\n`));
  // firstWindow() can resolve while the window is still on its initial blank page,
  // before the app URL commits; wait for the app itself, not just any load.
  await page.waitForURL('kaatchat://app/**', { waitUntil: 'domcontentloaded' });
});

// eslint-disable-next-line no-empty-pattern -- Playwright hooks need a fixtures object first.
test.afterEach(async ({}, info) => {
  if (info.status !== info.expectedStatus) console.log(`--- Electron log (${info.title}) ---\n${log.slice(-120).join('')}--- end ---`);
});

test.afterAll(async () => {
  if (!app) return;
  // Never let a wedged app hold the job for the whole hook timeout.
  const closed = await Promise.race([app.close().then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 15_000))]);
  if (!closed) app.process().kill('SIGKILL');
});

test('loads from the kaatchat:// origin with a sandboxed, isolated renderer', async () => {
  await expect(page).toHaveURL('kaatchat://app/index.html');
  await expect(page).toHaveTitle('Kaatchat');
  const probe = await page.evaluate(() => ({
    bridge: typeof window.kaatchat,
    desktop: window.kaatchat?.desktop,
    version: window.kaatchat?.version,
    require: typeof (window as unknown as { require?: unknown }).require,
    process: typeof (window as unknown as { process?: unknown }).process,
    keyGetter: 'get' in (window.kaatchat?.keys ?? {}),
  }));
  expect(probe).toEqual({ bridge: 'object', desktop: true, version: VERSION, require: 'undefined', process: 'undefined', keyGetter: false });
});

test('cannot read files outside dist/ or navigate away', async () => {
  const body = await page.evaluate(async () => (await fetch('kaatchat://app/..%2f..%2fpackage.json')).text());
  expect(body).toContain('<div id="root">'); // fell back to index.html
  await page.evaluate(() => (location.href = 'https://example.com/'));
  await page.waitForTimeout(500);
  expect(page.url()).toMatch(/^kaatchat:\/\/app\//);
  // …and the link went to the system browser instead.
  expect(await app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)).toContain('https://example.com/');
});

test('AI proxy refuses other hosts and never exposes keys', async () => {
  const err = await page.evaluate(() =>
    window.kaatchat!.aiFetch('t1', 'openai', { url: 'https://evil.example.com/steal', method: 'GET', headers: {} }).then(
      () => 'allowed',
      (e: Error) => e.message,
    ),
  );
  expect(err).toMatch(/only sends openai requests to api\.openai\.com/);
  const noKey = await page.evaluate(() => window.kaatchat!.aiFetch('t2', 'claude', { url: 'https://api.anthropic.com/v1/models', method: 'GET', headers: { 'x-api-key': 'page-supplied' } }));
  expect(noKey.status).toBe(401); // no stored key; the page-supplied header was stripped, nothing was sent
});

test('imports an H.264/AAC MP4 (proprietary codecs work in Electron)', async () => {
  await page.evaluate(() => (location.hash = '#/'));
  await page.locator('input[type=file]').first().setInputFiles(join(FIXTURES, 'talk.mp4'));
  await expect(page.locator('.asset').first().getByText('Loudness')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.asset').first().getByText('Framing')).toBeVisible({ timeout: 60_000 });
});

test('exports MP4 as H.264 + AAC with the real duration reported', async () => {
  await expect(page.locator('.asset').first().getByText('Framing')).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Export' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await dialog.getByRole('button', { name: /^Export \d/ }).click();
  const save = dialog.getByRole('link', { name: 'Save file' });
  await expect(save).toBeVisible({ timeout: 180_000 });
  const facts = dialog.locator('.export-facts');
  await expect(facts.locator('[data-fact="codecs"]')).toHaveText('H.264 + AAC');
  await expect(facts.locator('[data-fact="duration"]')).toHaveText(/^0:(09\.[5-9]|10\.[0-4])$/);

  // Read the exported file back out of the page and check it with ffmpeg.
  const href = (await save.getAttribute('href'))!;
  const b64 = await page.evaluate(async (u) => {
    const bytes = new Uint8Array(await (await fetch(u)).arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }, href);
  const out = test.info().outputPath('desktop.mp4');
  writeFileSync(out, Buffer.from(b64, 'base64'));
  const info = probe(out);
  expect(info.video).toMatch(/^h264/);
  expect(info.audio).toMatch(/^aac \(LC\)/);
  expect(info.duration).toBeGreaterThan(9.5);
  expect(info.duration).toBeLessThan(10.5);
});

test('local AI is found through the main process, with no CORS setup', async () => {
  // A stand-in for LM Studio's server: a real HTTP server on its default port, no CORS headers.
  const { createServer } = await import('node:http');
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/v1/models') res.end(JSON.stringify({ data: [{ id: 'qwen2.5-7b-instruct' }] }));
    else res.writeHead(404).end('{}');
  });
  await new Promise<void>((r) => server.listen(1234, '127.0.0.1', r));
  try {
    await page.evaluate(() => (location.hash = '#/settings'));
    const card = page.locator('.provider', { has: page.getByRole('heading', { name: /Local AI/ }) });
    await card.getByLabel('Enabled').check();
    await card.getByRole('button', { name: 'Find local AI' }).click();
    await expect(card.getByRole('list', { name: 'Local AI servers found' }).getByRole('button', { name: 'LM Studio' })).toBeVisible();
    await expect(card.getByLabel('Model')).toHaveValue('qwen2.5-7b-instruct');
    // The browser-only CORS advice is not shown on desktop.
    await expect(card.getByText(/Enable CORS/)).toHaveCount(0);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('updates: Settings shows the version, and the check reads the published release manifest', async () => {
  await page.evaluate(() => (location.hash = '#/settings'));
  const updates = page.getByRole('region', { name: 'Updates' });
  await expect(updates.getByText(`You have Kaatchat ${VERSION}.`)).toBeVisible();
  await expect(updates.getByRole('checkbox', { name: /Check for updates when Kaatchat starts/ })).toBeChecked();
  await updates.getByRole('button', { name: 'Check for updates' }).click();
  // Whatever main currently publishes, the answer is a clear state, never a hang or a crash.
  await expect(updates.getByText(/Kaatchat is up to date\.|is available|rate-limiting|answered|fetch failed/)).toBeVisible({ timeout: 30_000 });
  const r = await page.evaluate(() => window.kaatchat!.updates!.check().then((x) => x, (e: Error) => ({ error: e.message })));
  if ('status' in r) {
    expect(['current', 'available']).toContain(r.status);
    expect(r.current).toBe(VERSION);
    // Only a packaged Windows build installs by itself; elsewhere "install" opens the release page.
    if (r.status === 'available') expect(r.canInstall).toBe(false);
  }
});

test('HyperFrames and Motion workspaces work in the desktop app', async () => {
  await page.evaluate(() => (location.hash = '#/'));
  await page.getByRole('button', { name: 'New project' }).click();
  const workspace = (name: string) => page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name });
  await workspace('Motion').click();
  await expect(page).toHaveURL(/#\/p\/[A-Za-z0-9_-]+\/motion$/);
  await expect(page.locator('canvas').first()).toBeVisible();

  await workspace('HyperFrames').click();
  await page.getByLabel('Describe an animation').fill('"Launch Day" letter by letter in yellow on navy, 2 seconds');
  await page.getByRole('button', { name: 'Animate', exact: true }).click();
  await expect(page.getByTestId('hfw-time')).toContainText('/ 0:02.00');
  await page.getByRole('button', { name: 'Add to video' }).click();
  await expect(page.getByText('HyperFrames clip added to the timeline.')).toBeVisible({ timeout: 90_000 });
  await expect(page.locator('.asset')).toHaveCount(1);
});

// eslint-disable-next-line no-empty-pattern -- Playwright hooks need a fixtures object first.
test('review links from the desktop app open on the web, and the reply comes back by pasting', async ({}, info) => {
  await page.evaluate(() => (location.hash = '#/'));
  await page.locator('input[type=file]').first().setInputFiles(join(FIXTURES, 'talk.mp4'));
  await expect(page.locator('.asset').first().getByText('Loudness')).toBeVisible({ timeout: 60_000 });
  const projectId = /#\/p\/([A-Za-z0-9_-]+)/.exec(page.url())![1];
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Share for review' });
  await expect(dialog.getByLabel('Review link')).toHaveValue(/^https:\/\/kaatchat\.vercel\.app\/editor\/#\/review\/k1\./);
  await app.evaluate(({ clipboard }) => clipboard.writeText('old'));
  await dialog.getByRole('button', { name: 'Copy link' }).click();
  await expect(dialog.getByRole('button', { name: 'Copied' })).toBeVisible();
  const link = await app.evaluate(({ clipboard }) => clipboard.readText());
  expect(link).toBe(await dialog.getByLabel('Review link').inputValue());
  await page.screenshot({ path: info.outputPath('share.png') });

  // The reviewer's page, as the web editor would show it.
  await page.evaluate((h) => (location.hash = h), link.slice(link.indexOf('#')));
  await page.getByPlaceholder(/name/i).first().fill('Priya');
  await page.getByRole('textbox', { name: /comment/i }).first().fill('Shorter intro please');
  await page.getByRole('button', { name: /add comment|^comment|pin/i }).first().click();
  await page.getByRole('button', { name: /send|finish/i }).first().click();
  const reply = page.locator('textarea[readonly]').first();
  await expect(reply).toHaveValue(new RegExp(`^https://kaatchat\\.vercel\\.app/editor/#/p/${projectId}/feedback/`));
  const back = await reply.inputValue();

  await page.evaluate((id) => (location.hash = `#/p/${id}`), projectId);
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const paste = dialog.getByLabel(/Got comments back/);
  await paste.fill('https://example.com/#/settings');
  await dialog.getByRole('button', { name: 'Open comments' }).click();
  await expect(dialog.getByRole('alert')).toContainText('not a Kaatchat review link');
  await paste.fill(back);
  await dialog.getByRole('button', { name: 'Open comments' }).click();
  await expect(page.getByRole('dialog', { name: 'Feedback from Priya' })).toContainText('Shorter intro please');
});

test.describe('Claude connection', () => {
  let bridge: ReturnType<typeof startBridge>;
  const ask: typeof bridge.ask = (m, p) => bridge.ask(m, p);
  const tool: typeof bridge.tool = (n, a) => bridge.tool(n, a);
  const settings = () => page.getByRole('region', { name: 'Connect Claude' });
  const box = (name: string) => settings().getByRole('checkbox', { name });
  let dir: string;

  test.beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'kc-connect-'));
  });
  test.afterAll(async () => {
    bridge?.stop();
    // Leave this profile as it was found: off.
    await page.evaluate(() => window.kaatchat!.connect!.set(false, false));
    rmSync(dir, { recursive: true, force: true });
  });

  test('is off until turned on, and then needs no network port', async () => {
    await page.evaluate(() => (location.hash = '#/settings'));
    await expect(box('Let Claude connect')).not.toBeChecked();
    await expect(settings().getByText('claude mcp add')).toHaveCount(0);
    await box('Let Claude connect').check();
    await expect(settings().getByText(/claude mcp add/)).toBeVisible();
    const s = await page.evaluate(() => window.kaatchat!.connect!.status());
    expect(s).toMatchObject({ enabled: true, running: true, frames: false, error: '' });
    // Start the bridge exactly as the setup text for Claude's desktop app says.
    bridge = startBridge(s.setup.desktopJson);
    const token = (JSON.parse(readFileSync(bridge.args[1], 'utf8')) as { token: string }).token;
    expect(token).toHaveLength(64);
    expect(JSON.stringify(s)).not.toContain(token);
    expect((await ask('initialize', { protocolVersion: '2025-06-18' })).error).toBeUndefined();
    const names = (await ask('tools/list')).result!.tools!.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['get_project', 'edit', 'export_video']));
  });

  test('Claude creates a project, imports, edits, looks and exports, and the person sees it', async () => {
    const srt = join(dir, 'talk.srt');
    writeFileSync(srt, '1\n00:00:01,000 --> 00:00:03,000\nWelcome to the show.\n\n2\n00:00:04,000 --> 00:00:06,000\nLet us begin.\n');
    const made = await tool('create_project', { name: 'Made by Claude' });
    await expect(page.getByLabel('Project name')).toHaveValue('Made by Claude');

    const imported = await tool('import_media', { paths: [join(FIXTURES, 'talk.mp4'), join(FIXTURES, 'missing.mp4')] });
    expect(imported.imported).toHaveLength(1);
    expect(imported.problems.join()).toMatch(/no file at/);
    const { assetId } = imported.imported[0];
    expect((await tool('import_subtitles', { assetId, path: srt })).sentences).toBe(2);
    expect((await tool('get_transcript')).transcript).toEqual([[1, 3, 'Welcome to the show.'], [4, 6, 'Let us begin.']]);

    const edit = await tool('edit', { summary: 'Tighten and title', commands: [{ type: 'remove_ranges', ranges: [{ start: 6, end: 9 }] }, { type: 'add_text', text: 'Hello from Claude', start: 1, duration: 2 }] });
    expect(edit.changed).toBe(true);
    await expect(page.getByText('Claude: Tighten and title')).toBeVisible();
    const now = await tool('get_project');
    expect(now.projectId).toBe(made.projectId);
    expect(now.layers[0].text).toBe('Hello from Claude');
    expect(now.project.duration).toBeGreaterThan(6.5);
    expect(now.project.duration).toBeLessThan(7.5);

    // No picture until the person allows it.
    expect(text(await ask('tools/call', { name: 'view_frames', arguments: { times: [2] } }))).toMatch(/not allowed still frames/);
    await page.evaluate(() => window.kaatchat!.connect!.set(true, true));
    const seen = await ask('tools/call', { name: 'view_frames', arguments: { times: [2] } });
    const image = seen.result!.content!.find((c) => c.type === 'image')!;
    expect(image.mimeType).toBe('image/jpeg');
    const jpg = Buffer.from(image.data!, 'base64');
    expect([...jpg.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    writeFileSync(test.info().outputPath('claude-sees.jpg'), jpg);

    // Exports go to one folder, with no dialog. Point it at a temporary one for the test.
    await app.evaluate(({ app: a }, d) => a.setPath('videos', d), dir);
    const { jobId } = await tool('export_video', { size: 'project', format: 'mp4' });
    let job: { state: string; file?: string; error?: string } = { state: 'queued' };
    for (let i = 0; i < 8 && /queued|running/.test(job.state); i++) job = (await tool('check_job', { jobIds: [jobId], waitSeconds: 20 })).jobs[0];
    expect(job.error).toBeUndefined();
    expect(job.state).toBe('done');
    expect(dirname(job.file!)).toBe(join(dir, 'Kaatchat'));
    const info = probe(job.file!);
    expect(info.video).toMatch(/^h264/);
    expect(info.duration).toBeGreaterThan(6.5);
    expect(info.duration).toBeLessThan(7.5);

    expect((await tool('undo')).undid).toBe('Tighten and title');
  });

  test('cannot reach files outside its limits, and the page cannot open files by itself', async () => {
    const r = await ask('tools/call', { name: 'import_media', arguments: { paths: ['/etc/passwd', 'talk.mp4'] } });
    expect(r.result!.isError).toBe(true);
    expect(text(r)).toMatch(/not a video.*full path/s);
    const err = await page.evaluate((p) => window.kaatchat!.connect!.open('made-up', p).then(() => 'opened', (e: Error) => e.message), join(FIXTURES, 'talk.mp4'));
    expect(err).toMatch(/not part of the request/);
  });

  test('opening Kaatchat a second time does not cut Claude off', async () => {
    const socket = (JSON.parse(readFileSync(bridge.args[1], 'utf8')) as { address: string }).address;
    const before = process.platform === 'win32' ? 0 : statSync(socket).ino;
    for (let i = 0; i < 5; i++) {
      const second = spawn(electronPath, [desktopDir, ...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])], { stdio: 'ignore' });
      await new Promise((r) => second.on('exit', r));
      expect((await tool('list_projects')).projects.length).toBeGreaterThan(0);
    }
    if (process.platform !== 'win32') expect(statSync(socket).ino).toBe(before);
  });

  test('still answers after the page reloads', async () => {
    await page.reload();
    expect((await tool('list_projects')).projects.map((p: { name: string }) => p.name)).toContain('Made by Claude');
    // The project has to be read again before it is changed; this page has not read any.
    expect(text(await ask('tools/call', { name: 'edit', arguments: { summary: 'x', commands: [{ type: 'set_aspect', aspect: '1:1' }] } }))).toMatch(/No project is open|Read the project/);
  });

  test('turning it off ends it at once', async () => {
    await page.evaluate(() => (location.hash = '#/settings'));
    await box('Let Claude connect').uncheck();
    await expect(settings().getByText(/claude mcp add/)).toHaveCount(0);
    expect(text(await ask('tools/call', { name: 'get_project', arguments: {} }))).toMatch(/turned off in Kaatchat/);
  });
});
