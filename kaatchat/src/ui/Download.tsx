import { useEffect, useState } from 'react';
import { Icon, fmtBytes } from './bits';
import { isDesktop } from '../platform/desktop';

interface Release {
  version: string;
  windowsUrl: string | null;
  sha256: string | null;
  size: number | null;
  notes?: string;
  notesUrl?: string;
  macOSArm64Url?: string;
  macOSArm64Sha256?: string;
  macOSArm64Size?: number;
  macOSX64Url?: string;
  macOSX64Sha256?: string;
  macOSX64Size?: number;
}

const okUrl = (u: unknown): u is string => typeof u === 'string' && /^https:\/\//.test(u);
const okSha = (h: unknown): h is string => typeof h === 'string' && /^[a-f0-9]{64}$/i.test(h);
const isMac = () => typeof navigator !== 'undefined' && /Macintosh|Mac OS X/.test(navigator.userAgent);

/** macOS visitors get the Mac installers (both chips: the browser can't tell them apart reliably). */
function MacCard({ rel }: { rel: Release }) {
  const builds = [
    { label: 'Apple Silicon', url: rel.macOSArm64Url, sha: rel.macOSArm64Sha256, size: rel.macOSArm64Size },
    { label: 'Intel', url: rel.macOSX64Url, sha: rel.macOSX64Sha256, size: rel.macOSX64Size },
  ].filter((b) => okUrl(b.url) && okSha(b.sha));
  return (
    <section className="card" style={{ padding: 16, marginTop: 16 }} aria-labelledby="dl-h">
      <h2 id="dl-h">Kaatchat for Mac</h2>
      <span className="muted small">Version {rel.version} · macOS, Apple Silicon (M1 and later) or Intel</span>
      <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
        {builds.map((b, i) => (
          <a key={b.label} className={`btn ${i === 0 ? 'primary' : ''}`} href={b.url} rel="noreferrer">
            <Icon name="download" /> Download for Mac ({b.label}){b.size ? ` · ${fmtBytes(b.size)}` : ''}
          </a>
        ))}
      </div>
      {builds.map((b) => (
        <span key={b.label} className="faint tiny mono" style={{ display: 'block', wordBreak: 'break-all', marginTop: 6 }}>
          {b.label} SHA-256 {b.sha}
        </span>
      ))}
      <p className="faint tiny" style={{ marginTop: 8 }}>
        This build is not yet notarised by Apple. If macOS blocks it, open it with right-click → Open. Check the SHA-256 above
        against the one on the GitHub release first.
      </p>
    </section>
  );
}

/**
 * Windows download, shown on the web build only — and only when release.json
 * points at a real installer with a checksum. No placeholder buttons.
 */
export function DownloadCard() {
  const [rel, setRel] = useState<Release | null>(null);
  useEffect(() => {
    if (isDesktop) return;
    // A Windows installer is no use on a phone or tablet: don't offer it there.
    const nav = navigator as Navigator & { userAgentData?: { mobile?: boolean } };
    if (nav.userAgentData?.mobile || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)) return;
    fetch('./release.json', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: Release | null) => {
        if (j && typeof j.windowsUrl === 'string' && /^https:\/\//.test(j.windowsUrl) && typeof j.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(j.sha256)) setRel(j);
      })
      .catch(() => undefined);
  }, []);
  if (!rel) return null;
  if (isMac() && (okUrl(rel.macOSArm64Url) || okUrl(rel.macOSX64Url))) return <MacCard rel={rel} />;
  return (
    <section className="card" style={{ padding: 16, marginTop: 16 }} aria-labelledby="dl-h">
      <div className="row" style={{ flexWrap: 'wrap', gap: 12 }}>
        <div className="grow col" style={{ gap: 4 }}>
          <h2 id="dl-h">Kaatchat for Windows</h2>
          <span className="muted small">
            Version {rel.version}
            {rel.size ? ` · ${fmtBytes(rel.size)}` : ''} · Windows 10/11, 64-bit
          </span>
          <span className="faint tiny mono" style={{ wordBreak: 'break-all' }}>
            SHA-256 {rel.sha256}
          </span>
          {rel.notesUrl && (
            <a className="small" href={rel.notesUrl} target="_blank" rel="noreferrer">
              Release notes
            </a>
          )}
        </div>
        <a className="btn primary" href={rel.windowsUrl!} rel="noreferrer">
          <Icon name="download" /> Download for Windows
        </a>
      </div>
      <p className="faint tiny" style={{ marginTop: 8 }}>
        This build is not yet code-signed, so Windows SmartScreen may warn that the publisher is unknown. Check the SHA-256 above
        against the one on the GitHub release before running it.
      </p>
    </section>
  );
}
