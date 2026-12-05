// The Floor viewer (Rob, Dec 5): a top-down plan of one floor of a factory, from the linked save.
// Each building is a box at its spot, size and rotation; belts and pipes run where the save says.
// It sits in an accordion in the factory screen's left sidebar and in the map's factory panel (Rob,
// Dec 5: "killer"), with an Expand button for a big pan-and-zoom view. Floors come from the shared
// assignment (floors.ts), so they match the production lines grouping. On the map its floor follows
// the panel's floor chips and the other way round.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { FactoryFloorPlan, FloorPlanItem, FloorPlanPath } from '@satisfactories/snapshot-store';
import { getItem, getRecipe } from '@satisfactories/reference';
import { useFactoryShapes } from '../decisions/useFactoryShapes';
import { MACHINE_CATEGORY_COLORS, isMachineCategory } from '../map/layers/machineCategories';
import { formatBoost, formatClock, formatHeight, machineDisplayName, recipeDisplayName } from '../map/layers/machinesData';
import { NETWORK_COLOR } from '../map/layers/networkKinds';
import { FLUID_COLOR, PIPE_NO_FLUID_COLOR, fluidName } from '../map/layers/networks';
import type { SnapshotHandle } from '../map/machineSource';
import { MONO, SG } from '../components/bits';
import { floorCounts, floorView, footprintCm, isFitting, pathsAtMachines, type FloorView, type PlanBounds } from './floorPlan';
import { floorLabel, type FloorAssignment } from './floors';
import type { FactorySaveView } from './useMembership';
import type { LineHighlight } from './lineHighlight';

// ---- data -------------------------------------------------------------------------------------

/** The factory's plan from the worker, refetched when its members or outline change. */
export function useFloorPlan(handle: SnapshotHandle | null, worldId: string, factoryId: string, view: FactorySaveView | null) {
  const shapes = useFactoryShapes(worldId);
  const polygon = shapes.byId[factoryId]?.polygon ?? null;
  const members = view?.membership.members ?? null;
  const [plan, setPlan] = useState<FactoryFloorPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  useEffect(() => {
    const n = ++seq.current;
    if (!handle || !members) {
      setPlan(null);
      return;
    }
    handle.store.factoryFloorPlan(handle.snapshotId, polygon ? [...polygon] : null, [...members]).then(
      (p) => {
        if (n !== seq.current) return;
        setPlan(p);
        setError(null);
      },
      (err: unknown) => {
        if (n !== seq.current) return;
        setPlan(null);
        setError(err instanceof Error ? err.message : String(err));
      },
    );
  }, [handle, polygon, members]);
  return { plan, error };
}

// ---- labels -----------------------------------------------------------------------------------

/** The recipe's main product ("Copper Ingot"), or the building's name when it has no recipe. */
export function itemTitle(item: Pick<FloorPlanItem, 'recipe_short' | 'class_short'>): string {
  const r = item.recipe_short ? getRecipe(item.recipe_short) : undefined;
  const product = r?.products[0]?.item;
  if (product) return getItem(product)?.displayName ?? recipeDisplayName(item.recipe_short) ?? machineDisplayName(item.class_short);
  return recipeDisplayName(item.recipe_short) ?? machineDisplayName(item.class_short);
}

/** Two letters for a box ("CI" for Copper Ingot), the same style as the app's item squares. */
export function itemInitials(item: Pick<FloorPlanItem, 'recipe_short' | 'class_short'>): string {
  const w = itemTitle(item).replace(/^Alternate:\s*/i, '').split(/\s+/).filter(Boolean);
  if (w.length === 0) return '?';
  if (w.length === 1) return w[0].slice(0, 2).toUpperCase();
  return (w[0][0] + w[w.length - 1][0]).toUpperCase();
}

function itemColor(item: FloorPlanItem): string {
  if (!item.member && item.category === 'logistics') return '#7D848F';
  return isMachineCategory(item.category) ? MACHINE_CATEGORY_COLORS[item.category] : '#9097A1';
}

function pathColor(p: FloorPlanPath): string {
  if (p.kind === 'belt') return NETWORK_COLOR.belt;
  return (p.name && FLUID_COLOR[p.name]) || PIPE_NO_FLUID_COLOR;
}

