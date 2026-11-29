import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  BASE_MAP_IMAGE,
  DEFAULT_FLIP_Y,
  WIKI_WORLD_BOUNDS,
  parseCalibration,
  worldToImage,
  type Calibration,
  type ControlPoint,
  type ImagePoint,
  type WorldPoint,
} from '@satisfactories/geo';
import type { SnapshotRow, WorldInfo } from '@satisfactories/snapshot-store';
import { getSnapshotStore, publishStatus } from '../../../snapshot/store';
import {
  MAP_IMAGE_URL,
  OBJECT_KINDS,
  boundsCalibration,
  calibrationFileName,
  calibrationJson,
  fitView,
  imageToScreen,
  loadObjects,
  loadSession,
  onImage,
  outsideShare,
  pickNearest,
  saveSession,
  screenToImage,
  solve,
  hasReadableName,
  worldLabel,
  zoomAt,
  type CalObject,
  type ObjectKind,
  type View,
} from './model';

// Hidden calibration tool (`?debug=calibration`, Phase 2.1 Track 1a). Full screen, not in the nav.
// Click a spot on the image, then the snapshot object that really sits there; three or more
// pairs fit the world → image affine. "Export calibration JSON" produces the committed file.

type Mode = 'idle' | 'image' | 'world';
type Loaded =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'ready'; snapshot: SnapshotRow | null; objects: CalObject[]; loadMs: number }
  | { state: 'error'; message: string };

const PICK_RADIUS = 10;
const BASE_MAP_IMAGE_SIZE = { imageWidth: BASE_MAP_IMAGE.width, imageHeight: BASE_MAP_IMAGE.height };
const KIND_COLOR = Object.fromEntries(OBJECT_KINDS.map((k) => [k.kind, k.color])) as Record<ObjectKind, string>;

const fmt = (v: number, dp = 0) => v.toLocaleString('en-US', { maximumFractionDigits: dp, minimumFractionDigits: dp });
const residualColor = (r: number) => (r < 2 ? '#7CFF6B' : r < 6 ? '#F5C542' : '#FF5A5A');

