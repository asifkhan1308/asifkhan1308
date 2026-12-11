import { useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import V1TopBar from './components/TopBar';
import V1Toolbar from './components/Toolbar';
import V1Canvas from './components/Canvas';
import V1Inspector from './components/Inspector';
import V1Timeline from './components/Timeline';
import V1ExportDialog from './components/ExportDialog';
import AIBar from './components/AIBar';
import GenerateModal from './components/GenerateModal';
import ShareDialog from './components/ShareDialog';
import ShortcutsSheet from './components/ShortcutsSheet';
import CloudDialog from './components/CloudDialog';
import { useCloud } from './cloud/useCloud';
import { selectionOf, useV1 } from './store';
import { decodeFeedback } from './engine/share';
import './MotionLabV1.css';

/**
 * MOTIONLAB V1 — layer-based motion editor.
 * Canvas + Timeline + Inspector workspace, every property on every layer
 * can be keyframed via the generic AnimatedProperty system.
 */
export default function MotionLabV1({ feedback, videoProjectId }: { feedback?: string; videoProjectId?: string } = {}) {
  const [showExport, setShowExport] = useState(false);
  const [showGenerate, setShowGenerate] = useState(false);
  const [showShare, setShowShare] = useState(false);
  const [showKeys, setShowKeys] = useState(false);
  const [showCloud, setShowCloud] = useState(false);
  const cloud = useCloud(useShallow((s) => ({ remote: s.remote, conflict: s.conflict, notice: s.notice, error: s.error })));
  // V2: restore the cloud session (and finish a sign-in link / Google return).
  useEffect(() => {
    void useCloud.getState().init();
    if (/[?&]code=/.test(location.search)) setShowCloud(true);
  }, []);
  useEffect(() => {
    if (!cloud.notice) return;
    const t = setTimeout(() => useCloud.setState({ notice: null }), 4000);
    return () => clearTimeout(t);
  }, [cloud.notice]);
  const [banner, setBanner] = useState<{ text: string; err?: boolean } | null>(null);

  // V1.5: a reviewer's feedback link (#/studio/feedback/<code>) — open the
  // project it belongs to (if saved here) and pin the comments to it.
  useEffect(() => {
    if (!feedback) return;
    let live = true;
    (async () => {
      try {
        const f = await decodeFeedback(feedback);
        const st = useV1.getState();
        let note = '';
        if (st.project.id !== f.projectId) {
          try {
            await st.loadFromStorage(f.projectId);
          } catch {
            note = ` “${f.projectName || 'The reviewed project'}” isn’t saved on this device, so they were added to the open project.`;
          }
        }
        const added = useV1.getState().addComments(f.comments);
        const who = [...new Set(f.comments.map((c) => c.author))].join(', ');
        if (live) setBanner({ text: `${added} new comment${added === 1 ? '' : 's'} from ${who || 'a reviewer'} — shown as markers on the timeline.${note}` });
      } catch (e) {
        if (live) setBanner({ text: e instanceof Error ? e.message : String(e), err: true });
      } finally {
        // Don't re-import on reload; the comments are saved with the project now.
        history.replaceState(null, '', '#/studio');
      }
    })();
    return () => { live = false; };
  }, [feedback]);
  const setIsPlaying = useV1((s) => s.setIsPlaying);
  const isPlaying = useV1((s) => s.isPlaying);
  const removeLayer = useV1((s) => s.removeLayer);
  const duplicate = useV1((s) => s.duplicate);
  const selectedLayerId = useV1((s) => s.selectedLayerId);
  const setCurrentTime = useV1((s) => s.setCurrentTime);
  const duration = useV1((s) => s.project.composition.duration);
  const currentTime = useV1((s) => s.currentTime);
  const fps = useV1((s) => s.project.composition.fps);
  const undo = useV1((s) => s.undo);
  const redo = useV1((s) => s.redo);
  const saveToStorage = useV1((s) => s.saveToStorage);
  const newProject = useV1((s) => s.newProject);
  const splitLayerAt = useV1((s) => s.splitLayerAt);

  // Essential keyboard shortcuts.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const mod = e.metaKey || e.ctrlKey;
      // A focused <select> owns its keys too (arrows / Home / End change it).
      const inField = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      // Mod shortcuts always run (users expect Cmd+S/Z to work while typing).
      // Non-mod shortcuts (Space, Delete, arrows) stay out of text fields.
      if (inField && !mod) return;
      // A dialog owns the keyboard: Delete / Space / ⌘Z must not edit the
      // project hidden behind it.
      if (document.querySelector('.modal-overlay')) return;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        // Linked to the cloud (and allowed to save): ⌘S saves there too.
        const cl = useCloud.getState();
        if (cl.user && cl.link && cl.link.role !== 'viewer') void cl.save();
        else void saveToStorage();
        return;
      }
      // Copy/paste keyframes — only outside text fields so normal text
      // copy/paste keeps working while typing.
      // ⌘C copies the selected layer's keyframes at the playhead when it has
      // some (as before); otherwise it copies the selected layer(s).
      // ⌘V pastes whatever was copied last — layers paste even with nothing
      // selected (e.g. into another project).
      if (mod && !inField && e.key.toLowerCase() === 'c' && selectedLayerId) {
        e.preventDefault();
        const st = useV1.getState();
        if (!st.copyKeyframesAt(selectedLayerId, currentTime)) st.copyLayers(selectionOf(st));
        return;
      }
      if (mod && !inField && e.key.toLowerCase() === 'v') {
        const st = useV1.getState();
        if (st.lastCopied() === 'layers' && st.hasLayerClipboard()) { e.preventDefault(); st.pasteLayers(); return; }
        if (selectedLayerId) { e.preventDefault(); st.pasteKeyframesAt(selectedLayerId, currentTime); return; }
      }
      if (e.key === '?') {
        e.preventDefault();
        setShowKeys(true);
        return;
      }
      if (mod && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        newProject();
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        setIsPlaying(!isPlaying);
      } else if (!mod && (e.key.toLowerCase() === 'b' || e.key.toLowerCase() === 'n')) {
        // B / N: work area begins / ends at the playhead (After Effects keys).
        e.preventDefault();
        useV1.getState().setWorkArea(e.key.toLowerCase() === 'b' ? { start: currentTime } : { end: currentTime });
      } else if (!mod && e.key.toLowerCase() === 'm') {
        // M: drop a timeline marker at the playhead.
        e.preventDefault();
        useV1.getState().addMarker(currentTime);
      } else if (!mod && e.key.toLowerCase() === 'k') {
        // Avid/Premiere Pro convention: K splits at the playhead.
        if (selectedLayerId) {
          e.preventDefault();
          splitLayerAt(selectedLayerId, currentTime);
        }
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        // Whole selection (one undo step); single layers behave as before.
        if (selectedLayerId) {
          e.preventDefault();
          if (selectionOf(useV1.getState()).length > 1) useV1.getState().removeSelected();
          else removeLayer(selectedLayerId);
        }
      } else if (mod && e.key.toLowerCase() === 'd') {
        if (selectedLayerId) {
          e.preventDefault();
          if (selectionOf(useV1.getState()).length > 1) useV1.getState().duplicateSelected();
          else duplicate(selectedLayerId);
        }
      } else if (mod && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        useV1.getState().selectAll();
      } else if (e.key === 'Escape') {
        // An open right-click menu owns Escape (clearing the selection first
        // would re-render it and drop its own Escape listener mid-event).
        if (document.querySelector('.v1-context-menu')) return;
        useV1.getState().selectLayer(null);
      } else if (e.key === 'Home') {
        setCurrentTime(0);
      } else if (e.key === 'End') {
        setCurrentTime(duration);
      } else if (e.altKey && e.key.startsWith('Arrow')) {
        // Alt + arrows nudge the selection 1 px (Shift: 10 px).
        if (selectedLayerId) {
          e.preventDefault();
          const step = e.shiftKey ? 10 : 1;
          const d: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
          if (d[e.key]) useV1.getState().nudgeSelected(...d[e.key]);
        }
      } else if (e.key === 'ArrowLeft') {
        // Shift steps 10 frames.
        setCurrentTime(Math.max(0, currentTime - (e.shiftKey ? 10 : 1) / fps));
      } else if (e.key === 'ArrowRight') {
        setCurrentTime(Math.min(duration, currentTime + (e.shiftKey ? 10 : 1) / fps));
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [isPlaying, selectedLayerId, duration, currentTime, fps, setIsPlaying, removeLayer, duplicate, setCurrentTime, undo, redo, saveToStorage, newProject, splitLayerAt]);

  return (
    <div className="motionlab-v1">
      <V1TopBar videoProjectId={videoProjectId} onExport={() => setShowExport(true)} onShare={() => setShowShare(true)} onKeys={() => setShowKeys(true)} onCloud={() => setShowCloud(true)} />
      {cloud.remote && (
        <div className="v1-banner" role="status">
          <span>{cloud.remote.by} saved a newer version while you were editing.</span>
          <button className="btn-ghost" onClick={() => void useCloud.getState().loadRemote()}>Load theirs</button>
          <button className="btn-icon xs" onClick={() => useCloud.getState().dismiss()} title="Keep mine">×</button>
        </div>
      )}
      {cloud.conflict && (
        <div className="v1-banner err" role="alert">
          <span>Not saved: {cloud.conflict.by} saved this project after you opened it.</span>
          <button className="btn-ghost" onClick={() => void useCloud.getState().loadRemote()}>Load theirs</button>
          <button className="btn-ghost" onClick={() => void useCloud.getState().save(true)}>Overwrite with mine</button>
        </div>
      )}
      {cloud.notice && <div className="v1-banner" role="status"><span>{cloud.notice}</span></div>}
      {cloud.error && !showCloud && (
        <div className="v1-banner err" role="alert">
          <span>Cloud: {cloud.error}</span>
          <button className="btn-icon xs" onClick={() => useCloud.getState().dismiss()} title="Dismiss">×</button>
        </div>
      )}
      {banner && (
        <div className={`v1-banner${banner.err ? ' err' : ''}`} role="status">
          <span>{banner.text}</span>
          <button className="btn-icon xs" onClick={() => setBanner(null)} title="Dismiss">×</button>
        </div>
      )}
      <AIBar onOpenGenerate={() => setShowGenerate(true)} />
      <div className="v1-body">
        <V1Toolbar />
        <V1Canvas />
        <V1Inspector />
      </div>
      <V1Timeline />
      {showExport && <V1ExportDialog onClose={() => setShowExport(false)} />}
      {showGenerate && <GenerateModal onClose={() => setShowGenerate(false)} />}
      {showShare && <ShareDialog onClose={() => setShowShare(false)} />}
      {showCloud && <CloudDialog onClose={() => setShowCloud(false)} />}
      {showKeys && <ShortcutsSheet onClose={() => setShowKeys(false)} />}
    </div>
  );
}