// ---- drawing ----------------------------------------------------------------------------------

export type LayerToggles = { belts: boolean; pipes: boolean; labels: boolean };

function pointsAttr(coords: number[]): string {
  let s = '';
  for (let i = 0; i < coords.length; i += 2) s += `${i ? ' ' : ''}${coords[i]},${coords[i + 1]}`;
  return s;
}

/** The plan as SVG children, in world cm (the viewBox does the framing). */
export function PlanShapes({
  fv,
  layers,
  selected,
  onSelect,
  scale,
  lit = null,
}: {
  fv: FloorView;
  layers: LayerToggles;
  selected: string | null;
  onSelect: (k: string | null) => void;
  scale: number;
  /** Machine key → color of the highlighted line's machines; everything else fades. */
  lit?: Record<string, string> | null;
}) {
  // Fittings are drawn under the machines; labels only where a box is big enough on screen.
  const fittings = fv.items.filter(isFitting);
  const boxes = fv.items.filter((i) => !isFitting(i));
  const labelMinPx = 16;
  const litPaths = useMemo(() => (lit ? pathsAtMachines(fv, lit) : null), [fv, lit]);
  const pathLook = (p: FloorPlanPath, base: number) =>
    litPaths ? (litPaths.has(p.key) ? { stroke: litPaths.get(p.key)!, opacity: 1 } : { stroke: pathColor(p), opacity: 0.12 }) : { stroke: pathColor(p), opacity: base };
  return (
    <g>
      {layers.pipes &&
        fv.paths
          .filter((p) => p.kind === 'pipe')
          .map((p) => {
            const look = pathLook(p, 0.85);
            return (
              <polyline key={p.key} data-kind="pipe" data-lit={litPaths?.has(p.key) ? 'true' : undefined} points={pointsAttr(p.coords)} fill="none" stroke={look.stroke} strokeWidth={litPaths?.has(p.key) ? 3 : 2.2} strokeOpacity={look.opacity} vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
            );
          })}
      {layers.belts &&
        fv.paths
          .filter((p) => p.kind === 'belt')
          .map((p) => {
            const look = pathLook(p, 0.9);
            return (
              <polyline key={p.key} data-kind="belt" data-lit={litPaths?.has(p.key) ? 'true' : undefined} points={pointsAttr(p.coords)} fill="none" stroke={look.stroke} strokeWidth={litPaths?.has(p.key) ? 2.6 : 1.6} strokeOpacity={look.opacity} vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
            );
          })}
      {fittings.map((it) => {
        const [w, l] = footprintCm(it.class_short);
        return (
          <rect
            key={it.key}
            data-kind="fitting"
            x={-w / 2}
            y={-l / 2}
            width={w}
            height={l}
            transform={`translate(${it.x} ${it.y}) rotate(${it.yaw})`}
            fill="#2A2F37"
            stroke={itemColor(it)}
            opacity={lit ? 0.3 : 1}
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
        );
      })}
      {boxes.map((it) => {
        const [w, l] = footprintCm(it.class_short);
        const hl = lit ? (lit[it.key] ?? null) : null;
        const color = hl ?? itemColor(it);
        const on = selected === it.key;
        const faded = !!lit && !hl;
        const big = Math.min(w, l) * scale >= labelMinPx;
        return (
          <g
            key={it.key}
            data-testid="floor-machine"
            data-key={it.key}
            data-lit={hl ? 'true' : undefined}
            opacity={faded ? 0.25 : 1}
            transform={`translate(${it.x} ${it.y}) rotate(${it.yaw})`}
            style={{ cursor: 'pointer' }}
            onClick={(e) => {
              e.stopPropagation();
              onSelect(on ? null : it.key);
            }}
          >
            <title>{`${machineDisplayName(it.class_short)} · ${itemTitle(it)}`}</title>
            <rect
              x={-w / 2}
              y={-l / 2}
              width={w}
              height={l}
              rx={Math.min(w, l) * 0.08}
              fill={color}
              fillOpacity={on ? 0.55 : hl ? 0.45 : 0.22}
              stroke={on ? '#FFFFFF' : color}
              strokeWidth={on || hl ? 2 : 1}
              vectorEffect="non-scaling-stroke"
            />
            {layers.labels && big && (
              <text
                x={0}
                y={0}
                transform={`rotate(${-it.yaw})`}
                textAnchor="middle"
                dominantBaseline="central"
                fontFamily={MONO}
                fontSize={Math.min(w, l) * 0.42}
                fill="#E8ECF2"
                style={{ pointerEvents: 'none' }}
              >
                {itemInitials(it)}
              </text>
            )}
          </g>
        );
      })}
    </g>
  );
}

