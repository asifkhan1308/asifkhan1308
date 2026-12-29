// "Connect Claude": lets an AI app on this computer (Claude Code, Claude
// Desktop, or any other MCP client) drive the open editor.
//
//   Claude ──stdio/MCP──▶ connect-bridge.cjs ──private socket + token──▶ this app ──▶ the editor page
//
//  * Off until the person turns it on in Settings.
//  * No network port: a Unix socket only this user can open, or a named pipe on
//    Windows, so web pages and other computers have nothing to reach.
//  * Every call carries a random token, kept in a file only this user can read.
//    Turning the connection off throws the token away.
//
// This file holds everything that does not need Electron, so it is unit-tested.

'use strict';

const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');

const MAX_REQUEST = 1024 * 1024;
const MEDIA_EXT = new Set(['mp4', 'mov', 'm4v', 'webm', 'mkv', 'mp3', 'm4a', 'aac', 'wav', 'ogg', 'opus', 'flac', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp', 'srt', 'vtt']);
const EXPORT_EXT = new Set(['mp4', 'mov', 'webm', 'gif', 'png', 'jpg', 'zip']);

const newToken = () => randomBytes(32).toString('hex');

/** Where the app listens. A Unix socket path has a hard length limit, so a long profile path falls back to the temp folder. */
function socketAddress(userData, platform = process.platform) {
  const id = createHash('sha256').update(userData).digest('hex').slice(0, 16);
  if (platform === 'win32') return `\\\\.\\pipe\\kaatchat-${id}`;
  const own = path.join(userData, 'connect.sock');
  return Buffer.byteLength(own) <= 100 ? own : path.join(os.tmpdir(), `kaatchat-${id}.sock`);
}

function sameToken(a, b) {
  const h = (v) => createHash('sha256').update(String(v)).digest();
  return typeof a === 'string' && typeof b === 'string' && b.length > 0 && timingSafeEqual(h(a), h(b));
}

/** Settings, token and tool list, shared with the bridge. Readable by this user only. */
function readConfig(file) {
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { enabled: c.enabled === true, frames: c.frames === true, token: typeof c.token === 'string' ? c.token : '', address: typeof c.address === 'string' ? c.address : '', version: String(c.version ?? ''), tools: Array.isArray(c.tools) ? c.tools : [] };
  } catch {
    return { enabled: false, frames: false, token: '', address: '', version: '', tools: [] };
  }
}
function writeConfig(file, config) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Written whole and then moved into place, so the bridge never reads half a file.
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(config), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * One request per connection: `{token, name, args}` in, one JSON result out.
 * `call(name, args)` resolves to an MCP tool result.
 */
function createServer({ token, call }) {
  const open = new Set();
  const server = net.createServer((socket) => {
    open.add(socket);
    socket.on('close', () => open.delete(socket));
    let buf = '';
    let taken = false;
    socket.setEncoding('utf8');
    socket.on('error', () => socket.destroy());
    const reply = (value) => {
      if (!socket.destroyed) socket.end(JSON.stringify(value) + '\n');
    };
    // Someone who connects and says nothing does not keep a slot.
    socket.setTimeout(10_000, () => !taken && socket.destroy());
    socket.on('data', (chunk) => {
      if (taken) return;
      buf += chunk;
      if (buf.length > MAX_REQUEST) return void socket.destroy();
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      taken = true;
      let msg;
      try {
        msg = JSON.parse(buf.slice(0, nl));
      } catch {
        return void socket.destroy();
      }
      if (!sameToken(msg?.token, token)) return reply({ error: 'refused' });
      if (typeof msg.name !== 'string') return reply({ error: 'bad request' });
      const args = msg.args && typeof msg.args === 'object' && !Array.isArray(msg.args) ? msg.args : {};
      Promise.resolve()
        .then(() => call(msg.name, args))
        .then(
          (result) => reply({ result }),
          (e) => reply({ result: { isError: true, content: [{ type: 'text', text: String(e?.message ?? e) }] } }),
        );
    });
  });
  /** Stops at once, dropping calls still waiting for an answer. */
  server.stop = () =>
    new Promise((resolve) => {
      server.close(() => resolve());
      for (const s of open) s.destroy();
    });
  return server;
}

/** Listens, replacing the socket file a crashed run left behind. */
async function listen(server, address, platform = process.platform) {
  // Only one Kaatchat runs at a time (single-instance lock), so a file here is a leftover.
  if (platform !== 'win32') fs.rmSync(address, { force: true });
  const mask = platform !== 'win32' ? process.umask(0o177) : null;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(address, () => {
        server.off('error', reject);
        resolve();
      });
    });
  } finally {
    if (mask !== null) process.umask(mask);
  }
  if (platform !== 'win32') fs.chmodSync(address, 0o600);
}

const extOf = (name) => path.extname(name).slice(1).toLowerCase();

/** A media or subtitle file Claude asked to import. Throws, in plain words, for anything else. */
function checkImport(p) {
  if (typeof p !== 'string' || !p || p.includes('\0')) throw new Error('That is not a file path.');
  const full = p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p;
  if (!path.isAbsolute(full)) throw new Error(`Give the full path of the file, not “${p}”.`);
  if (!MEDIA_EXT.has(extOf(full))) throw new Error(`“${path.basename(full)}” is not a video, sound, picture or subtitle file Kaatchat can read.`);
  let st;
  try {
    st = fs.statSync(full);
  } catch {
    throw new Error(`There is no file at ${full}.`);
  }
  if (!st.isFile()) throw new Error(`${full} is not a file.`);
  return { path: full, name: path.basename(full), size: st.size };
}

/** A new file in `dir` for an export: a plain name, a known type, and never over an existing file. */
function exportPath(dir, name) {
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is being removed
  const clean = path.basename(String(name).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')).trim().replace(/^\.+/, '');
  const ext = extOf(clean);
  if (!EXPORT_EXT.has(ext)) throw new Error('That is not a kind of file Kaatchat exports.');
  const stem = clean.slice(0, -(ext.length + 1)).trim().slice(0, 120) || 'kaatchat';
  for (let i = 1; ; i++) {
    const file = path.join(dir, `${stem}${i > 1 ? ` (${i})` : ''}.${ext}`);
    if (!fs.existsSync(file)) return file;
  }
}

const shellQuote = (s, platform) => (platform === 'win32' ? `"${s}"` : `'${s.replace(/'/g, `'\\''`)}'`);

/** What to paste where. The token is not in it: the bridge reads it from the config file. */
function setupText({ exe, script, config }, platform = process.platform) {
  const q = (s) => shellQuote(s, platform);
  return {
    claudeCode: `claude mcp add --env ELECTRON_RUN_AS_NODE=1 --scope user kaatchat -- ${q(exe)} ${q(script)} ${q(config)}`,
    desktopJson: JSON.stringify({ mcpServers: { kaatchat: { command: exe, args: [script, config], env: { ELECTRON_RUN_AS_NODE: '1' } } } }, null, 2),
  };
}

module.exports = { newToken, socketAddress, sameToken, readConfig, writeConfig, createServer, listen, checkImport, exportPath, setupText, extOf };
