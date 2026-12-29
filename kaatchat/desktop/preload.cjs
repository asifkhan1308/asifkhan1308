// Runs sandboxed. Exposes a narrow, typed bridge — no Node, no raw IPC.
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const version = ipcRenderer.sendSync('kaatchat:version');

contextBridge.exposeInMainWorld('kaatchat', {
  desktop: true,
  version,
  platform: process.platform,
  openExternal: (url) => ipcRenderer.invoke('kaatchat:open-external', String(url)),
  keys: {
    secure: () => ipcRenderer.invoke('kaatchat:keys-secure'),
    has: (p) => ipcRenderer.invoke('kaatchat:keys-has', String(p)),
    set: (p, key) => ipcRenderer.invoke('kaatchat:keys-set', String(p), String(key)),
    clear: (p) => ipcRenderer.invoke('kaatchat:keys-clear', String(p)),
  },
  aiFetch: (id, provider, req) =>
    ipcRenderer.invoke('kaatchat:ai-fetch', String(id), String(provider), {
      url: String(req.url),
      method: req.method === 'POST' ? 'POST' : 'GET',
      headers: Object.fromEntries(Object.entries(req.headers || {}).map(([k, v]) => [String(k), String(v)])),
      body: req.body == null ? undefined : String(req.body),
    }),
  aiCancel: (id) => ipcRenderer.invoke('kaatchat:ai-cancel', String(id)),
  connect: {
    status: () => ipcRenderer.invoke('kaatchat:connect-status'),
    set: (enabled, frames) => ipcRenderer.invoke('kaatchat:connect-set', enabled === true, frames === true),
    copy: (which) => ipcRenderer.invoke('kaatchat:connect-copy', String(which)),
    ready: (tools) => ipcRenderer.invoke('kaatchat:connect-ready', tools),
    onCall: (cb) => {
      const listener = (_e, call) => cb(call);
      ipcRenderer.on('kaatchat:connect-call', listener);
      return () => ipcRenderer.removeListener('kaatchat:connect-call', listener);
    },
    reply: (id, result) => ipcRenderer.invoke('kaatchat:connect-reply', String(id), result),
    open: (id, path) => ipcRenderer.invoke('kaatchat:connect-open', String(id), String(path)),
    save: (url, name) => ipcRenderer.invoke('kaatchat:connect-save', String(url), String(name)),
  },
  updates: {
    check: () => ipcRenderer.invoke('kaatchat:update-check'),
    install: () => ipcRenderer.invoke('kaatchat:update-install'),
    onProgress: (cb) => {
      const listener = (_e, p) => cb(typeof p === 'number' ? p : 0);
      ipcRenderer.on('kaatchat:update-progress', listener);
      return () => ipcRenderer.removeListener('kaatchat:update-progress', listener);
    },
  },
});