function viewBoxOf(b: PlanBounds): string {
  return `${b.minX} ${b.minY} ${b.maxX - b.minX} ${b.maxY - b.minY}`;
}

/** A fixed frame (the sidebar preview). */
function PlanSvg({ fv, frame, layers, selected, onSelect, height, lit }: { fv: FloorView; frame: PlanBounds; layers: LayerToggles; selected: string | null; onSelect: (k: string | null) => void; height: number; lit: Record<string, string> | null }) {
  const ref = useRef<SVGSVGElement>(null);
  const [px, setPx] = useState(320);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setPx(el.clientWidth || 320));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const scale = Math.min(px / (frame.maxX - frame.minX), height / (frame.maxY - frame.minY));
  return (
    <svg ref={ref} data-testid="floor-plan-svg" viewBox={viewBoxOf(frame)} preserveAspectRatio="xMidYMid meet" style={{ width: '100%', height, display: 'block', background: '#14171C', borderRadius: 8, border: '1px solid #262A31' }} onClick={() => onSelect(null)}>
      <Grid frame={frame} />
      <PlanShapes fv={fv} layers={layers} selected={selected} onSelect={onSelect} scale={scale} lit={lit} />
    </svg>
  );
}

/** Foundation grid: 8 m squares, faint. Skipped when the frame is huge. */
export function Grid({ frame }: { frame: PlanBounds }) {
  const step = 800;
  const w = frame.maxX - frame.minX;
  const h = frame.maxY - frame.minY;
  if (w / step > 160 || h / step > 160) return null;
  const lines: ReactNode[] = [];
  for (let x = Math.ceil(frame.minX / step) * step; x <= frame.maxX; x += step)
    lines.push(<line key={`x${x}`} x1={x} y1={frame.minY} x2={x} y2={frame.maxY} stroke="#1E2228" strokeWidth={1} vectorEffect="non-scaling-stroke" />);
  for (let y = Math.ceil(frame.minY / step) * step; y <= frame.maxY; y += step)
    lines.push(<line key={`y${y}`} x1={frame.minX} y1={y} x2={frame.maxX} y2={y} stroke="#1E2228" strokeWidth={1} vectorEffect="non-scaling-stroke" />);
  return <g style={{ pointerEvents: 'none' }}>{lines}</g>;
}

