import type { LocalNotebookEntry } from '../format/local';
import type { NotebookSummary } from '../types';

export interface SidebarProps {
  open: boolean;
  catalog: NotebookSummary[];
  catalogError: string | null;
  locals: LocalNotebookEntry[];
  activeSlug: string | null;
  activeLocalId: string | null;
  onClose: () => void;
  onNewBlank: () => void;
  onImport: (file: File) => void;
  onOpenCurated: (slug: string) => void;
  onOpenLocal: (id: string) => void;
  onRetryCatalog: () => void;
}

export function Sidebar({
  open,
  catalog,
  catalogError,
  locals,
  activeSlug,
  activeLocalId,
  onClose,
  onNewBlank,
  onImport,
  onOpenCurated,
  onOpenLocal,
  onRetryCatalog,
}: SidebarProps) {
  return (
    <>
      <div className="dn-drawer-scrim" data-open={open ? 'true' : 'false'} onClick={onClose} />
      <aside className="dn-sidebar" data-open={open ? 'true' : 'false'}>
        <div className="dn-drawer-head">
          <button type="button" className="dn-drawer-close" aria-label="close sidebar" onClick={onClose}>
            × close
          </button>
        </div>
        <div className="dn-add-row">
          <button type="button" className="dn-box-btn" onClick={onNewBlank}>
            New Blank
          </button>
          <label className="dn-box-btn">
            Import .dnb.json
            <input
              type="file"
              accept=".dnb.json,.dnb,.deathnote.json,application/json"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onImport(file);
                e.target.value = '';
              }}
            />
          </label>
        </div>

        <h2 className="dn-side-h">examples</h2>
        {catalogError && (
          <div className="dn-banner" data-tone="warn">
            {catalogError}{' '}
            <button type="button" className="dn-text-btn" onClick={onRetryCatalog}>
              retry
            </button>
          </div>
        )}
        {catalog.map((nb) => (
          <button
            key={nb.slug}
            type="button"
            className="dn-side-item"
            aria-current={activeSlug === nb.slug ? 'true' : 'false'}
            onClick={() => onOpenCurated(nb.slug)}
          >
            {nb.title}
            <span className="dn-side-desc">{nb.description}</span>
            {nb.tags?.length ? (
              <span className="dn-tags">
                {nb.tags.map((tag) => (
                  <span className="dn-tag" key={tag}>
                    {tag}
                  </span>
                ))}
              </span>
            ) : null}
          </button>
        ))}

        <h2 className="dn-side-h">local notebooks</h2>
        {locals.length === 0 && <p className="dn-side-desc">none yet</p>}
        {locals.map((nb) => (
          <button
            key={nb.id}
            type="button"
            className="dn-side-item"
            aria-current={activeLocalId === nb.id ? 'true' : 'false'}
            onClick={() => onOpenLocal(nb.id)}
          >
            {nb.title}
            <span className="dn-side-desc">{nb.kind}</span>
          </button>
        ))}

        <h2 className="dn-side-h">keyboard</h2>
        <dl className="dn-cheat">
          <dt>Shift+Enter</dt>
          <dd>run cell, advance</dd>
          <dt>Ctrl/Cmd+Enter</dt>
          <dd>run cell in place</dd>
          <dt>Alt+Enter</dt>
          <dd>run cell, insert below</dd>
          <dt>Ctrl/Cmd+K</dt>
          <dd>command palette</dd>
          <dt>Ctrl/Cmd+/</dt>
          <dd>toggle // comment</dd>
          <dt>Ctrl/Cmd+Shift+Enter</dt>
          <dd>run all</dd>
        </dl>

        <footer className="dn-foot">
          © 2026 death notes ·{' '}
          <a href="https://blood-lang.org" target="_blank" rel="noreferrer">
            blood-lang.org
          </a>
        </footer>
      </aside>
    </>
  );
}