export default function CalibrationDebugPanel() {
  const store = getSnapshotStore();
  const session = useMemo(loadSession, []);

  const [open, setOpen] = useState(true);
  const [worlds, setWorlds] = useState<WorldInfo[]>([]);
  // Session name of each world's current snapshot, for the dropdown (the save identifier is an opaque id).
  const [worldNames, setWorldNames] = useState<Record<string, string>>({});
  const [world, setWorld] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Loaded>({ state: 'idle' });
  const [visible, setVisible] = useState<Set<ObjectKind>>(() => new Set(OBJECT_KINDS.filter((k) => k.on).map((k) => k.kind)));
  const [flipY, setFlipY] = useState(session?.flipY ?? DEFAULT_FLIP_Y);
  const [points, setPoints] = useState<ControlPoint[]>(session?.points ?? []);
  const [mode, setMode] = useState<Mode>('idle');
  const [pendingImage, setPendingImage] = useState<ImagePoint | null>(null);
  const [preview, setPreview] = useState<'fitted' | 'default'>('fitted');
  const [hover, setHover] = useState<CalObject | null>(null);
  const [search, setSearch] = useState('');
  const [manual, setManual] = useState({ x: '', y: '', label: '' });
  const [importText, setImportText] = useState('');
  const [message, setMessage] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [imgSize, setImgSize] = useState<{ w: number; h: number } | null>(null);

  const base = useMemo(() => boundsCalibration(flipY), [flipY]);
  const solved = useMemo(() => solve(points, base), [points, base]);
  const active: Calibration = solved.state === 'fitted' && preview === 'fitted' ? solved.calibration : base;
  const objects = loaded.state === 'ready' ? loaded.objects : [];

  useEffect(() => saveSession({ points, flipY }), [points, flipY]);

  // ---- snapshot -------------------------------------------------------------------------------
  const loadWorld = useCallback(
    async (id: string) => {
      setLoaded({ state: 'loading' });
      try {
        const t0 = performance.now();
        await store.open(id);
        const snapshot = await store.getCurrentSnapshot();
        const objs = snapshot ? await loadObjects(store, snapshot.id) : [];
        setLoaded({ state: 'ready', snapshot, objects: objs, loadMs: performance.now() - t0 });
      } catch (err) {
        const e = err as Error;
        setLoaded({ state: 'error', message: e?.name === 'SnapshotLockedError' ? 'Another tab holds the snapshot store. Close it and reload.' : `${e?.name}: ${e?.message}` });
      } finally {
        store.status().then(publishStatus, () => undefined);
      }
    },
    [store],
  );

  useEffect(() => {
    let alive = true;
    store
      .listWorlds()
      .then(async (ws) => {
        if (!alive) return;
        // Read each world's session name before loading one, so the opens don't interleave.
        const names: Record<string, string> = {};
        for (const w of ws) {
          // Opening a Step 4 single-file world deletes it, so only read names of current-layout worlds.
          if (!hasReadableName(w.path)) continue;
          try {
            await store.open(w.saveIdentifier);
            const name = (await store.getCurrentSnapshot())?.session_name;
            if (name) names[w.saveIdentifier] = name;
          } catch {
            // Locked or unreadable: the dropdown falls back to the id, and loadWorld reports the error.
          }
        }
        if (!alive) return;
        setWorldNames(names);
        setWorlds(ws);
        const first = ws.find((w) => !w.saveIdentifier.startsWith('debug-')) ?? ws[0];
        if (first) {
          setWorld(first.saveIdentifier);
          void loadWorld(first.saveIdentifier);
        } else {
          setLoaded({ state: 'ready', snapshot: null, objects: [], loadMs: 0 });
        }
      })
      .catch((err: Error) => alive && setLoaded({ state: 'error', message: `${err?.name}: ${err?.message}` }));
    return () => {
      alive = false;
    };
  }, [store, loadWorld]);

  // ---- image + canvas -------------------------------------------------------------------------
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<View | null>(null);
  const minScale = size.w && size.h ? fitView(size.w, size.h, BASE_MAP_IMAGE.width, BASE_MAP_IMAGE.height).s * 0.5 : 0.01;

  useEffect(() => {
    const img = new Image();
    img.onload = () => {
      imgRef.current = img;
      setImgSize({ w: img.naturalWidth, h: img.naturalHeight });
    };
    img.onerror = () => setMessage({ tone: 'err', text: `Could not load ${MAP_IMAGE_URL}` });
    img.src = MAP_IMAGE_URL;
  }, []);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect;
      setSize({ w: Math.floor(width), h: Math.floor(height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [open]);

  useEffect(() => {
    if (!view && size.w > 0) setView(fitView(size.w, size.h, BASE_MAP_IMAGE.width, BASE_MAP_IMAGE.height));
  }, [size, view]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !view) return;
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== size.w * dpr || c.height !== size.h * dpr) {
      c.width = size.w * dpr;
      c.height = size.h * dpr;
    }
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const raf = requestAnimationFrame(() =>
      draw(ctx, dpr, size, view, imgRef.current, active, objects, visible, points, pendingImage, hover),
    );
    return () => cancelAnimationFrame(raf);
  }, [size, view, imgSize, active, objects, visible, points, pendingImage, hover]);

  // Wheel zoom needs a non-passive listener to stop the page scrolling.
  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = c.getBoundingClientRect();
      setView((v) => (v ? zoomAt(v, e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015), minScale) : v));
    };
    c.addEventListener('wheel', onWheel, { passive: false });
    return () => c.removeEventListener('wheel', onWheel);
  }, [minScale, open]);

  const drag = useRef<{ x: number; y: number; tx: number; ty: number; moved: boolean } | null>(null);

  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const commitPoint = useCallback(
    (worldPt: WorldPoint, label: string) => {
      if (!pendingImage) return;
      setPoints((ps) => [...ps, { world: worldPt, image: pendingImage, label: label.trim() || `point ${ps.length + 1}` }]);
      setPendingImage(null);
      setMode('idle');
      setSearch('');
      setMessage({ tone: 'ok', text: `Added ${label || 'point'}.` });
    },
    [pendingImage],
  );

  const onClick = (x: number, y: number) => {
    if (!view) return;
    if (mode === 'image') {
      const p = screenToImage(view, x, y);
      if (!onImage(BASE_MAP_IMAGE_SIZE, p)) {
        setMessage({ tone: 'err', text: 'That click is off the map image. Click on the image itself.' });
        return;
      }
      setMessage(null);
      setPendingImage({ px: p.px, py: p.py });
      setMode('world');
      return;
    }
    if (mode === 'world') {
      const o = pickNearest(view, active, objects, visible, x, y, PICK_RADIUS);
      if (o) commitPoint(o.world, o.name);
    }
  };

  // Esc cancels a half-made point.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMode('idle');
        setPendingImage(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ---- export / import ------------------------------------------------------------------------
  const exportCal = solved.state === 'fitted' ? solved.calibration : null;
  const json = exportCal ? calibrationJson(exportCal) : null;

  const download = () => {
    if (!exportCal || !json) return;
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = calibrationFileName(exportCal);
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  };

  const copy = async () => {
    if (!json) return;
    try {
      await navigator.clipboard.writeText(json);
      setMessage({ tone: 'ok', text: 'Calibration JSON copied.' });
    } catch {
      setMessage({ tone: 'err', text: 'Clipboard blocked: use Download instead.' });
    }
  };

  const importCal = (text: string) => {
    try {
      const cal = parseCalibration(JSON.parse(text));
      if (cal.imageId !== BASE_MAP_IMAGE.imageId) throw new Error(`imageId is ${cal.imageId}, this tool calibrates ${BASE_MAP_IMAGE.imageId}`);
      if (cal.controlPoints.length < 3) throw new Error('it has fewer than 3 control points, so there is nothing to refit');
      setPoints(cal.controlPoints);
      setImportText('');
      setMessage({ tone: 'ok', text: `Loaded ${cal.controlPoints.length} control points.` });
    } catch (err) {
      setMessage({ tone: 'err', text: `Can't load that: ${(err as Error).message}` });
    }
  };

  // ---- derived numbers ------------------------------------------------------------------------
  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];
    return objects.filter((o) => (o.kind === 'marker' || o.kind === 'node') && o.name.toLowerCase().includes(q)).slice(0, 40);
  }, [objects, search]);

  const counts = useMemo(() => {
    const c: Partial<Record<ObjectKind, number>> = {};
    for (const o of objects) c[o.kind] = (c[o.kind] ?? 0) + 1;
    return c;
  }, [objects]);

  const outside = useMemo(() => outsideShare(active, objects.filter((o) => visible.has(o.kind))), [active, objects, visible]);
  const fitInfo = solved.state === 'fitted' ? describeFit(solved.calibration, base) : null;

  if (!open) {
    return (
      <button type="button" style={{ ...btn, position: 'fixed', right: 16, bottom: 16, zIndex: 1000 }} onClick={() => setOpen(true)}>
        Calibration
      </button>
    );
  }

  const cursor = mode === 'image' ? 'crosshair' : mode === 'world' ? 'cell' : 'grab';

  return (
    <div data-testid="calibration-tool" style={shell}>
      <div ref={wrapRef} style={{ position: 'relative', flex: 1, minWidth: 0, background: '#05070A' }}>
        <canvas
          ref={canvasRef}
          data-testid="calibration-canvas"
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', cursor, touchAction: 'none' }}
          onPointerDown={(e) => {
            if (!view) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { x: e.clientX, y: e.clientY, tx: view.tx, ty: view.ty, moved: false };
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (d) {
              const dx = e.clientX - d.x;
              const dy = e.clientY - d.y;
              if (!d.moved && Math.hypot(dx, dy) > 3) d.moved = true;
              if (d.moved) setView((v) => (v ? { ...v, tx: d.tx + dx, ty: d.ty + dy } : v));
              return;
            }
            if (!view) return;
            const { x, y } = local(e);
            setHover(pickNearest(view, active, objects, visible, x, y, PICK_RADIUS));
          }}
          onPointerUp={(e) => {
            const d = drag.current;
            drag.current = null;
            if (d && !d.moved) {
              const { x, y } = local(e);
              onClick(x, y);
            }
          }}
          onPointerLeave={() => setHover(null)}
        />
        <div style={hint}>
          {mode === 'image' && 'Step 1: click the spot on the map image. Esc cancels.'}
          {mode === 'world' && 'Step 2: click the snapshot object that really sits there, or pick one in the panel. Esc cancels.'}
          {mode === 'idle' && 'Drag to pan, wheel to zoom.'}
          {hover && (
            <span style={{ marginLeft: 10, color: KIND_COLOR[hover.kind] }}>
              {hover.name} · x {fmt(hover.world.x)} y {fmt(hover.world.y)} cm
            </span>
          )}
        </div>
        <div style={{ position: 'absolute', right: 10, top: 10, display: 'flex', gap: 6 }}>
          <button type="button" style={btn} onClick={() => setView(fitView(size.w, size.h, BASE_MAP_IMAGE.width, BASE_MAP_IMAGE.height))}>
            Fit
          </button>
        </div>
      </div>

      <aside style={side}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontFamily: "'Space Grotesk',sans-serif", fontSize: 14 }}>Map calibration (debug)</strong>
          <button type="button" style={btnGhost} onClick={() => setOpen(false)} aria-label="Hide calibration tool">
            ×
          </button>
        </div>

        {message && (
          <div data-testid="calibration-message" style={{ color: message.tone === 'ok' ? '#7CFF6B' : '#FF5A5A' }}>
            {message.text}
          </div>
        )}
        {imgSize && (imgSize.w !== BASE_MAP_IMAGE.width || imgSize.h !== BASE_MAP_IMAGE.height) && (
          <div style={{ color: '#FF5A5A' }}>
            The map image is {imgSize.w} × {imgSize.h}, but {BASE_MAP_IMAGE.imageId} says {BASE_MAP_IMAGE.width} × {BASE_MAP_IMAGE.height}. A new
            image needs a new imageId.
          </div>
        )}

        <Section title="Snapshot">
          <div style={{ display: 'flex', gap: 6 }}>
            <select
              aria-label="World"
              style={{ ...input, flex: 1 }}
              value={world ?? ''}
              onChange={(e) => {
                setWorld(e.target.value);
                void loadWorld(e.target.value);
              }}
            >
              {worlds.length === 0 && <option value="">No imported saves</option>}
              {worlds.map((w) => (
                <option key={w.saveIdentifier} value={w.saveIdentifier}>
                  {worldLabel(w.saveIdentifier, worldNames)}
                </option>
              ))}
            </select>
          </div>
          <div data-testid="calibration-snapshot" style={{ color: '#9AA0AA', marginTop: 4 }}>
            {loaded.state === 'loading' && 'Loading…'}
            {loaded.state === 'error' && <span style={{ color: '#FF5A5A' }}>{loaded.message}</span>}
            {loaded.state === 'ready' &&
              (loaded.snapshot
                ? `${loaded.snapshot.session_name || loaded.snapshot.id} · ${fmt(objects.length)} objects in ${fmt(loaded.loadMs)} ms`
                : 'No snapshot. Use manual world coordinates below.')}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '2px 8px', marginTop: 6 }}>
            {OBJECT_KINDS.map((k) => (
              <label key={k.kind} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <input
                  type="checkbox"
                  checked={visible.has(k.kind)}
                  onChange={(e) =>
                    setVisible((s) => {
                      const n = new Set(s);
                      if (e.target.checked) n.add(k.kind);
                      else n.delete(k.kind);
                      return n;
                    })
                  }
                />
                <span style={{ width: 8, height: 8, borderRadius: 4, background: k.color, display: 'inline-block' }} />
                {k.label} <span style={{ color: '#6B717C' }}>{fmt(counts[k.kind] ?? 0)}</span>
              </label>
            ))}
          </div>
          {objects.length > 0 && (
            <div style={{ marginTop: 4, color: outside > 0.01 ? '#F5C542' : '#9AA0AA' }} data-testid="calibration-outside">
              {fmt(outside * 100, 1)}% of shown objects land outside the image.
            </div>
          )}
        </Section>

        <Section title="Calibration">
          <dl style={dl} data-testid="calibration-status">
            <dt style={dt}>state</dt>
            <dd style={dd} data-testid="calibration-state">
              {solved.state === 'fitted' ? `fitted from ${points.length} points` : `wiki bounds (${solved.reason})`}
            </dd>
            {solved.state === 'fitted' && (
              <>
                <dt style={dt}>RMS / max</dt>
                <dd style={dd} data-testid="calibration-rms">
                  <span style={{ color: residualColor(solved.fit.rmsPx) }}>{fmt(solved.fit.rmsPx, 2)} px</span> / {fmt(solved.fit.maxPx, 2)} px
                </dd>
                {fitInfo && (
                  <>
                    <dt style={dt}>scale</dt>
                    <dd style={dd}>{fitInfo.scale}</dd>
                    <dt style={dt}>rotation</dt>
                    <dd style={dd}>{fitInfo.rotation}</dd>
                    <dt style={dt}>game +y</dt>
                    <dd style={dd} data-testid="calibration-y-axis">
                      {fitInfo.yDown ? 'points down the image (no flip)' : 'points up the image (flipped)'}
                    </dd>
                    <dt style={dt}>vs wiki bounds</dt>
                    <dd style={dd}>up to {fmt(fitInfo.shiftPx, 1)} px apart</dd>
                  </>
                )}
              </>
            )}
          </dl>
          <label style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 6 }}>
            <input type="checkbox" checked={flipY} onChange={(e) => setFlipY(e.target.checked)} />
            Wiki bounds with y flipped (only used until 3 points)
          </label>
          {solved.state === 'fitted' && (
            <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
              <span style={{ color: '#9AA0AA' }}>Preview:</span>
              {(['fitted', 'default'] as const).map((p) => (
                <label key={p} style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                  <input type="radio" name="preview" checked={preview === p} onChange={() => setPreview(p)} />
                  {p === 'fitted' ? 'fitted' : 'wiki bounds'}
                </label>
              ))}
            </div>
          )}
        </Section>

        <Section title={`Control points (${points.length})`}>
          {mode === 'idle' ? (
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" data-testid="calibration-add" style={btnPrimary} onClick={() => setMode('image')}>
                Add control point
              </button>
              {points.length > 0 && (
                <button
                  type="button"
                  style={btn}
                  onClick={() => {
                    if (window.confirm('Remove every control point?')) setPoints([]);
                  }}
                >
                  Clear all
                </button>
              )}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ color: '#FF4FD8' }}>
                {mode === 'image'
                  ? 'Click the spot on the image.'
                  : `Image spot set at ${fmt(pendingImage!.px, 1)}, ${fmt(pendingImage!.py, 1)} px. Now pick its world position:`}
              </div>
              {mode === 'world' && (
                <>
                  <input
                    style={input}
                    placeholder="Search markers and resource nodes"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    aria-label="Search snapshot objects"
                  />
                  {matches.length > 0 && (
                    <ul style={list}>
                      {matches.map((o) => (
                        <li key={`${o.kind}:${o.key}`}>
                          <button type="button" style={listBtn} onClick={() => commitPoint(o.world, o.name)}>
                            <span style={{ color: KIND_COLOR[o.kind] }}>●</span> {o.name}{' '}
                            <span style={{ color: '#6B717C' }}>
                              {fmt(o.world.x)}, {fmt(o.world.y)}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div style={{ color: '#9AA0AA' }}>Or type world coordinates (cm, as the save stores them):</div>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <input style={{ ...input, width: 80 }} aria-label="World x (cm)" placeholder="x cm" value={manual.x} onChange={(e) => setManual({ ...manual, x: e.target.value })} />
                    <input style={{ ...input, width: 80 }} aria-label="World y (cm)" placeholder="y cm" value={manual.y} onChange={(e) => setManual({ ...manual, y: e.target.value })} />
                    <input style={{ ...input, flex: 1, minWidth: 0 }} aria-label="Label" placeholder="label" value={manual.label} onChange={(e) => setManual({ ...manual, label: e.target.value })} />
                  </div>
                  <button
                    type="button"
                    data-testid="calibration-manual-add"
                    style={btn}
                    disabled={!Number.isFinite(parseFloat(manual.x)) || !Number.isFinite(parseFloat(manual.y))}
                    onClick={() => {
                      commitPoint({ x: parseFloat(manual.x.replace(/,/g, '')), y: parseFloat(manual.y.replace(/,/g, '')) }, manual.label);
                      setManual({ x: '', y: '', label: '' });
                    }}
                  >
                    Use these coordinates
                  </button>
                </>
              )}
              <button
                type="button"
                style={btn}
                onClick={() => {
                  setMode('idle');
                  setPendingImage(null);
                }}
              >
                Cancel
              </button>
            </div>
          )}
          {points.length > 0 && (
            <table style={{ borderCollapse: 'collapse', width: '100%', marginTop: 6 }} data-testid="calibration-points">
              <tbody>
                {points.map((p, i) => {
                  const r = solved.state === 'fitted' ? solved.fit.residualsPx[i]! : null;
                  return (
                    <tr key={i}>
                      <td style={td}>{i + 1}</td>
                      <td style={{ ...td, maxWidth: 150, overflow: 'hidden', textOverflow: 'ellipsis', fontFamily: 'inherit' }} title={p.label}>
                        {p.label}
                      </td>
                      <td style={{ ...td, textAlign: 'right', color: r === null ? '#6B717C' : residualColor(r) }}>{r === null ? '—' : `${fmt(r, 1)} px`}</td>
                      <td style={td}>
                        <button type="button" style={btnGhostSmall} aria-label={`Remove point ${i + 1}`} onClick={() => setPoints((ps) => ps.filter((_, j) => j !== i))}>
                          ×
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Section>

        <Section title="Export">
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" data-testid="calibration-export" style={btnPrimary} disabled={!json} onClick={download}>
              Export calibration JSON
            </button>
            <button type="button" style={btn} disabled={!json} onClick={() => void copy()}>
              Copy
            </button>
          </div>
          {!json && <div style={{ color: '#6B717C', marginTop: 4 }}>Needs 3 or more good control points.</div>}
          {json && (
            <>
              <div style={{ color: '#9AA0AA', marginTop: 4 }}>
                Save as <code>packages/geo/calibration/{exportCal && calibrationFileName(exportCal)}</code>
              </div>
              <pre style={pre} data-testid="calibration-json">
                {json}
              </pre>
            </>
          )}
          <details style={{ marginTop: 6 }}>
            <summary style={{ cursor: 'pointer', color: '#9AA0AA' }}>Load a saved calibration to keep editing</summary>
            <textarea
              style={{ ...input, width: '100%', height: 80, marginTop: 4, fontFamily: "'IBM Plex Mono',monospace" }}
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder="Paste map-base-2400.json"
              aria-label="Calibration JSON to load"
            />
            <button type="button" style={btn} disabled={!importText.trim()} onClick={() => importCal(importText)}>
              Load
            </button>
          </details>
        </Section>
      </aside>
    </div>
  );
}

function describeFit(cal: Calibration, base: Calibration) {
  const [a, b, , d, e] = cal.affine;
  const sx = Math.hypot(a, d);
  const sy = Math.hypot(b, e);
  const rotation = (Math.atan2(d, a) * 180) / Math.PI;
  const corners = [
    { x: WIKI_WORLD_BOUNDS.minX, y: WIKI_WORLD_BOUNDS.minY },
    { x: WIKI_WORLD_BOUNDS.maxX, y: WIKI_WORLD_BOUNDS.minY },
    { x: WIKI_WORLD_BOUNDS.maxX, y: WIKI_WORLD_BOUNDS.maxY },
    { x: WIKI_WORLD_BOUNDS.minX, y: WIKI_WORLD_BOUNDS.maxY },
  ];
  const shiftPx = Math.max(
    ...corners.map((w) => {
      const p = worldToImage(cal, w);
      const q = worldToImage(base, w);
      return Math.hypot(p.px - q.px, p.py - q.py);
    }),
  );
  return {
    scale: `${fmt(1 / sx / 100, 1)} m/px (x), ${fmt(1 / sy / 100, 1)} m/px (y)`,
    rotation: `${fmt(rotation, 2)}°`,
    // det < 0 means the image is mirrored relative to the world. With +x east on both, a positive
    // e means world +y runs down the image.
    yDown: e > 0,
    shiftPx,
  };
}

function draw(
  ctx: CanvasRenderingContext2D,
  dpr: number,
  size: { w: number; h: number },
  v: View,
  img: HTMLImageElement | null,
  cal: Calibration,
  objects: readonly CalObject[],
  visible: ReadonlySet<ObjectKind>,
  points: readonly ControlPoint[],
  pending: ImagePoint | null,
  hover: CalObject | null,
) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size.w, size.h);
  const W = cal.imageWidth * v.s;
  const H = cal.imageHeight * v.s;
  if (img) {
    ctx.imageSmoothingEnabled = v.s < 2;
    ctx.drawImage(img, v.tx, v.ty, W, H);
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.25)';
  ctx.lineWidth = 1;
  ctx.strokeRect(v.tx + 0.5, v.ty + 0.5, W, H);

  // Objects, one path per kind. Draw buildings first so markers and nodes stay on top.
  const order: ObjectKind[] = ['generator', 'extractor', 'production', 'node', 'marker'];
  const r = v.s > 1 ? 3 : 2;
  for (const kind of order) {
    if (!visible.has(kind)) continue;
    ctx.beginPath();
    for (const o of objects) {
      if (o.kind !== kind) continue;
      const s = imageToScreen(v, worldToImage(cal, o.world));
      if (s.x < -5 || s.y < -5 || s.x > size.w + 5 || s.y > size.h + 5) continue;
      ctx.moveTo(s.x + r, s.y);
      ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
    }
    ctx.fillStyle = KIND_COLOR[kind];
    ctx.globalAlpha = kind === 'production' || kind === 'extractor' || kind === 'generator' ? 0.7 : 1;
    ctx.fill();
    ctx.globalAlpha = 1;
    if (kind === 'marker' || kind === 'node') {
      ctx.strokeStyle = 'rgba(0,0,0,0.8)';
      ctx.stroke();
    }
  }

  if (hover) {
    const s = imageToScreen(v, worldToImage(cal, hover.world));
    ctx.beginPath();
    ctx.arc(s.x, s.y, 7, 0, Math.PI * 2);
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // Control points: white cross where you clicked, ring where the calibration puts the world point.
  ctx.font = "bold 12px 'IBM Plex Sans',system-ui,sans-serif";
  points.forEach((p, i) => {
    const clicked = imageToScreen(v, p.image);
    const predicted = imageToScreen(v, worldToImage(cal, p.world));
    const res = Math.hypot(p.image.px - worldToImage(cal, p.world).px, p.image.py - worldToImage(cal, p.world).py);
    ctx.strokeStyle = residualColor(res);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(clicked.x, clicked.y);
    ctx.lineTo(predicted.x, predicted.y);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(predicted.x, predicted.y, 6, 0, Math.PI * 2);
    ctx.stroke();
    cross(ctx, clicked.x, clicked.y, '#FFFFFF');
    ctx.fillStyle = '#000000';
    ctx.fillText(String(i + 1), clicked.x + 8, clicked.y - 6);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(String(i + 1), clicked.x + 7, clicked.y - 7);
  });

  if (pending) {
    const s = imageToScreen(v, pending);
    cross(ctx, s.x, s.y, '#FF4FD8', 10);
  }
}

function cross(ctx: CanvasRenderingContext2D, x: number, y: number, color: string, len = 7) {
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(0,0,0,0.8)';
  ctx.beginPath();
  ctx.moveTo(x - len, y);
  ctx.lineTo(x + len, y);
  ctx.moveTo(x, y - len);
  ctx.lineTo(x, y + len);
  ctx.stroke();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = color;
  ctx.stroke();
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section style={{ borderTop: '1px solid #2A2E36', paddingTop: 8 }}>
      <div style={{ fontWeight: 600, marginBottom: 6, color: '#C5CAD3' }}>{title}</div>
      {children}
    </section>
  );
}

const shell: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 1000,
  display: 'flex',
  background: '#0B0C0F',
  color: '#E7E9ED',
  fontFamily: "'IBM Plex Sans',system-ui,sans-serif",
  fontSize: 12,
};
const side: CSSProperties = {
  width: 360,
  flexShrink: 0,
  overflowY: 'auto',
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  padding: 12,
  background: '#111318',
  borderLeft: '1px solid #2A2E36',
};
const hint: CSSProperties = {
  position: 'absolute',
  left: 10,
  top: 10,
  right: 70,
  padding: '4px 8px',
  borderRadius: 4,
  background: 'rgba(11,12,15,0.85)',
  pointerEvents: 'none',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
};
const dl: CSSProperties = { display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '2px 10px', margin: 0 };
const dt: CSSProperties = { color: '#9AA0AA' };
const dd: CSSProperties = { margin: 0 };
const btn: CSSProperties = {
  background: '#1B1E24',
  color: '#E7E9ED',
  border: '1px solid #3A3F49',
  borderRadius: 4,
  padding: '4px 8px',
  fontSize: 12,
  cursor: 'pointer',
};
const btnPrimary: CSSProperties = { ...btn, background: '#2A3550', borderColor: '#4A5A80' };
const btnGhost: CSSProperties = { background: 'none', border: 'none', color: '#9AA0AA', fontSize: 18, cursor: 'pointer' };
const btnGhostSmall: CSSProperties = { ...btnGhost, fontSize: 14, padding: 0 };
const input: CSSProperties = {
  background: '#0B0C0F',
  color: '#E7E9ED',
  border: '1px solid #3A3F49',
  borderRadius: 4,
  padding: '4px 6px',
  fontSize: 12,
};
const td: CSSProperties = { padding: '2px 4px', borderBottom: '1px solid #1F232A', fontFamily: "'IBM Plex Mono',monospace" };
const list: CSSProperties = { listStyle: 'none', margin: 0, padding: 0, maxHeight: 180, overflowY: 'auto', border: '1px solid #2A2E36', borderRadius: 4 };
const listBtn: CSSProperties = {
  display: 'block',
  width: '100%',
  textAlign: 'left',
  background: 'none',
  border: 'none',
  borderBottom: '1px solid #1F232A',
  color: '#E7E9ED',
  padding: '3px 6px',
  fontSize: 12,
  cursor: 'pointer',
};
const pre: CSSProperties = {
  margin: '4px 0 0',
  maxHeight: 160,
  overflow: 'auto',
  background: '#0B0C0F',
  padding: 6,
  borderRadius: 4,
  fontFamily: "'IBM Plex Mono',monospace",
  fontSize: 11,
};
