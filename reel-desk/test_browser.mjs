// Real-browser check of the Reel Desk editor (Chromium via Playwright).
// Needs `playwright` resolvable and a Chromium that plays H.264 (Chrome/Edge, or Playwright's Chromium on Linux).
// Usage: node test_browser.mjs [screenshot-dir]
import assert from 'node:assert/strict';
import {spawn, execFileSync} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
const {chromium} = createRequire(import.meta.url)('playwright');

const shots = process.argv[2];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reeldesk-browser-'));
const py = process.platform === 'win32' ? 'python' : 'python3';
const VOICE = '0.5*(sin(2*PI*150*t)+0.5*sin(2*PI*300*t))*(0.55+0.45*sin(2*PI*3.1*t))*gt(sin(2*PI*1.7*t)\\,-0.6)';
const src = path.join(tmp, 'source.mp4');
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:d=8', '-f', 'lavfi', '-i', 'smptebars=size=1280x720:rate=30:d=8',
  '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=2', '-f', 'lavfi', '-i', `aevalsrc='${VOICE}':s=48000:d=5`, '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=1.2',
  '-f', 'lavfi', '-i', `aevalsrc='${VOICE}':s=48000:d=5.8`, '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=2',
  '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v];[2:a][3:a][4:a][5:a][6:a]concat=n=5:v=0:a=1[a]',
  '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src]);
const SRT = '1\n00:00:02,200 --> 00:00:04,500\nFirst sentence, café style.\n\n2\n00:00:04,600 --> 00:00:06,900\nSecond sentence ends here.\n\n' +
  '3\n00:00:08,300 --> 00:00:10,600\nThird one — 三番目.\n\n4\n00:00:10,700 --> 00:00:13,800\nFourth and final line.\n';
// Poll through page.evaluate (sent over DevTools, so the app's strict CSP stays on).
// Newer Playwright builds run waitForFunction predicates with eval, which that CSP forbids.
async function waitUntil(page, fn, arg = null, opts = {}) {
  const timeout = opts.timeout ?? 30000, until = Date.now() + timeout;
  for (;;) {
    if (await page.evaluate(fn, arg).catch(() => false)) return;
    if (Date.now() > until) throw new Error('timed out after ' + timeout + ' ms waiting for ' + fn);
    await new Promise(r => setTimeout(r, 100));
  }
}
const step = (s) => console.log('  ok  ' + s);

async function start(ws, env = {}) {
  const proc = spawn(py, ['app.py', '--no-browser', '--workspace', ws], {env: {...process.env, ...env}});
  const [chunk] = await once(proc.stdout, 'data');
  return {proc, url: chunk.toString().match(/http:\/\/\S+/)[0]};
}
const shot = (page, name) => shots && page.screenshot({path: path.join(shots, name)});

