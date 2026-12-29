// The narrow bridge the Electron preload exposes. In a browser it is absent.

export interface DesktopHttpRequest {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
}

export interface DesktopHttpResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
}

export interface DesktopBridge {
  desktop: true;
  version: string;
  platform: string;
  openExternal(url: string): Promise<void>;
  keys: {
    /** True when the OS keychain (DPAPI/Keychain/libsecret) protects keys. */
    secure(): Promise<boolean>;
    has(provider: string): Promise<boolean>;
    set(provider: string, key: string): Promise<void>;
    clear(provider: string): Promise<void>;
  };
  /**
   * Performs an AI provider request from the main process. The main process
   * adds the stored key itself and only talks to that provider's own host,
   * so keys never enter this renderer.
   */
  aiFetch(requestId: string, provider: string, req: DesktopHttpRequest): Promise<DesktopHttpResponse>;
  aiCancel(requestId: string): Promise<void>;
  /** Absent in older desktop builds. */
  connect?: ConnectBridge;
  /** Present from 2.0.0-alpha.3; older desktop builds lack it. */
  updates?: {
    check(): Promise<UpdateCheck>;
    /** Downloads, verifies and runs the installer (Windows), or opens the release page. */
    install(): Promise<{ status: 'installing' | 'opened-page' }>;
    /** Download progress 0–1. Returns an unsubscribe function. */
    onProgress(cb: (p: number) => void): () => void;
  };
}

/** What an MCP tool call returns. */
export interface ToolResult {
  isError?: boolean;
  content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[];
}

export interface ConnectStatus {
  enabled: boolean;
  running: boolean;
  /** Claude may see still frames of the footage. */
  frames: boolean;
  error: string;
  /** When Claude last asked for something (0 = not since the app started). */
  lastCallAt: number;
  exportDir: string;
  setup: { claudeCode: string; desktopJson: string };
}

/** The Claude connection (desktop/connect.cjs). */
export interface ConnectBridge {
  status(): Promise<ConnectStatus>;
  set(enabled: boolean, frames: boolean): Promise<ConnectStatus>;
  copy(which: keyof ConnectStatus['setup']): Promise<void>;
  ready(tools: unknown[]): Promise<void>;
  onCall(cb: (call: { id: string; name: string; args: Record<string, unknown> }) => void): () => void;
  reply(id: string, result: ToolResult): Promise<void>;
  /** A one-time address for a file named in the call `id`. */
  open(id: string, path: string): Promise<{ url: string; name: string; size: number }>;
  /** Saves the next download of `url` in the export folder; resolves to its path. */
  save(url: string, name: string): Promise<string>;
}

export type UpdateCheck =
  | { status: 'current'; current: string }
  | { status: 'available'; current: string; version: string; page: string; notes: string; size: number | null; canInstall: boolean };

declare global {
  interface Window {
    kaatchat?: DesktopBridge;
  }
}

export const desktop: DesktopBridge | null =
  typeof window !== 'undefined' && window.kaatchat?.desktop ? window.kaatchat : null;

export const isDesktop = desktop !== null;
