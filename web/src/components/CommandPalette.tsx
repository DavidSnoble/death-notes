import { useEffect, useMemo, useState } from 'react';

export interface PaletteAction {
  id: string;
  label: string;
  hint?: string;
  run: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  actions: PaletteAction[];
  onClose: () => void;
}

export function CommandPalette({ open, actions, onClose }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter((a) => a.label.toLowerCase().includes(q) || a.id.includes(q));
  }, [actions, query]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActive(0);
    }
  }, [open]);

  if (!open) return null;

  return (
    <div className="dn-palette-scrim" onMouseDown={onClose}>
      <div
        className="dn-palette"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="command palette"
      >
        <input
          autoFocus
          value={query}
          placeholder="command"
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose();
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((i) => Math.min(i + 1, Math.max(filtered.length - 1, 0)));
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((i) => Math.max(i - 1, 0));
            }
            if (e.key === 'Enter') {
              e.preventDefault();
              const item = filtered[active];
              if (item) {
                item.run();
                onClose();
              }
            }
          }}
        />
        <div className="dn-palette-list">
          {filtered.map((item, i) => (
            <button
              key={item.id}
              type="button"
              aria-selected={i === active}
              onMouseEnter={() => setActive(i)}
              onClick={() => {
                item.run();
                onClose();
              }}
            >
              <span>{item.label}</span>
              {item.hint ? <span className="dn-timing">{item.hint}</span> : null}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
