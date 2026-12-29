'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const c = require('../connect.cjs');

const win = process.platform === 'win32';
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kc-'));
const TOOLS = [{ name: 'echo', description: 'd', inputSchema: { type: 'object' } }];

/** A running "app" plus its config file. */
async function app(call, over = {}) {
  const dir = temp();
  const file = path.join(dir, 'connect.json');
  const config = { enabled: true, frames: false, token: c.newToken(), address: c.socketAddress(dir), version: '9.9.9', tools: TOOLS, ...over };
  c.writeConfig(file, config);
  const server = c.createServer({ token: config.token, call });
  await c.listen(server, config.address);
  return { dir, file, config, server };
}

/** The bridge as Claude runs it: a real process, JSON lines in and out. */
function bridge(file) {
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'connect-bridge.cjs'), file], { stdio: ['pipe', 'pipe', 'inherit'] });
  test.after(() => p.kill());
  p.stdout.setEncoding('utf8');
  const waiting = new Map();
  let buf = '';
  p.stdout.on('data', (d) => {
    buf += d;
    for (let nl; (nl = buf.indexOf('\n')) >= 0; buf = buf.slice(nl + 1)) {
      const m = JSON.parse(buf.slice(0, nl));
      waiting.get(m.id)?.(m);
    }
  });
  let n = 0;
  return {
    p,
    raw: (line) => p.stdin.write(line + '\n'),
    wait: (id) => new Promise((r) => waiting.set(id, r)),
    ask(method, params) {
      const id = ++n;
      const reply = this.wait(id);
      this.raw(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
      return reply;
    },
    async close() {
      const exit = new Promise((r) => p.on('exit', r));
      p.stdin.end();
      return exit;
    },
  };
}

const send = (address, data) =>
  new Promise((resolve) => {
    const s = net.connect(address, () => s.write(data));
    let out = '';
    s.on('data', (d) => (out += d));
    s.on('error', () => undefined);
    s.on('close', () => resolve(out));
  });