/** The expanded view: wheel to zoom at the pointer, drag to pan, double-click to fit. */
function ZoomPlanSvg({ fv, frame, layers, selected, onSelect, lit }: { fv: FloorView; frame: PlanBounds; layers: LayerToggles; selected: string | null; onSelect: (k: string | null) => void; lit: Record<string, string> | null }) {
  const ref = useRef<SVGSVGElement>(null);
  const [box, setBox] = useState<PlanBounds>(frame);
  const [size, setSize] = useState({ w: 900, h: 600 });
  const drag = useRef<{ x: number; y: number; box: PlanBounds; moved: boolean } | null>(null);
  useEffect(() => setBox(frame), [frame]);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth || 900, h: el.clientHeight || 600 }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // The visible box with the svg's aspect, as `meet` shows it.
  const shown = useMemo(() => {
    const bw = box.maxX - box.minX;
    const bh = box.maxY - box.minY;
    const s = Math.min(size.w / bw, size.h / bh);
    const vw = size.w / s;
    const vh = size.h / s;
    const cx = (box.minX + box.maxX) / 2;
    const cy = (box.minY + box.maxY) / 2;
    return { minX: cx - vw / 2, minY: cy - vh / 2, maxX: cx + vw / 2, maxY: cy + vh / 2, scale: s };
  }, [box, size]);
  const toWorld = (clientX: number, clientY: number) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: shown.minX + (clientX - r.left) / shown.scale, y: shown.minY + (clientY - r.top) / shown.scale };
  };
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const f = Math.exp(Math.max(-0.5, Math.min(0.5, e.deltaY * 0.0015)));
      const p = toWorld(e.clientX, e.clientY);
      setBox((b) => {
        const nw = (b.maxX - b.minX) * f;
        if (nw < 1500 || nw > (frame.maxX - frame.minX) * 6) return b;
        return { minX: p.x - (p.x - b.minX) * f, maxX: p.x + (b.maxX - p.x) * f, minY: p.y - (p.y - b.minY) * f, maxY: p.y + (b.maxY - p.y) * f };
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });
  const onDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    drag.current = { x: e.clientX, y: e.clientY, box, moved: false };
  };
  const onMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = (e.clientX - d.x) / shown.scale;
    const dy = (e.clientY - d.y) / shown.scale;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) return;
    if (!d.moved) ref.current?.setPointerCapture(e.pointerId);
    d.moved = true;
    setBox({ minX: d.box.minX - dx, maxX: d.box.maxX - dx, minY: d.box.minY - dy, maxY: d.box.maxY - dy });
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (d?.moved) suppressClick.current = true;
  };
  const suppressClick = useRef(false);
  return (
    <svg
      ref={ref}
      data-testid="floor-plan-zoom"
      viewBox={viewBoxOf(shown)}
      preserveAspectRatio="xMidYMid meet"
      style={{ width: '100%', height: '100%', display: 'block', background: '#14171C', touchAction: 'none', cursor: drag.current?.moved ? 'grabbing' : 'grab' }}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onDoubleClick={() => setBox(frame)}
      onClickCapture={(e) => {
        if (suppressClick.current) {
          suppressClick.current = false;
          e.stopPropagation();
        }
      }}
      onClick={() => onSelect(null)}
    >
      <Grid frame={shown} />
      <PlanShapes fv={fv} layers={layers} selected={selected} onSelect={onSelect} scale={shown.scale} lit={lit} />
    </svg>
  );
}

// ---- controls ---------------------------------------------------------------------------------

const chip = (on: boolean, disabled = false): CSSProperties => ({
  fontSize: 11,
  padding: '3px 8px',
  borderRadius: 6,
  border: `1px solid ${on ? '#F5882E' : '#2A2F37'}`,
  background: on ? 'rgba(245,136,46,.14)' : 'transparent',
  color: disabled ? '#4B515B' : on ? '#F5A95B' : '#9AA1AC',
  cursor: disabled ? 'default' : 'pointer',
  whiteSpace: 'nowrap',
});

function FloorTabs({ floors, counts, value, onChange }: { floors: FloorAssignment['floors']; counts: Map<number, number>; value: number; onChange: (i: number) => void }) {
  return (
    <div role="tablist" data-testid="floor-tabs" style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
      {floors.map((f) => (
        <button key={f.index} type="button" role="tab" aria-selected={value === f.index} data-testid="floor-tab" data-floor={f.index} style={chip(value === f.index)} onClick={() => onChange(f.index)}>
          {floorLabel(f.index)} <span style={{ color: '#5E646E' }}>{counts.get(f.index) ?? 0}</span>
        </button>
      ))}
    </div>
  );
}

function LayerSwitches({ layers, onChange, counts }: { layers: LayerToggles; onChange: (l: LayerToggles) => void; counts: { belts: number; pipes: number } }) {
  const sw = (k: keyof LayerToggles, label: string, n?: number) => (
    <button type="button" data-testid={`floor-layer-${k}`} aria-pressed={layers[k]} style={chip(layers[k], n === 0)} onClick={() => onChange({ ...layers, [k]: !layers[k] })}>
      {label}
      {n !== undefined && <span style={{ color: '#5E646E' }}> {n}</span>}
    </button>
  );
  return (
    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
      {sw('belts', 'Belts', counts.belts)}
      {sw('pipes', 'Pipes', counts.pipes)}
      {sw('labels', 'Labels')}
    </div>
  );
}

