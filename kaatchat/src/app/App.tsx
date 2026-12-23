import { lazy, Suspense, useEffect, useState } from 'react';
import { Home } from '../ui/Home';
import { Toasts, toast } from '../ui/bits';
import { checkForUpdates, updatesSupported } from './updates';
import { getPrefs } from './prefs';
import { useLang } from '../i18n';

const Editor = lazy(() => import('../ui/Editor').then((m) => ({ default: m.Editor })));
const Settings = lazy(() => import('../ui/Settings').then((m) => ({ default: m.Settings })));
const Privacy = lazy(() => import('../ui/Privacy').then((m) => ({ default: m.Privacy })));
const MotionLabV1 = lazy(() => import('../features/motionlab-v1/MotionLabV1'));
const ReviewPage = lazy(() => import('../features/motionlab-v1/review/ReviewPage'));
const EditReview = lazy(() => import('../ui/EditReview'));
const MotionWorkspace = lazy(() => import('../ui/MotionWorkspace'));
const HyperFramesWorkspace = lazy(() => import('../ui/HyperFramesWorkspace'));

type Route = { name: 'home' } | { name: 'editor'; id: string; feedback?: string } | { name: 'settings' } | { name: 'privacy' } | { name: 'motion'; id: string } | { name: 'hyperframes'; id: string } | { name: 'motionlab-v1'; feedback?: string } | { name: 'review'; code: string } | { name: 'edit-review'; code: string };

function parse(hash: string): Route {
  const h = hash.replace(/^#/, '');
  const m = /^\/p\/([A-Za-z0-9_-]{1,64})$/.exec(h);
  if (m) return { name: 'editor', id: m[1] };
  // The same project's Motion workspace (After Effects-style compositor).
  const mo = /^\/p\/([A-Za-z0-9_-]{1,64})\/motion$/.exec(h);
  if (mo) return { name: 'motion', id: mo[1] };
  // Text to animation (HyperFrames) for the same project.
  const hf = /^\/p\/([A-Za-z0-9_-]{1,64})\/hyperframes$/.exec(h);
  if (hf) return { name: 'hyperframes', id: hf[1] };
  // Video-editor review feedback: the reviewer's comments, back to the project.
  const ef = /^\/p\/([A-Za-z0-9_-]{1,64})\/feedback\/([A-Za-z0-9._%-]+)$/.exec(h);
  if (ef) return { name: 'editor', id: ef[1], feedback: ef[2] };
  if (h === '/settings') return { name: 'settings' };
  if (h === '/privacy') return { name: 'privacy' };
  // Older addresses of the motion tools now open the one Motion workspace.
  if (h === '/motionlab' || h === '/motionlab-v1' || h === '/studio') return { name: 'motionlab-v1' };
  // V1.5 review links carry their data in the hash (nothing is uploaded).
  const fb = /^\/studio\/feedback\/([A-Za-z0-9._%-]+)$/.exec(h);
  if (fb) return { name: 'motionlab-v1', feedback: fb[1] };
  const rv = /^\/review\/([A-Za-z0-9._%-]+)$/.exec(h);
  // "k1." codes are video-editor edits; the rest are MOTIONLAB Studio projects.
  if (rv) return rv[1].startsWith('k') ? { name: 'edit-review', code: rv[1] } : { name: 'review', code: rv[1] };
  return { name: 'home' };
}

export function App() {
  useLang();
  const [route, setRoute] = useState(() => parse(location.hash));
  useEffect(() => {
    const on = () => setRoute(parse(location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  // Desktop: one quiet look for a new version shortly after start. Nothing is
  // downloaded unless the person chooses to install it in Settings.
  useEffect(() => {
    if (!updatesSupported || !getPrefs().checkUpdates) return;
    const t = setTimeout(async () => {
      const r = await checkForUpdates();
      if (r?.status === 'available') toast(`Kaatchat ${r.version} is available.`, 'info', { label: 'Details', run: () => (location.hash = '#/settings') }, { sticky: true });
    }, 8000);
    return () => clearTimeout(t);
  }, []);
  return (
    <>
      <Suspense fallback={<div className="page" aria-busy="true" />}>
        {route.name === 'home' && <Home />}
        {route.name === 'editor' && <Editor key={route.id + (route.feedback ?? '')} projectId={route.id} feedback={route.feedback} />}
        {route.name === 'settings' && <Settings />}
        {route.name === 'privacy' && <Privacy />}
        {route.name === 'motion' && <MotionWorkspace key={route.id} projectId={route.id} />}
        {route.name === 'hyperframes' && <HyperFramesWorkspace key={route.id} projectId={route.id} />}
        {route.name === 'motionlab-v1' && <MotionLabV1 feedback={route.feedback} />}
        {route.name === 'review' && <ReviewPage key={route.code} code={route.code} />}
        {route.name === 'edit-review' && <EditReview key={route.code} code={route.code} />}
      </Suspense>
      <Toasts />
    </>
  );
}
