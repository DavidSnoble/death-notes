import { useEffect, useRef, useState } from 'react';
import { Droplet, OutboundArrow } from './Droplet';

export type KernelUiStatus = 'idle' | 'running' | 'error';

export interface HeaderProps {
  gallery: boolean;
  title: string;
  editedLocally: boolean;
  kernelStatus: KernelUiStatus;
  bloodVersion: string;
  busy: boolean;
  canReset: boolean;
  onToggleSidebar: () => void;
  onGallery: () => void;
  onNotebook: () => void;
  onRunAll: () => void;
  onStop: () => void;
  onRestart: () => void;
  onExportDnb: () => void;
  onExportBlood: () => void;
  onShare: () => void;
  onFork: () => void;
  onReset: () => void;
}

export function Header({
  gallery,
  title,
  editedLocally,
  kernelStatus,
  bloodVersion,
  busy,
  canReset,
  onToggleSidebar,
  onGallery,
  onNotebook,
  onRunAll,
  onStop,
  onRestart,
  onExportDnb,
  onExportBlood,
  onShare,
  onFork,
  onReset,
}: HeaderProps) {
  const [exportOpen, setExportOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onDoc = (ev: MouseEvent) => {
      if (!menuRef.current?.contains(ev.target as Node)) setExportOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  return (
    <header className="dn-header">
      <button type="button" className="dn-text-btn dn-drawer-toggle" onClick={onToggleSidebar} aria-label="open sidebar">
        menu
      </button>
      <a className="dn-lockup" href="/" onClick={(e) => { e.preventDefault(); onGallery(); }}>
        <Droplet />
        <span className="dn-wordmark">DEATH NOTES</span>
      </a>
      <a className="dn-folio" href="https://blood-lang.org" target="_blank" rel="noreferrer">
        blood-lang.org
      </a>
      <div className="dn-header-title">
        {!gallery && <h1 className="dn-nb-title">{title}</h1>}
        {editedLocally && <span className="dn-chip">Edited locally</span>}
        <span className="dn-chip" data-dn="kernel-status" data-state={kernelStatus}>
          <span className="dn-chip-sq" />
          {kernelStatus}
        </span>
        <span className="dn-chip">blood {bloodVersion}</span>
      </div>
      <div className="dn-header-actions">
        <button
          type="button"
          className={`dn-text-btn${gallery ? '' : ' dn-hide-nb-sm'}`}
          aria-pressed={gallery}
          onClick={onGallery}
        >
          gallery
        </button>
        <button
          type="button"
          className={`dn-text-btn${gallery ? '' : ' dn-hide-nb-sm'}`}
          aria-pressed={!gallery}
          onClick={onNotebook}
        >
          notebook
        </button>
        {!gallery && (
          <>
            <button type="button" className="dn-stamp" data-dn="run-button" onClick={onRunAll} disabled={busy}>
              run all
            </button>
            <button type="button" className="dn-text-btn" onClick={onStop} disabled={!busy}>
              stop
            </button>
            <button type="button" className="dn-text-btn dn-hide-sm" onClick={onRestart}>
              restart
            </button>
            <div className="dn-menu" ref={menuRef}>
              <button type="button" className="dn-text-btn" onClick={() => setExportOpen((v) => !v)}>
                export
              </button>
              {exportOpen && (
                <div className="dn-menu-panel">
                  <button type="button" onClick={() => { setExportOpen(false); onExportDnb(); }}>.dnb.json</button>
                  <button type="button" onClick={() => { setExportOpen(false); onExportBlood(); }}>.blood</button>
                  <button type="button" onClick={() => { setExportOpen(false); onShare(); }}>share link</button>
                  <button type="button" onClick={() => { setExportOpen(false); onFork(); }}>fork</button>
                  {canReset && (
                    <button type="button" onClick={() => { setExportOpen(false); onReset(); }}>reset</button>
                  )}
                </div>
              )}
            </div>
          </>
        )}
        <a className="dn-box-btn dn-hide-sm" href="https://github.com/DavidSnoble/death-notes" target="_blank" rel="noreferrer">
          github
          <OutboundArrow />
        </a>
      </div>
    </header>
  );
}