function Legend() {
  const dot = (c: string, label: string) => (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <span style={{ width: 8, height: 8, borderRadius: 2, background: c, opacity: 0.8 }} />
      {label}
    </span>
  );
  return (
    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 10, color: '#6B7280' }}>
      {dot(MACHINE_CATEGORY_COLORS.production, 'Production')}
      {dot(MACHINE_CATEGORY_COLORS.extractor, 'Extractors')}
      {dot(MACHINE_CATEGORY_COLORS.generator, 'Generators')}
      {dot(MACHINE_CATEGORY_COLORS.storage, 'Storage')}
      {dot('#7D848F', 'Splitters, lifts')}
    </div>
  );
}

/** What a selected machine is and how it's set up. */
function MachineCard({ item, onClose }: { item: FloorPlanItem; onClose: () => void }) {
  const rows: [string, string][] = [];
  if (item.recipe_short) rows.push(['Recipe', recipeDisplayName(item.recipe_short) ?? item.recipe_short]);
  const clock = formatClock(item.clock);
  if (clock) rows.push(['Clock', clock]);
  const boost = formatBoost(item.production_boost);
  if (boost && item.production_boost !== null) rows.push(['Somersloops', boost === 'None' ? 'None' : `${boost} output`]);
  if (item.shards !== null && item.shards > 0) rows.push(['Power shards', String(item.shards)]);
  rows.push(['Height', formatHeight(item.z)]);
  return (
    <div data-testid="floor-machine-card" style={{ marginTop: 8, padding: '9px 11px', borderRadius: 8, background: '#181B21', border: '1px solid #2A2F37' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <span style={{ fontFamily: SG, fontWeight: 600, fontSize: 13, color: '#E8ECF2' }}>{itemTitle(item)}</span>
        <span style={{ fontSize: 11, color: '#8A909A' }}>{machineDisplayName(item.class_short)}</span>
        <button type="button" aria-label="Close" onClick={onClose} style={{ marginLeft: 'auto', background: 'none', border: 'none', color: '#6B7280', cursor: 'pointer', fontSize: 13 }}>
          ×
        </button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '3px 12px', marginTop: 6, fontSize: 11.5 }}>
        {rows.map(([k, v]) => (
          <FragmentRow key={k} k={k} v={v} />
        ))}
      </div>
    </div>
  );
}

function FragmentRow({ k, v }: { k: string; v: string }) {
  return (
    <>
      <span style={{ color: '#6B7280' }}>{k}</span>
      <span style={{ color: '#C2C8D2', fontFamily: MONO }}>{v}</span>
    </>
  );
}

/** Recipes on this floor, most machines first: a quick read of what the floor makes. */
function FloorSummary({ fv }: { fv: FloorView }) {
  const by = new Map<string, { item: FloorPlanItem; n: number }>();
  for (const it of fv.items) {
    if (!it.member) continue;
    const k = it.recipe_short ?? it.class_short;
    const e = by.get(k);
    if (e) e.n++;
    else by.set(k, { item: it, n: 1 });
  }
  const list = [...by.values()].sort((a, b) => b.n - a.n);
  if (list.length === 0) return null;
  return (
    <div data-testid="floor-summary" style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11.5 }}>
      {list.map(({ item, n }) => (
        <div key={item.recipe_short ?? item.class_short} style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
          <span style={{ fontFamily: MONO, color: '#8A909A', width: 26, textAlign: 'right' }}>{n}×</span>
          <span style={{ color: '#C2C8D2' }}>{itemTitle(item)}</span>
          <span style={{ color: '#5E646E', marginLeft: 'auto' }}>{machineDisplayName(item.class_short)}</span>
        </div>
      ))}
    </div>
  );
}

// ---- the accordion ----------------------------------------------------------------------------

