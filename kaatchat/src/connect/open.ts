// What the editor has open, for the Claude connection.

import type { EditorSession } from '../app/session';

export type OpenEditor =
  | { projectId: string; session: EditorSession; time(): number; waiting?: undefined }
  /** On screen but not usable yet; `waiting` says why. */
  | { projectId: string; waiting: string; session?: undefined };

let current: OpenEditor | null = null;
const listeners = new Set<() => void>();

export function setOpenEditor(e: OpenEditor | null) {
  current = e;
  for (const l of listeners) l();
}
export const openEditor = () => current;

/** Resolves once this project is on screen (ready or waiting on the person), or with null after `ms`. */
export function whenOpen(projectId: string, ms = 20_000): Promise<OpenEditor | null> {
  return new Promise((resolve) => {
    const finish = (e: OpenEditor | null) => {
      clearTimeout(timer);
      listeners.delete(check);
      resolve(e);
    };
    const check = () => {
      if (current?.projectId === projectId) finish(current);
    };
    const timer = setTimeout(() => finish(null), ms);
    listeners.add(check);
    check();
  });
}
