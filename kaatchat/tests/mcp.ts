// The Claude connection as Claude uses it: starts the bridge from the setup the
// app shows for the Claude desktop app, and speaks MCP to it over stdio.

import { spawn } from 'node:child_process';

export type Reply = {
  result?: { isError?: boolean; tools?: { name: string }[]; content?: { type: string; text?: string; data?: string; mimeType?: string }[] };
  error?: { message: string };
};
export const replyText = (r: Reply) => r.result?.content?.[0]?.text ?? '';

export function startBridge(desktopJson: string) {
  const { command, args, env } = (JSON.parse(desktopJson) as { mcpServers: { kaatchat: { command: string; args: string[]; env: Record<string, string> } } }).mcpServers.kaatchat;
  const p = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
  p.stdout.setEncoding('utf8');
  const waiting = new Map<number, (r: Reply) => void>();
  let buf = '';
  p.stdout.on('data', (d: string) => {
    buf += d;
    for (let nl; (nl = buf.indexOf('\n')) >= 0; buf = buf.slice(nl + 1)) {
      const m = JSON.parse(buf.slice(0, nl)) as Reply & { id: number };
      waiting.get(m.id)?.(m);
    }
  });
  let n = 0;
  const ask = (method: string, params?: unknown) =>
    new Promise<Reply>((r) => {
      waiting.set(++n, r);
      p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
    });
  return {
    args,
    ask,
    /** Calls a tool that must succeed, and returns its JSON answer. */
    async tool(name: string, a: Record<string, unknown> = {}) {
      const r = await ask('tools/call', { name, arguments: a });
      if (r.error || r.result?.isError) throw new Error(`${name}: ${r.error?.message ?? replyText(r)}`);
      return JSON.parse(replyText(r));
    },
    stop: () => void p.kill(),
  };
}