type ViewerProps = {
  handle: SnapshotHandle | null;
  worldId: string;
  factoryId: string;
  factoryName: string;
  view: FactorySaveView | null;
  floors: FloorAssignment | null;
  /**
   * Map only: the floor the map's chips pick (null = all floors). A picked floor opens here, and a
   * tab picked here is passed to `onFloor`. Only used when the floors come from the factory's
   * floors (not machine heights), so the indices match the chips.
   */
  floor?: number | null;
  onFloor?: (index: number) => void;
  /** Height of the sidebar preview in px. */
  previewHeight?: number;
  /** Factory screen: the line or lane highlighted in the production lines, lit up here too. */
  highlight?: LineHighlight | null;
};

/** The left sidebar's Floor viewer accordion. Loads the plan the first time it's opened. */
export default function FloorViewer(props: ViewerProps) {
  const [open, setOpen] = useState(false);
  const floorCount = props.floors?.floors.length ?? 0;
  return (
    <details data-testid="floor-viewer" className="save-details" open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)} style={{ marginBottom: 12 }}>
      <summary style={{ fontSize: 10, letterSpacing: '.06em', textTransform: 'uppercase', color: '#5E646E', cursor: 'pointer', marginBottom: 9 }}>
        Floor viewer{props.floors && <span style={{ color: '#4B515B' }}> · {floorCount} {floorCount === 1 ? 'floor' : 'floors'}</span>}
      </summary>
      {open && <FloorViewerBody {...props} />}
    </details>
  );
}

