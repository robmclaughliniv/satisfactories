import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * A compact filter button that opens a panel of options under it. Used by the map's filter bar.
 *
 * The panel is portalled to <body> with fixed positioning, so the bar's horizontal scroll (on
 * phones) can't clip it. It stays mounted while closed (just hidden), so the options' state can
 * still be read (`aria-pressed`) and tests don't depend on the panel being open.
 *
 * Closes on a press outside the button and panel, on Escape (before the map hears it, so Escape
 * doesn't also drop the selected factory), on resize, and when the bar scrolls.
 */
export function FilterDropdown({
  id,
  label,
  value,
  active,
  icon,
  title,
  children,
  width = 230,
}: {
  /** Used for the test ids: `filter-${id}` (button) and `filter-${id}-panel`. */
  id: string;
  label: string;
  /** Short summary after the label, e.g. "All" or "4 of 7". */
  value: string;
  /** Narrowed from the default: the button shows a highlighted border. */
  active?: boolean;
  icon?: ReactNode;
  title?: string;
  children: ReactNode;
  width?: number;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const place = useCallback(() => {
    const b = btnRef.current?.getBoundingClientRect();
    if (!b) return;
    const left = Math.max(8, Math.min(b.left, window.innerWidth - width - 8));
    setPos({ left, top: b.bottom + 6 });
  }, [width]);

  useLayoutEffect(() => {
    if (open) place();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (t && (btnRef.current?.contains(t) || panelRef.current?.contains(t))) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
      btnRef.current?.focus();
    };
    const close = () => setOpen(false);
    const onScroll = (e: Event) => {
      // Scrolling inside the panel itself is fine; anything else moves the button away.
      if (panelRef.current && e.target instanceof Node && panelRef.current.contains(e.target)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);

  const btnStyle: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 7,
    padding: '5px 10px',
    borderRadius: 7,
    fontSize: 12,
    cursor: 'pointer',
    border: `1px solid ${active ? '#F5882E66' : '#2A2F39'}`,
    background: open ? '#1D2128' : '#14171C',
    color: '#E7E9ED',
    whiteSpace: 'nowrap',
    flexShrink: 0,
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        data-testid={`filter-${id}`}
        aria-haspopup="true"
        aria-expanded={open}
        title={title}
        onClick={() => setOpen((v) => !v)}
        style={btnStyle}
      >
        {icon}
        <span style={{ color: '#8A909A' }}>{label}</span>
        <span>{value}</span>
        <span aria-hidden style={{ fontSize: 9, color: '#6B7280', transform: open ? 'rotate(180deg)' : undefined }}>
          ▼
        </span>
      </button>
      {createPortal(
        <div
          ref={panelRef}
          data-testid={`filter-${id}-panel`}
          hidden={!open}
          role="dialog"
          aria-label={label}
          style={{
            position: 'fixed',
            left: pos?.left ?? 0,
            top: pos?.top ?? 0,
            width,
            maxHeight: 'min(70vh, 440px)',
            overflowY: 'auto',
            zIndex: 1000,
            background: '#111419',
            border: '1px solid #262B34',
            borderRadius: 10,
            boxShadow: '0 12px 32px rgba(0,0,0,.45)',
            padding: 6,
            display: open ? 'flex' : 'none',
            flexDirection: 'column',
            gap: 2,
            fontSize: 12,
            // Portalled outside the app root, so it doesn't inherit the app's font.
            fontFamily: "'IBM Plex Sans',system-ui,sans-serif",
            color: '#E7E9ED',
          }}
        >
          {children}
        </div>,
        document.body,
      )}
    </>
  );
}

/** A small heading inside a dropdown panel. */
export function FilterHeading({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '6px 8px 4px',
        fontSize: 10,
        letterSpacing: '.08em',
        textTransform: 'uppercase',
        color: '#6B7280',
      }}
    >
      <span>{children}</span>
      {action}
    </div>
  );
}

/**
 * One option row in a dropdown panel: a radio (one of a set) or a checkbox (any of a set), with a
 * coloured dot and a count on the right.
 */
export function FilterOption({
  kind,
  checked,
  onSelect,
  label,
  color,
  hollow,
  count,
  title,
  testId,
  countProps,
  disabled,
}: {
  kind: 'radio' | 'check';
  checked: boolean;
  onSelect: () => void;
  label: ReactNode;
  color?: string;
  /** Draw the dot as a ring (the unassigned-machines style). */
  hollow?: boolean;
  count?: number;
  title?: string;
  testId?: string;
  /** Extra attributes for the count (tests read `data-count`). */
  countProps?: Record<string, string | number>;
  /** Greyed out and not clickable (e.g. a network the save doesn't have). */
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-pressed={checked}
      data-testid={testId}
      title={title}
      onClick={onSelect}
      disabled={disabled}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 9,
        width: '100%',
        padding: '6px 8px',
        borderRadius: 6,
        border: 'none',
        background: checked ? '#1A1E25' : 'transparent',
        color: checked ? '#E7E9ED' : '#9AA1AC',
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.4 : 1,
        textAlign: 'left',
        fontSize: 12,
      }}
    >
      <span
        aria-hidden
        style={{
          width: 13,
          height: 13,
          flex: '0 0 13px',
          borderRadius: kind === 'radio' ? '50%' : 3,
          border: `1.5px solid ${checked ? '#F5882E' : '#3A404B'}`,
          background: checked && kind === 'check' ? '#F5882E' : 'transparent',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: '#120A03',
          fontSize: 9,
          fontWeight: 700,
        }}
      >
        {checked && kind === 'check' ? '✓' : null}
        {checked && kind === 'radio' ? <span style={{ width: 5, height: 5, borderRadius: '50%', background: '#F5882E' }} /> : null}
      </span>
      {color && (
        <span
          aria-hidden
          style={{
            width: 7,
            height: 7,
            flex: '0 0 7px',
            borderRadius: '50%',
            background: hollow ? 'transparent' : color,
            border: hollow ? `1.5px solid ${color}` : undefined,
          }}
        />
      )}
      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
      {count !== undefined && (
        <span {...countProps} style={{ opacity: 0.55, fontSize: 10 }}>
          {count.toLocaleString('en-US')}
        </span>
      )}
    </button>
  );
}

/** A show/hide switch that sits in the bar itself (one press, no dropdown). */
export function LayerToggle({
  on,
  onToggle,
  label,
  title,
  testId,
  icon,
}: {
  on: boolean;
  onToggle: () => void;
  label: string;
  title: string;
  testId: string;
  icon: ReactNode;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-pressed={on}
      data-testid={testId}
      title={title}
      onClick={onToggle}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 7,
        padding: '5px 10px',
        borderRadius: 7,
        fontSize: 12,
        cursor: 'pointer',
        border: `1px solid ${on ? '#33373F' : '#22262F'}`,
        background: on ? '#181B21' : 'transparent',
        color: on ? '#E7E9ED' : '#6B7280',
        whiteSpace: 'nowrap',
        flexShrink: 0,
      }}
    >
      <span aria-hidden style={{ display: 'flex', opacity: on ? 1 : 0.5 }}>
        {icon}
      </span>
      {label}
    </button>
  );
}