// A UTF-8 locale lets Chromium keep non-ASCII download names (under the POSIX locale it falls back to "download").
const browser = await chromium.launch({env: {...process.env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8'},
  ...(process.env.REEL_DESK_BROWSER_CHANNEL ? {channel: process.env.REEL_DESK_BROWSER_CHANNEL} : {})});
const procs = [];
try {
  // 1. Missing FFmpeg: the app explains what to install instead of failing later.
  {
    const s = await start(path.join(tmp, 'ws-missing'), {FFMPEG: 'reel-desk-no-such-ffmpeg', FFPROBE: 'reel-desk-no-such-ffprobe'});
    procs.push(s.proc);
    const page = await browser.newPage();
    await page.goto(s.url);
    await page.waitForSelector('#setup:not([hidden])');
    assert.match(await page.textContent('#setup'), /FFmpeg/);
    step('missing FFmpeg shows the setup banner');
    await page.close(); s.proc.kill();
  }

  const ws = path.join(tmp, 'ws main');
  const {proc, url} = await start(ws); procs.push(proc);
  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  page.on('dialog', d => d.accept());
  await page.goto(url);
  await page.waitForSelector('#welcome:not([hidden])');
  await shot(page, 'b0-welcome.png');

  // 2. Keyboard focus is visible.
  await page.keyboard.press('Tab');
  const outline = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle);
  assert.notEqual(outline, 'none'); step('keyboard focus is visible');

  // 3. A corrupt file shows a readable error and stays on the start screen.
  await page.setInputFiles('#file', {name: 'broken clip.mp4', mimeType: 'video/mp4', buffer: Buffer.from('not a video at all')});
  await page.waitForSelector('#toast:not([hidden])');
  assert.match(await page.textContent('#toast'), /could not be read|damaged|corrupt/i);
  assert.equal(await page.isVisible('#welcome'), true); step('corrupt import explained, no project opened');

  // 4. Import with a Unicode name; analysis completes in the background.
  await page.setInputFiles('#file', {name: 'Interview — résumé 東京.mp4', mimeType: 'video/mp4', buffer: fs.readFileSync(src)});
  await page.waitForSelector('#editor:not([hidden])');
  assert.equal(await page.inputValue('#pname'), 'Interview — résumé 東京');
  await waitUntil(page, () => /pauses/.test(document.getElementById('anaState').textContent), null, {timeout: 60000});
  step('import + background analysis');

  // 5. Browser seek and playback of the source.
  const seek = await page.evaluate(async () => {
    const v = document.getElementById('video');
    if (v.readyState < 1) await new Promise(r => v.addEventListener('loadedmetadata', r, {once: true}));
    v.currentTime = 9.5; await new Promise(r => v.addEventListener('seeked', r, {once: true}));
    await new Promise(r => setTimeout(r, 100));
    return {t: v.currentTime, d: v.duration, err: v.error && v.error.code};
  });
  assert.ok(Math.abs(seek.t - 9.5) < .1 && Math.abs(seek.d - 16) < .2 && !seek.err, JSON.stringify(seek));
  assert.match(await page.textContent('#tTime'), /0:09/);
  step('browser seek works and the transport follows');

  // 6. Signal suggestions.
  await page.fill('#sTarget', '4'); await page.fill('#sCount', '2'); await page.click('#sGo');
  await waitUntil(page, () => document.querySelectorAll('.clip').length === 2);
  assert.match(await page.textContent('.clip .reason'), /^Measured:/);
  step('signal suggestions with reasons');
  await shot(page, 'b1-suggest.png');

  // 7. Drag the selected clip's out-point on the timeline (Alt = no snapping).
  const before = await page.evaluate(() => S.clips.find(c => c.id === S.sel).end);
  const box = await page.locator('#tl').boundingBox();
  const gx = await page.evaluate(() => { const c = S.clips.find(c => c.id === S.sel); const W = document.getElementById('tl').getBoundingClientRect().width;
    return (c.end - S.view[0]) / (S.view[1] - S.view[0]) * W; });
  await page.mouse.move(box.x + gx, box.y + 92);
  await page.keyboard.down('Alt'); await page.mouse.down();
  await page.mouse.move(box.x + gx - 40, box.y + 92, {steps: 6}); await page.mouse.up(); await page.keyboard.up('Alt');
  const after = await page.evaluate(() => S.clips.find(c => c.id === S.sel).end);
  assert.ok(after < before - .2, `${before} -> ${after}`);
  assert.equal(await page.inputValue('.clip.sel input[aria-label="Out point"]'), await page.evaluate(() => fmt(S.clips.find(c => c.id === S.sel).end)));
  step('timeline handle drag trims the clip and updates the card');

  // 8. Framing overlay drag moves the crop for 9:16.
  const fx0 = await page.evaluate(() => S.clips.find(c => c.id === S.sel).focus_x);
  const ov = await page.locator('#overlay').boundingBox();
  await page.mouse.move(ov.x + ov.width / 2, ov.y + ov.height / 2); await page.mouse.down();
  await page.mouse.move(ov.x + ov.width / 2 + 160, ov.y + ov.height / 2, {steps: 5}); await page.mouse.up();
  const fx1 = await page.evaluate(() => S.clips.find(c => c.id === S.sel).focus_x);
  assert.ok(fx1 > fx0 + .1, `${fx0} -> ${fx1}`); step('framing drag moves the crop');

  // 9. Keyboard shortcuts.
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.evaluate(() => { document.getElementById('video').currentTime = 15; });
  const n0 = await page.locator('.clip').count();
  await page.keyboard.press('n'); await waitUntil(page, n => document.querySelectorAll('.clip').length === n + 1, n0);
  await page.keyboard.press('Delete'); await waitUntil(page, n => document.querySelectorAll('.clip').length === n, n0);
  await page.keyboard.press('Shift+?'); await page.waitForSelector('#dlgKeys[open]'); await page.keyboard.press('Escape');
  await page.waitForSelector('#dlgKeys', {state: 'hidden'});
  step('shortcuts: N adds, Delete removes, ? shows the list');

  // 10. Transcript: import, search, shift-select a passage into a clip.
  await page.click('#tab-transcript');
  await page.setInputFiles('#trFile', {name: 'talk.srt', mimeType: 'application/x-subrip', buffer: Buffer.from(SRT)});
  await waitUntil(page, () => document.querySelectorAll('.line').length === 4);
  await page.fill('#trSearch', 'café');
  await waitUntil(page, () => /1/.test(document.getElementById('trHits').textContent));
  await page.fill('#trSearch', '');
  await waitUntil(page, () => document.querySelectorAll('.line').length === 4);
  const lines = page.locator('.line');
  await lines.nth(2).click(); await lines.nth(3).click({modifiers: ['Shift']});
  await page.waitForSelector('#trPickBar:not([hidden])');
  const n1 = await page.evaluate(() => S.clips.length);
  await page.click('#trMake');
  await waitUntil(page, n => S.clips.length === n + 1, n1);
  const made = await page.evaluate(() => S.clips.find(c => c.id === S.sel));
  assert.ok(made.start <= 8.3 && made.end >= 13.8 && made.end - made.start < 6.5, JSON.stringify(made));
  step('transcript passage becomes a clip');
  await shot(page, 'b2-transcript.png');

  // 11. Output settings and render of the selected clip, two formats, burned captions.
  await page.click('#tab-output');
  await page.check('#oAspects input[value="1:1"]');
  await page.selectOption('#oCap', 'burn'); await page.selectOption('#oPreset', 'editorial');
  await page.click('#tab-clips');
  await page.fill('.clip.sel input[placeholder="Optional on-screen title"]', 'Ünïcode title — 東京');
  await page.click('#tab-exports');
  assert.match(await page.textContent('#rPlan'), /2 formats/);
  await page.click('#rSel');
  await waitUntil(page, () => document.querySelectorAll('.out video').length === 2, null, {timeout: 180000});
  const outs = await page.$$eval('.out video', vs => Promise.all(vs.map(v => v.readyState >= 1 ? v.duration :
    new Promise(r => { v.addEventListener('loadedmetadata', () => r(v.duration), {once: true}); v.load(); }))));
  assert.ok(outs.every(d => d > 4 && d < 6.5), JSON.stringify(outs));
  const names = await page.$$eval('.out .name', n => n.map(x => x.textContent));
  assert.ok(names.some(n => /9x16/.test(n)) && names.some(n => /1x1/.test(n)), names.join());
  step('render queue → 2 verified outputs that play in the browser');
  await page.check('#eSafe');
  await shot(page, 'b3-exports.png');

  // 12. Downloads: MP4 and ZIP.
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('.out a', {hasText: 'MP4'}).first().click()]);
  assert.match(dl.suggestedFilename(), /^Interview-résumé-東京-\d\d-(9x16|1x1)-\w{4}\.mp4$/);
  const [zip] = await Promise.all([page.waitForEvent('download'), page.click('#eZip')]);
  assert.match(zip.suggestedFilename(), /^Interview-résumé-東京-reels\.zip$/);
  assert.ok(fs.statSync(await zip.path()).size > 100000);
  step('MP4 and ZIP downloads');

  // 13. Brand kit dialog.
  await page.click('#btnBrand'); await page.waitForSelector('#dlgBrand[open]');
  await page.fill('#bName', 'Studio'); await page.fill('#bAccentHex', '#22aaee'); await page.click('#bSave');
  await page.waitForSelector('#dlgBrand', {state: 'hidden'});
  const state = await page.evaluate(() => fetch('/api/state').then(r => r.json()));
  assert.equal(state.brand.accent, '22aaee');
  step('brand kit saves');

  // 14. Autosave: reload restores the project from the Projects list.
  await waitUntil(page, () => /Saved/.test(document.getElementById('saveState').textContent));
  await page.reload();
  await page.waitForSelector('#welcome:not([hidden]), #editor:not([hidden])');
  if (await page.isVisible('#welcome')) {
    await page.click('#btnProjects'); await page.waitForSelector('#dlgProjects[open]');
    await page.locator('#pList button', {hasText: 'Open'}).first().click();
  }
  await page.waitForSelector('#editor:not([hidden])');
  await waitUntil(page, () => S.clips.some(c => c.title === 'Ünïcode title — 東京'));
  step('projects persist across reloads');

  // 15. Phone layout: no sideways scroll.
  await page.setViewportSize({width: 390, height: 844});
  await page.waitForTimeout(300);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  const wide = await page.evaluate(() => [...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > innerWidth + 1)
    .slice(0, 6).map(e => e.tagName + '#' + e.id + '.' + e.className + ' ' + Math.round(e.getBoundingClientRect().right)));
  await shot(page, 'b4-phone.png');
  assert.ok(overflow <= 1, `overflow ${overflow}px: ${wide.join(' | ')}`);
  step('phone layout fits');

  assert.deepEqual(errors, []); step('no page errors');

  // 16. Quit from the UI stops the service.
  await page.setViewportSize({width: 1440, height: 900});
  await page.click('#btnQuit');
  const [code] = proc.exitCode !== null ? [proc.exitCode] : await once(proc, 'exit');
  assert.equal(code, 0); step('Quit stops the app');
  console.log('\nBrowser checks passed.');
} finally {
  await browser.close();
  for (const p of procs) if (p.exitCode === null) p.kill();
}
