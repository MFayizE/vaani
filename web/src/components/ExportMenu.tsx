import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, Download } from 'lucide-react';
import { EXPORT_FORMATS, exportUrl } from '../api';

/** "Export" button with a list of download links (the server sends them as attachments). */
export function ExportMenu({ id, compact = false, lang }: { id: number; compact?: boolean; lang?: string }) {
  const [open, setOpen] = useState(false);
  // Opens toward the side with room: right-aligned by default, left-aligned near the left edge (phones).
  const [alignLeft, setAlignLeft] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        root.current?.querySelector<HTMLButtonElement>('button')?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="menu" ref={root}>
      <button
        type="button"
        className={compact ? 'icon-btn' : 'btn'}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={compact ? 'Export' : undefined}
        title={compact ? 'Export' : undefined}
        onClick={(e) => {
          setAlignLeft(e.currentTarget.getBoundingClientRect().right < 240);
          setOpen((v) => !v);
        }}
      >
        <Download size={16} strokeWidth={1.5} aria-hidden />
        {!compact && (
          <>
            Export
            <ChevronDown size={14} strokeWidth={1.5} aria-hidden />
          </>
        )}
      </button>
      {open && (
        <ul className={`menu-list${alignLeft ? ' is-left' : ''}`} id={menuId}>
          {EXPORT_FORMATS.map(({ format, label, ext }) => (
            <li key={format}>
              <a className="menu-item" href={exportUrl(id, format, lang)} download onClick={() => setOpen(false)}>
                <span>{label}</span>
                <span className="menu-hint">{ext}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
