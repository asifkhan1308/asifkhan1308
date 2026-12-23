import { t, useLang } from '../i18n';

/* One editor, three workspaces: Video (cuts, captions, sound), Motion (an
 * After Effects-style compositor) and HyperFrames (text to animation as
 * HTML, CSS and a GSAP timeline). The same switch sits in every top bar. */
export type WorkspaceId = 'video' | 'motion' | 'hyperframes';

export function workspaceHref(to: WorkspaceId, projectId?: string): string {
  if (to === 'video') return projectId ? `#/p/${projectId}` : '#/';
  if (to === 'hyperframes') return projectId ? `#/p/${projectId}/hyperframes` : '#/';
  return projectId ? `#/p/${projectId}/motion` : '#/studio';
}

export function WorkspaceSwitch({ current, projectId }: { current: WorkspaceId; projectId?: string }) {
  useLang();
  const item = (id: WorkspaceId, label: string) => (
    <a className="ws-tab" href={workspaceHref(id, projectId)} aria-current={current === id ? 'page' : undefined}>
      {label}
    </a>
  );
  const all: [WorkspaceId, string][] = [
    ['video', t('workspace.video')],
    ['motion', t('workspace.motion')],
    ...(projectId ? ([['hyperframes', 'HyperFrames']] as [WorkspaceId, string][]) : []),
  ];
  return (
    <>
      <nav className="ws-switch" aria-label={t('workspace.label')}>
        {all.map(([id, label]) => item(id, label))}
      </nav>
      {/* Narrow screens: the same switch as a compact menu. */}
      <select className="select ws-select" aria-label={t('workspace.label')} value={current} onChange={(e) => (location.hash = workspaceHref(e.target.value as WorkspaceId, projectId))}>
        {all.map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
    </>
  );
}