function FloorViewerBody({ handle, worldId, factoryId, factoryName, view, floors, floor: linkedFloor = null, onFloor, previewHeight = 260, highlight = null }: ViewerProps) {
  const { plan, error } = useFloorPlan(handle, worldId, factoryId, view);
  const linked = !!floors && floors.source !== 'machines';
  const [floor, setFloorState] = useState(linked && linkedFloor !== null ? linkedFloor : 0);
  // A floor picked on the map's chips opens here; "All" leaves the viewer where it is.
  useEffect(() => {
    if (linked && linkedFloor !== null) setFloorState(linkedFloor);
  }, [linked, linkedFloor]);
  const setFloor = (i: number) => {
    setFloorState(i);
    if (linked) onFloor?.(i);
  };
  const [layers, setLayers] = useState<LayerToggles>({ belts: true, pipes: true, labels: true });
  const [selected, setSelected] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const counts = useMemo(() => (plan && floors ? floorCounts(plan, floors) : new Map<number, number>()), [plan, floors]);
  // Floors with no machines on them (an empty band of foundations) stay out of the tabs.
  const shown = useMemo(() => {
    if (!floors) return [];
    const withMachines = floors.floors.filter((f) => (counts.get(f.index) ?? 0) > 0);
    return withMachines.length > 0 || !plan ? withMachines : floors.floors;
  }, [floors, counts, plan]);
  useEffect(() => {
    if (shown.length > 0 && !shown.some((f) => f.index === floor)) setFloorState(shown[0].index);
  }, [shown, floor]);
  // A line highlighted in the production lines shows its floor (same floor assignment, same indices).
  const hlFloor = highlight?.floor ?? null;
  useEffect(() => {
    if (hlFloor !== null) setFloorState(hlFloor);
  }, [hlFloor]);
  const fv = useMemo(() => (plan && floors ? floorView(plan, floors, floor) : null), [plan, floors, floor]);
  const lit = highlight && highlight.floor === floor ? highlight.machines : null;
  useEffect(() => setSelected(null), [floor]);
  if (error) return <div style={{ fontSize: 11, color: '#E5604D' }}>Couldn't read the floor plan: {error}</div>;
  if (!plan || !floors || !fv) return <div style={{ fontSize: 11, color: '#5E646E', fontStyle: 'italic' }}>Reading the save…</div>;
  if (floors.floors.length === 0) return <div style={{ fontSize: 11.5, color: '#8A909A' }}>No machines with a height to place on a floor.</div>;
  const pathCounts = { belts: fv.paths.filter((p) => p.kind === 'belt').length, pipes: fv.paths.filter((p) => p.kind === 'pipe').length };
  const frame = fv.bounds ?? fv.allBounds;
  const sel = selected ? (fv.items.find((i) => i.key === selected) ?? null) : null;
  const band = floors.floors[floor];
  const controls = (
    <>
      <FloorTabs floors={shown} counts={counts} value={floor} onChange={setFloor} />
      <LayerSwitches layers={layers} onChange={setLayers} counts={pathCounts} />
    </>
  );
  return (
    <div data-testid="floor-viewer-body" data-floor={floor} data-machines={fv.machines} data-belts={pathCounts.belts} data-pipes={pathCounts.pipes} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {controls}
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 11 }}>
        <span style={{ color: '#8A909A' }}>
          {fv.machines} machines{band ? ` · ${formatHeight(band.zCm)}` : ''}
          {floors.source === 'machines' && <span title="No foundations or outline to read floors from, so floors come from the machines' heights."> · by machine height</span>}
        </span>
        <button type="button" data-testid="floor-expand" onClick={() => setExpanded(true)} style={{ ...chip(false), marginLeft: 'auto' }}>
          ⤢ Expand
        </button>
      </div>
      {frame ? (
        <PlanSvg fv={fv} frame={frame} layers={layers} selected={selected} onSelect={setSelected} height={previewHeight} lit={lit} />
      ) : (
        <div style={{ fontSize: 11.5, color: '#8A909A' }}>Nothing on this floor.</div>
      )}
      {lit && highlight && (
        <div data-testid="floor-highlight" style={{ fontSize: 11, color: '#8A909A' }}>
          Lit: <span style={{ color: '#C2C8D2' }}>{highlight.label}</span> · {highlight.main.length} {highlight.main.length === 1 ? 'machine' : 'machines'}
          {Object.keys(highlight.machines).length > highlight.main.length && ` and ${Object.keys(highlight.machines).length - highlight.main.length} on linked lines`}
        </div>
      )}
      {sel && !expanded && <MachineCard item={sel} onClose={() => setSelected(null)} />}
      <Legend />
      {expanded &&
        frame &&
        createPortal(
        <div
          data-testid="floor-viewer-modal"
          role="dialog"
          aria-label={`${factoryName} floor viewer`}
          onKeyDown={(e) => e.key === 'Escape' && setExpanded(false)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(6,7,9,.78)', backdropFilter: 'blur(3px)', zIndex: 80, display: 'flex', padding: 24 }}
          onClick={() => setExpanded(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ flex: 1, display: 'flex', background: '#101216', border: '1px solid #262A31', borderRadius: 12, overflow: 'hidden', minWidth: 0 }}
          >
            <div style={{ flex: 1, minWidth: 0, position: 'relative' }}>
              <ZoomPlanSvg fv={fv} frame={frame} layers={layers} selected={selected} onSelect={setSelected} lit={lit} />
              <div style={{ position: 'absolute', left: 12, bottom: 10, fontSize: 10.5, color: '#5E646E', pointerEvents: 'none' }}>Scroll to zoom · drag to pan · double-click to fit · 8 m grid</div>
            </div>
            <div style={{ width: 300, flex: '0 0 auto', borderLeft: '1px solid #262A31', padding: 16, display: 'flex', flexDirection: 'column', gap: 10, overflowY: 'auto' }}>
              <div style={{ display: 'flex', alignItems: 'baseline' }}>
                <span style={{ fontFamily: SG, fontWeight: 600, fontSize: 15, color: '#E8ECF2' }}>{factoryName}</span>
                <button type="button" data-testid="floor-modal-close" aria-label="Close" onClick={() => setExpanded(false)} style={{ marginLeft: 'auto', background: 'none', border: 'none', color: '#8A909A', cursor: 'pointer', fontSize: 18 }}>
                  ×
                </button>
              </div>
              {controls}
              <div style={{ fontSize: 11, color: '#8A909A' }}>
                {floorLabel(floor)} · {fv.machines} machines{band ? ` · ${formatHeight(band.zCm)}` : ''}
              </div>
              {sel ? <MachineCard item={sel} onClose={() => setSelected(null)} /> : <div style={{ fontSize: 11, color: '#5E646E' }}>Click a machine for its recipe, clock and somersloops.</div>}
              <FloorSummary fv={fv} />
              <Legend />
            </div>
          </div>
        </div>,
          document.body,
        )}
    </div>
  );
}
