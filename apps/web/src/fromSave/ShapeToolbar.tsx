// Phase 2.2 Track 1a: the map's shape toolbar (top left). Idle it offers "Draw new factory" and,
// with a factory selected, "Draw shape" / "Edit shape" / "Clear shape" / "Pin to center". While
// drawing or editing it shows what to do, the live machine count, any problem with the outline,
// and Finish / Save / Cancel (the touch path: there is no Enter key on a phone).
import { useEffect, useState, type CSSProperties } from 'react';
import type { MembershipPreview } from '@satisfactories/snapshot-store';
import { MONO } from '../components/bits';

export type ShapeIntent = { kind: 'new' } | { kind: 'attach'; factoryId: string } | { kind: 'edit'; factoryId: string };

export type ShapeToolbarProps = {
  mode: 'idle' | 'draw' | 'edit';
  intent: ShapeIntent | null;
  /** The selected factory, if any. */
  selected: { id: string; name: string; color: string; hasShape: boolean } | null;
  /** The world has a linked save with a snapshot (live counts are possible). */
  hasSave: boolean;
  preview: (MembershipPreview & { ms?: number }) | null;
  /** Why the outline can't be saved, or null. */
  problem: string | null;
  canSave: boolean;
  onDrawNew: () => void;
  onDrawShape: () => void;
  onEditShape: () => void;
  onClearShape: () => void;
  onPinToCenter: () => void;
  onFinish: () => void;
  onSave: () => void;
  onCancel: () => void;
};

const bar: CSSProperties = {
  position: 'absolute',
  left: 14,
  top: 14,
  right: 64,
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 6,
  pointerEvents: 'none',
  zIndex: 38,
};
const panel: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  flexWrap: 'wrap',
  background: 'rgba(12,13,17,.88)',
  border: '1px solid #20242D',
  borderRadius: 9,
  padding: '5px 6px',
  backdropFilter: 'blur(6px)',
  pointerEvents: 'auto',
  maxWidth: '100%',
};
const btn = (kind: 'primary' | 'plain' | 'danger' = 'plain', disabled = false): CSSProperties => ({
  background: kind === 'primary' ? '#F5882E' : 'transparent',
  color: kind === 'primary' ? '#120A03' : kind === 'danger' ? '#E5604D' : '#C2C8D2',
  border: kind === 'primary' ? 'none' : `1px solid ${kind === 'danger' ? '#4A2522' : '#2A2F39'}`,
  borderRadius: 7,
  padding: '5px 10px',
  fontSize: 12,
  fontWeight: kind === 'primary' ? 600 : 500,
  cursor: disabled ? 'default' : 'pointer',
  opacity: disabled ? 0.45 : 1,
  whiteSpace: 'nowrap',
});

export function ShapeToolbar(p: ShapeToolbarProps) {
  const [confirmClear, setConfirmClear] = useState(false);
  useEffect(() => setConfirmClear(false), [p.selected?.id, p.mode]);

  if (p.mode === 'idle') {
    return (
      <div style={bar} data-testid="shape-toolbar" data-mode="idle">
        <div style={panel}>
          <button type="button" data-testid="draw-new-factory" style={btn('plain')} onClick={p.onDrawNew} title="Draw an outline on the map, then name the factory">
            ⬡ Draw new factory
          </button>
          {p.selected && (
            <>
              <span style={{ width: 1, height: 18, background: '#22262F' }} />
              <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#E7E9ED', maxWidth: 180 }}>
                <span style={{ width: 8, height: 8, borderRadius: 2, background: p.selected.color, flex: '0 0 auto' }} />
                <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.selected.name}</span>
              </span>
              {!p.selected.hasShape && (
                <button type="button" data-testid="draw-shape" style={btn('plain')} onClick={p.onDrawShape}>
                  Draw shape
                </button>
              )}
              {p.selected.hasShape && !confirmClear && (
                <>
                  <button type="button" data-testid="edit-shape" style={btn('plain')} onClick={p.onEditShape}>
                    Edit shape
                  </button>
                  <button type="button" data-testid="pin-to-center" style={btn('plain')} onClick={p.onPinToCenter} title="Move the pin to the middle of the shape">
                    Pin to center
                  </button>
                  <button type="button" data-testid="clear-shape" style={btn('danger')} onClick={() => setConfirmClear(true)}>
                    Clear shape
                  </button>
                </>
              )}
              {p.selected.hasShape && confirmClear && (
                <>
                  <span style={{ fontSize: 12, color: '#C2C8D2' }}>Remove this factory's shape? Its overrides stay.</span>
                  <button
                    type="button"
                    data-testid="clear-shape-confirm"
                    style={btn('danger')}
                    onClick={() => {
                      setConfirmClear(false);
                      p.onClearShape();
                    }}
                  >
                    Clear
                  </button>
                  <button type="button" style={btn('plain')} onClick={() => setConfirmClear(false)}>
                    Keep
                  </button>
                </>
              )}
            </>
          )}
        </div>
      </div>
    );
  }

  const target =
    p.intent?.kind === 'new' ? 'a new factory' : p.selected ? p.selected.name : 'the factory';
  const help =
    p.mode === 'draw'
      ? 'Click to add corners. Enter or double-click finishes, Esc cancels.'
      : 'Drag a corner to move it, drag a midpoint to add one, right-click a corner to delete it. Enter saves, Esc cancels.';
  return (
    <div style={bar} data-testid="shape-toolbar" data-mode={p.mode}>
      <div style={{ ...panel, flexDirection: 'column', alignItems: 'stretch', gap: 5, padding: '7px 9px', maxWidth: 520 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12, color: '#E7E9ED', fontWeight: 600 }}>
            {p.mode === 'draw' ? 'Drawing' : 'Editing'} the shape of {target}
          </span>
          {p.hasSave && (
            <span data-testid="shape-live-count" data-count={p.preview?.total ?? ''} data-ms={p.preview?.ms?.toFixed(1) ?? ''} style={{ fontFamily: MONO, fontSize: 11.5, color: '#F5A95B' }}>
              {p.preview ? `${p.preview.total.toLocaleString('en-US')} ${p.preview.total === 1 ? 'machine' : 'machines'} inside` : '…'}
            </span>
          )}
          <span style={{ flex: 1 }} />
          {p.mode === 'draw' ? (
            <button type="button" data-testid="shape-finish" style={btn('primary')} onClick={p.onFinish}>
              Finish
            </button>
          ) : (
            <button type="button" data-testid="shape-save" disabled={!p.canSave} style={btn('primary', !p.canSave)} onClick={p.onSave}>
              Save
            </button>
          )}
          <button type="button" data-testid="shape-cancel" style={btn('plain')} onClick={p.onCancel}>
            Cancel
          </button>
        </div>
        <div style={{ fontSize: 11, color: '#8A909A' }}>{help}</div>
        {p.problem && (
          <div data-testid="shape-problem" role="alert" style={{ fontSize: 11.5, color: '#E5604D' }}>
            {p.problem}
          </div>
        )}
      </div>
    </div>
  );
}
