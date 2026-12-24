// Records the product demo: a scripted walkthrough of the real app (Playwright screen recording), then an
// actual 9:16 reel it rendered. Developer tool, not part of the app. Needs playwright, ffmpeg, python.
// Usage: node tools/make_demo.mjs <output.mp4> [screenshot-dir]
import {spawn, execFileSync} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const {chromium} = createRequire(import.meta.url)('playwright');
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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.resolve(process.argv[2] || path.join(ROOT, 'Reel-Desk-Demo.mp4'));
const SHOTS = process.argv[3] ? path.resolve(process.argv[3]) : null;
if (SHOTS) fs.mkdirSync(SHOTS, {recursive: true});
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reeldesk-demo-'));
const py = process.platform === 'win32' ? 'python' : 'python3';
const W = 1440, H = 900;
const sample = path.join(tmp, 'Founder interview.mp4');
execFileSync(py, [path.join(ROOT, 'make_sample.py'), sample], {stdio: 'inherit'});

const proc = spawn(py, [path.join(ROOT, 'app.py'), '--no-browser', '--workspace', path.join(tmp, 'ws')]);
const [chunk] = await once(proc.stdout, 'data');
const url = chunk.toString().match(/http:\/\/\S+/)[0];
const browser = await chromium.launch({env: {...process.env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8'}});
const ctx = await browser.newContext({viewport: {width: W, height: H}, recordVideo: {dir: tmp, size: {width: W, height: H}}});
// A visible cursor and a caption strip, so the recording reads without narration.
await ctx.addInitScript(() => {
  addEventListener('DOMContentLoaded', () => {
    const dot = document.createElement('div');
    dot.id = 'demoDot';
    dot.style.cssText = 'position:fixed;z-index:99999;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;background:#fff;border:3px solid #ff7a3d;box-shadow:0 2px 8px #0008;pointer-events:none;left:-40px;top:-40px;transition:transform .12s';
    const cap = document.createElement('div');
    cap.id = 'demoCap';
    cap.style.cssText = 'position:fixed;z-index:99998;left:50%;bottom:26px;transform:translateX(-50%);background:#111c;color:#fff;font:600 22px system-ui;padding:12px 22px;border-radius:12px;border:1px solid #ff7a3d88;pointer-events:none;opacity:0;transition:opacity .3s;max-width:80vw;text-align:center';
    document.body.append(dot, cap);
    addEventListener('mousemove', e => { dot.style.left = e.clientX + 'px'; dot.style.top = e.clientY + 'px'; }, true);
    addEventListener('mousedown', () => { dot.style.transform = 'scale(.7)'; }, true);
    addEventListener('mouseup', () => { dot.style.transform = ''; }, true);
  });
});
const page = await ctx.newPage();
page.on('dialog', d => d.accept());
const wait = ms => page.waitForTimeout(ms);
const say = async (text, ms = 2200) => { await page.evaluate(t => { const c = document.getElementById('demoCap'); c.textContent = t; c.style.opacity = t ? 1 : 0; }, text); if (ms) await wait(ms); };
const overlays = v => page.evaluate(v => ['demoCap', 'demoDot', 'toast'].forEach(id => { const e = document.getElementById(id); if (e) e.style.visibility = v; }), v);
const snap = async name => { if (!SHOTS) return; await overlays('hidden');
  await page.screenshot({path: path.join(SHOTS, name), type: 'jpeg', quality: 86}); await overlays(''); };
const glide = async (sel, opts = {}) => { const b = await page.locator(sel).first().boundingBox(); await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, {steps: 18}); await wait(250); if (opts.click !== false) await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); };

try {
  await page.goto(url);
  await page.mouse.move(700, 300);
  await snap('welcome.jpg');
  await say('Reel Desk: turn one long video into short clips, on your own computer', 2600);
  await glide('#drop', {click: false});
  await say('Drop in a recording: podcast, interview, talk or stream', 1200);
  await page.setInputFiles('#file', sample);
  await page.waitForSelector('#editor:not([hidden])');
  await say('It measures speech, pauses, music and scene cuts, all locally', 0);
  await waitUntil(page, () => /pauses/.test(document.getElementById('anaState').textContent), null, {timeout: 60000});
  await wait(1800);
  await glide('#sTarget'); await page.keyboard.press('Control+A'); await page.keyboard.type('12', {delay: 90});
  await glide('#sCount'); await page.keyboard.press('Control+A'); await page.keyboard.type('3', {delay: 90});
  await glide('#sGo');
  await page.waitForSelector('.clip');
  await snap('editor.jpg');
  await say('Suggested ranges, each with the measured reason it was picked', 3200);

  // Trim the selected clip on the timeline.
  const box = await page.locator('#tl').boundingBox();
  const gx = await page.evaluate(() => { const c = S.clips.find(c => c.id === S.sel); const w = document.getElementById('tl').getBoundingClientRect().width; return (c.end - S.view[0]) / (S.view[1] - S.view[0]) * w; });
  await page.mouse.move(box.x + gx, box.y + 92, {steps: 20}); await wait(300);
  await say('Trim on the timeline; edges snap to pauses and cuts', 0);
  await page.mouse.down(); await page.mouse.move(box.x + gx - 60, box.y + 92, {steps: 25}); await wait(200);
  await page.mouse.move(box.x + gx - 18, box.y + 92, {steps: 15}); await page.mouse.up();
  await wait(1600);

  // Frame the vertical shot.
  const ov = await page.locator('#overlay').boundingBox();
  await page.mouse.move(ov.x + ov.width / 2, ov.y + ov.height / 2, {steps: 20});
  await say('Drag the frame to choose what stays in the vertical shot', 0);
  await page.mouse.down(); await page.mouse.move(ov.x + ov.width / 2 - 170, ov.y + ov.height / 2, {steps: 30}); await page.mouse.up();
  await wait(1400);
  await glide('.clip.sel input[placeholder="Optional on-screen title"]');
  await page.keyboard.type('Start on a clean sentence', {delay: 55});
  await wait(900);

  // Captions.
  await glide('#tab-transcript');
  await page.setInputFiles('#trFile', sample.replace(/\.mp4$/, '.srt'));
  await page.waitForSelector('.line');
  await snap('transcript.jpg');
  await say('Import captions or transcribe offline, then fix any line in place', 3000);

  // Output.
  await glide('#tab-output');
  await say('Pick formats, look, loudness, captions and your brand', 0);
  await glide('#oAspects input[value="1:1"]'); await wait(400);
  await glide('#oQuality'); await page.selectOption('#oQuality', '720'); await wait(300);
  await glide('#oPreset'); await page.selectOption('#oPreset', 'editorial'); await wait(300);
  await glide('#oAudio'); await page.selectOption('#oAudio', 'normalize'); await wait(300);
  await glide('#oCap'); await page.selectOption('#oCap', 'both'); await wait(1200);
  await snap('output.jpg');

  // Render.
  await glide('#tab-exports');
  await glide('#rSel');
  await say('Renders queue in the background, so you can keep editing', 0);
  await waitUntil(page, () => document.querySelectorAll('.out video').length >= 2, null, {timeout: 240000});
  await say('Every file is checked (size, codec, duration, audio, full decode) before it is listed', 0);
  await page.check('#eSafe');
  await page.evaluate(() => { const v = document.querySelector('.out video'); v.muted = true; v.play(); });
  await wait(3500);
  await snap('exports.jpg');
  await glide('#eZip', {click: false});
  await say('Download single files, everything as a ZIP, or a CSV report', 2600);
  await say('No account. No upload. No subscription.', 2600);
  await say('', 300);
} finally {
  await page.close();
  await ctx.close();
}
// Keep the reel that was just rendered for the outro.
const outputs = fs.readdirSync(path.join(tmp, 'ws', 'outputs')).filter(f => f.endsWith('.mp4')).map(f => path.join(tmp, 'ws', 'outputs', f));
const reel = outputs.find(f => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', f])).streams[0].height > 1000);
await browser.close();
proc.kill();

const recording = fs.readdirSync(tmp).filter(f => f.endsWith('.webm')).map(f => path.join(tmp, f))[0];
const ff = (...a) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...a], {stdio: 'inherit'});
// Outro: the rendered 9:16 reel, with sound, centred on a dark background.
ff('-i', reel, '-f', 'lavfi', '-i', `color=c=0x0d0d10:s=${W}x${H}:r=30`, '-filter_complex',
  `[0:v]scale=-2:${H - 60},setsar=1[r];[1:v][r]overlay=(W-w)/2:30:shortest=1,format=yuv420p[v];[0:a]aresample=48000[a]`,
  '-map', '[v]', '-map', '[a]', '-t', '8', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-c:a', 'aac', '-b:a', '160k', path.join(tmp, 'outro.mp4'));
ff('-i', recording, '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-vf', 'fps=30,format=yuv420p', '-map', '0:v', '-map', '1:a', '-shortest',
  '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-c:a', 'aac', '-b:a', '160k', path.join(tmp, 'walk.mp4'));
fs.writeFileSync(path.join(tmp, 'list.txt'), "file 'walk.mp4'\nfile 'outro.mp4'\n");
ff('-f', 'concat', '-safe', '0', '-i', path.join(tmp, 'list.txt'), '-c', 'copy', '-movflags', '+faststart', OUT);
console.log(OUT);
