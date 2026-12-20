// Real-browser check (Chromium via Playwright). Optional: needs `playwright` resolvable and a
// Chromium that can play H.264 (Chrome/Edge or a proprietary-codec Chromium build).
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
const clip = path.join(tmp, 'wide-clip.mp4');
execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','testsrc2=size=640x360:rate=30','-f','lavfi','-i','sine=frequency=660:sample_rate=48000','-t','6','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',clip]);
const broken = path.join(tmp, 'broken.mp4'); fs.writeFileSync(broken, 'not a video');

async function start(env = {}) {
  const proc = spawn('python3', ['app.py', '--no-browser'], {env: {...process.env, ...env}});
  const [chunk] = await once(proc.stdout, 'data');
  return {proc, url: chunk.toString().match(/http:\/\/\S+/)[0]};
}

const browser = await chromium.launch(process.env.REEL_DESK_BROWSER_CHANNEL ? {channel: process.env.REEL_DESK_BROWSER_CHANNEL} : {});
const {proc, url} = await start();
try {
  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url);
  assert(await page.isHidden('#deps'), 'no setup banner when FFmpeg is present');

  // Invalid state: corrupt input is rejected with a readable message.
  await page.setInputFiles('#source', broken);
  await page.waitForSelector('#status.error');
  assert.match(await page.textContent('#info'), /Could not load/);
  assert.match(await page.textContent('#status'), /could not be read as video/);

  // Import, codec details, preview seek through byte ranges.
  // Pass a named buffer: headless file pickers mishandle non-ASCII paths, but the browser still sends this Unicode name.
  await page.setInputFiles('#source', {name: 'Wide clip é 日本.mp4', mimeType: 'video/mp4', buffer: fs.readFileSync(clip)});
  await page.waitForFunction(() => /Source ready/.test(document.getElementById('status').textContent)).catch(async () => { throw Error('Import did not finish: ' + await page.textContent('#status')) });
  assert.match(await page.textContent('#info'), /^Wide clip é 日本\.mp4 · .*H264 · AAC (mono|stereo)/);
  const seek = await page.evaluate(async () => {
    const v = document.getElementById('video');
    if (v.readyState < 1) await new Promise(r => v.addEventListener('loadedmetadata', r, {once: true}));
    v.currentTime = 4.25; await new Promise(r => v.addEventListener('seeked', r, {once: true}));
    return {t: v.currentTime, err: v.error && v.error.code};
  });
  assert.equal(seek.err, null); assert(Math.abs(seek.t - 4.25) < .05);

  // Manual range from the playhead.
  await page.fill('#target', '2');
  await page.click('#manual');
  await page.click('text=Out = playhead');
  await page.evaluate(() => { document.getElementById('video').currentTime = 2.5; });
  await page.waitForFunction(() => Math.abs(document.getElementById('video').currentTime - 2.5) < .05);
  await page.click('text=In = playhead');
  const ins = await page.$$eval('.clip input[type=number]', n => n.map(x => Number(x.value)));
  assert(Math.abs(ins[0] - 2.5) < .05 && Math.abs(ins[1] - 4.25) < .05, String(ins));

  // Keyboard: focus is visible on controls.
  await page.focus('#count'); await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'suggest');
  assert.notEqual(await page.$eval('#suggest', b => getComputedStyle(b).outlineStyle), 'none');

  await page.selectOption('#fit', 'blur'); await page.selectOption('#preset', 'editorial');
  await page.fill('#title', 'Browser QA — café');
  await page.click('#render');
  await page.waitForSelector('.out video', {timeout: 120000});
  const out = await page.evaluate(async () => {
    const v = document.querySelector('.out video');
    if (v.readyState < 1) await new Promise(r => { v.onloadedmetadata = r; v.onerror = r; });
    return {w: v.videoWidth, h: v.videoHeight, d: v.duration, err: v.error && v.error.code};
  });
  assert.deepEqual([out.w, out.h, out.err], [720, 1280, null]);
  assert(Math.abs(out.d - 1.75) < .15, 'output duration ' + out.d);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('.out a')]);
  assert.match(download.suggestedFilename(), /^reel-[0-9a-f]{8}\.mp4$/);
  if (shots) await page.screenshot({path: path.join(shots, 'desktop.png'), fullPage: true});

  // Narrow viewport: steps read 01 → 02 → 03 → 04 top to bottom.
  await page.setViewportSize({width: 390, height: 844});
  const order = await page.$$eval('.panel .tag', t => t.map(x => [x.textContent.slice(0, 2), x.getBoundingClientRect().top]).sort((a, b) => a[1] - b[1]).map(x => x[0]));
  assert.deepEqual(order, ['01', '02', '03', '04']);
  if (shots) await page.screenshot({path: path.join(shots, 'phone.png'), fullPage: true});
  assert.deepEqual(errors, []);
} finally { proc.kill(); }

// Missing dependency: the page explains what to fix before the user tries anything.
const missing = await start({FFMPEG: 'reel-desk-no-such-ffmpeg', FFPROBE: 'reel-desk-no-such-ffprobe'});
try {
  const page = await browser.newPage();
  await page.goto(missing.url);
  await page.waitForSelector('#deps:not([hidden])');
  assert.match(await page.textContent('#deps'), /ffmpeg was not found/);
} finally { missing.proc.kill(); await browser.close(); fs.rmSync(tmp, {recursive: true, force: true}); }
console.log('PASS: browser import (corrupt + valid), codec details, seek, playhead in/out, focus ring, render, playback, download, phone step order, missing-FFmpeg banner.');