test('Claude can start, list tools and call one through the real bridge', async () => {
  const a = await app(async (name, args) => ({ content: [{ type: 'text', text: `${name}:${args.v}` }] }));
  const b = bridge(a.file);
  const init = await b.ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.version, '9.9.9');
  assert.match((await b.ask('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion, /^2025-11-25$/);
  b.raw(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
  assert.deepEqual((await b.ask('tools/list')).result.tools, TOOLS);
  const long = 'नमस्ते '.repeat(20_000);
  assert.ok((await b.ask('tools/call', { name: 'echo', arguments: { v: long } })).result.content[0].text === `echo:${long}`, 'long Hindi text arrives whole');
  assert.equal((await b.ask('tools/call', { name: 'rm' })).error.code, -32602);
  assert.equal((await b.ask('resources/list')).error.code, -32601);
  const bad = b.wait(null);
  b.raw('{nope');
  assert.equal((await bad).error.code, -32700);
  assert.equal(await b.close(), 0);
  await a.server.stop();
});

test('a call still running when input ends is answered before the bridge exits', async () => {
  const a = await app(() => new Promise((r) => setTimeout(() => r({ content: [{ type: 'text', text: 'late' }] }), 200)));
  const b = bridge(a.file);
  const reply = b.ask('tools/call', { name: 'echo', arguments: {} });
  const code = b.close();
  assert.equal((await reply).result.content[0].text, 'late');
  assert.equal(await code, 0);
  await a.server.stop();
});

test('says plainly when the app is closed, turned off, or quits mid-call', async () => {
  let started;
  const began = new Promise((r) => (started = r));
  const a = await app(() => new Promise(() => started()));
  const b = bridge(a.file);
  const hanging = b.ask('tools/call', { name: 'echo', arguments: {} });
  await began;
  await a.server.stop();
  assert.match((await hanging).result.content[0].text, /not certain whether this was done/);
  const closed = (await b.ask('tools/call', { name: 'echo', arguments: {} })).result;
  assert.equal(closed.isError, true);
  assert.match(closed.content[0].text, /Kaatchat is not open/);
  c.writeConfig(a.file, { ...a.config, enabled: false, token: '' });
  assert.match((await b.ask('tools/call', { name: 'echo', arguments: {} })).result.content[0].text, /turned off in Kaatchat/);
  await b.close();
});

test('refuses a wrong, missing or empty token, and never runs the call', async () => {
  let ran = 0;
  const a = await app(async () => (ran++, { content: [] }));
  for (const token of ['wrong', undefined, '', 0, null]) assert.deepEqual(JSON.parse(await send(a.config.address, JSON.stringify({ token, name: 'echo' }) + '\n')), { error: 'refused' });
  assert.equal(await send(a.config.address, 'GET / HTTP/1.1\r\nHost: x\r\n\r\n'), '');
  assert.equal(await send(a.config.address, 'x'.repeat(1024 * 1024 + 10)), '');
  assert.equal(ran, 0);
  assert.equal(c.sameToken('', ''), false);
  await a.server.stop();
});

test('a failing tool is an error Claude can read, and a leftover socket does not block a restart', async () => {
  const a = await app(async () => {
    throw new Error('no such clip');
  });
  const r = JSON.parse(await send(a.config.address, JSON.stringify({ token: a.config.token, name: 'echo' }) + '\n'));
  assert.deepEqual(r.result, { isError: true, content: [{ type: 'text', text: 'no such clip' }] });
  await a.server.stop();
  if (!win) fs.writeFileSync(a.config.address, 'left by a crash');
  const again = c.createServer({ token: 't', call: async () => ({ content: [] }) });
  await c.listen(again, a.config.address);
  await again.stop();
});

test('the config and socket belong to this user only', { skip: win }, async () => {
  const a = await app(async () => ({ content: [] }));
  assert.equal(fs.statSync(a.file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(a.config.address).mode & 0o777, 0o600);
  await a.server.stop();
});

test('socket addresses fit the platform limit', () => {
  const deep = path.join('/', 'x'.repeat(150));
  assert.ok(Buffer.byteLength(c.socketAddress(deep, 'darwin')) <= 100);
  assert.match(c.socketAddress('C:\\Users\\a', 'win32'), /^\\\\\.\\pipe\\kaatchat-[0-9a-f]{16}$/);
  assert.notEqual(c.socketAddress('C:\\Users\\a', 'win32'), c.socketAddress('C:\\Users\\b', 'win32'));
});

test('imports only existing media files, by full path', () => {
  const dir = temp();
  const clip = path.join(dir, 'My clip.MP4');
  fs.writeFileSync(clip, 'abc');
  fs.writeFileSync(path.join(dir, 'provider-keys.json'), 'k');
  fs.mkdirSync(path.join(dir, 'folder.mp4'));
  assert.deepEqual(c.checkImport(clip), { path: clip, name: 'My clip.MP4', size: 3 });
  assert.throws(() => c.checkImport(path.join(dir, 'provider-keys.json')), /not a video/);
  assert.throws(() => c.checkImport(path.join(dir, 'gone.mp4')), /no file/);
  assert.throws(() => c.checkImport(path.join(dir, 'folder.mp4')), /not a file/);
  assert.throws(() => c.checkImport('clip.mp4'), /full path/);
  assert.throws(() => c.checkImport(clip + '\0.mp4'), /not a file path/);
});

test('exports stay in their folder, keep a known type and never overwrite', () => {
  const dir = temp();
  assert.equal(c.exportPath(dir, 'Talk 1920x1080.mp4'), path.join(dir, 'Talk 1920x1080.mp4'));
  fs.writeFileSync(path.join(dir, 'Talk.mp4'), '');
  assert.equal(c.exportPath(dir, 'Talk.mp4'), path.join(dir, 'Talk (2).mp4'));
  for (const n of ['../../evil.mp4', '..\\..\\evil.mp4', '/etc/evil.mp4']) assert.equal(path.dirname(c.exportPath(dir, n)), dir, n);
  for (const n of ['run.exe', 'a.mp4.sh', '.mp4', 'noext']) assert.throws(() => c.exportPath(dir, n), /not a kind of file/, n);
});

test('setup text quotes paths and never contains the token', () => {
  const s = c.setupText({ exe: "/Applications/Asif's/Kaatchat", script: '/a b/connect-bridge.cjs', config: '/c/connect.json' }, 'darwin');
  assert.equal(s.claudeCode, `claude mcp add --env ELECTRON_RUN_AS_NODE=1 --scope user kaatchat -- '/Applications/Asif'\\''s/Kaatchat' '/a b/connect-bridge.cjs' '/c/connect.json'`);
  assert.deepEqual(JSON.parse(s.desktopJson).mcpServers.kaatchat.args, ['/a b/connect-bridge.cjs', '/c/connect.json']);
  assert.match(c.setupText({ exe: 'C:\\K\\K.exe', script: 's', config: 'c' }, 'win32').claudeCode, /-- "C:\\K\\K\.exe" "s" "c"$/);
});

test('every file the connection needs is packaged', () => {
  const { files } = require('../package.json').build;
  for (const f of ['connect.cjs', 'connect-bridge.cjs']) assert.ok(files.includes(f), f);
});
