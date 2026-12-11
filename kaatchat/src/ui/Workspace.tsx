import { t, useLang } from '../i18n';

/* One editor, two workspaces: Video (cuts, captions, sound) and Motion (an
 * After Effects-style compositor: layers, keyframes, easing, parenting,
 * mattes, blend modes). The same switch sits in both top bars. */
export type WorkspaceId = 'video' | 'motion';

export function workspaceHref(to: WorkspaceId, projectId?: string): string {
  if (to === 'video') return projectId ? `#/p/${projectId}` : '#/';
  return projectId ? `#/p/${projectId}/motion` : '#/studio';
}

export function WorkspaceSwitch({ current, projectId }: { current: WorkspaceId; projectId?: string }) {
  useLang();
  const item = (id: WorkspaceId, label: string) => (
    <a className="ws-tab" href={workspaceHref(id, projectId)} aria-current={current === id ? 'page' : undefined}>
      {label}
    </a>
  );
  return (
    <nav className="ws-switch" aria-label={t('workspace.label')}>
      {item('video', t('workspace.video'))}
      {item('motion', t('workspace.motion'))}
    </nav>
  );
}
