import { lazy, Suspense, useEffect, useState } from 'react';
import { loadProject } from '../engine/persist';
import { useV1 } from '../features/motionlab-v1/store';
import { defaultProject } from '../features/motionlab-v1/engine/defaults';
import { Brand } from './bits';
import { ASPECTS } from '../engine/types';

const MotionLabV1 = lazy(() => import('../features/motionlab-v1/MotionLabV1'));

/** The motion composition that belongs to a video project (kept on this device). */
export const motionIdFor = (videoProjectId: string) => `${videoProjectId}-motion`;

/**
 * The Motion workspace of a video project (#/p/<id>/motion): the project's
 * own motion composition, opened in the same editor as its video.
 */
export default function MotionWorkspace({ projectId }: { projectId: string }) {
  const [state, setState] = useState<'loading' | 'ready' | { error: string }>('loading');

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const { saved, autosave } = await loadProject(projectId);
        const doc = (autosave && (!saved || autosave.savedAt > saved.savedAt) ? autosave : saved)?.doc;
        if (!doc) throw new Error('This project does not exist in this browser.');
        const id = motionIdFor(projectId);
        const st = useV1.getState();
        if (st.project.id !== id) {
          try {
            await st.loadFromStorage(id);
          } catch {
            // First visit: a fresh composition sized like the video's frame.
            const p = defaultProject();
            const seq = doc.sequences.find((q) => q.id === doc.activeSequenceId) ?? doc.sequences[0];
            const a = ASPECTS[seq?.aspect ?? '16:9'];
            st.replaceProject({ ...p, id, name: `${doc.name} · motion`, composition: { ...p.composition, width: a.width, height: a.height } });
            await useV1.getState().saveToStorage().catch(() => undefined);
          }
        }
        if (live) setState('ready');
      } catch (e) {
        if (live) setState({ error: e instanceof Error ? e.message : String(e) });
      }
    })();
    return () => {
      live = false;
    };
  }, [projectId]);

  if (state === 'loading') return <div className="page" aria-busy="true" />;
  if (typeof state === 'object')
    return (
      <div className="page">
        <div className="page-inner col">
          <Brand />
          <p className="note err">{state.error}</p>
          <a className="btn" href="#/">
            Back to projects
          </a>
        </div>
      </div>
    );
  return (
    <Suspense fallback={<div className="page" aria-busy="true" />}>
      <MotionLabV1 videoProjectId={projectId} />
    </Suspense>
  );
}
