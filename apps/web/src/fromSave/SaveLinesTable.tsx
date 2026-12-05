// Rob, Dec 5: an imported factory's production lines in the original production lines view (the
// one a manual factory uses): categories, a table row per line with building, machines, rate and
// power, and an opened row with inputs → outputs and what the line feeds and is fed by. The data is
// the save's lines (`saveLineTable`); every change is the same decisions command the line cards use.
import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { getItem } from '@satisfactories/reference';
import { fmt } from '../data/gameData';
import { ItemSquare, MONO, SG } from '../components/bits';
import { machineDisplayName, recipeDisplayName } from '../map/layers/machinesData';
import { useActions } from '../state/store';
import { confirmPayload, type FactoryLineState } from './lineState';
import { ConfirmLineModal, LineDetail, LineTools, StorageRows, primaryBtn, smallBtn } from './LinesSection';
import { customLabel, saveLineTable, type SaveLineNames, type SaveLineRow } from './lineTable';
import type { FactorySaveData } from './FactoryFromSave';
import { flowLayout, type FlowChain, type FlowLink, type FlowStep } from './flowLayout';
import { chainGraph, drawnKey, type ChainGraph, type GraphLane } from './flowGraph';
import { GraphGapCell, GraphRowCell, NODE_ZONE, gutterWidth as gutterWidthOf, type Emphasis, type GraphLook } from './FlowGraphGutter';
import { focusRows, focusedLane, highlightFor, sameFocus, type GraphFocus } from './lineHighlight';
import type { FactoryLine, FactoryMachineRate, MemberMachine } from '@satisfactories/snapshot-store';
import { JUMP_TO_LINE_EVENT, clearLineJump, pendingLineJump } from './lineJump';

const names: SaveLineNames = {
  building: machineDisplayName,
  recipe: recipeDisplayName,
  item: (cls) => getItem(cls)?.displayName ?? cls,
};
const itemName = names.item;
const muted: CSSProperties = { fontSize: 11.5, color: '#5E646E', fontStyle: 'italic' };
/** Power in MW, at most one decimal so it fits the column ("300 MW", "1,933.2 MW"). */
const mw = (n: number) => `${n.toLocaleString('en-US', { maximumFractionDigits: 1 })} MW`;
const pct = (clock: number) => `${(clock * 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
const kindChip: Record<SaveLineRow['kind'], { label: string; title: string } | null> = {
  confirmed: null,
  suggested: { label: 'SUGGESTED', title: 'Found in your save, not confirmed yet' },
  unwired: { label: 'NO BELTS', title: 'Machines with this recipe that no belt or pipe connects' },
};

/** "at 100%", or "avg 87.5%" when the machines run at different clocks. */
function clockLabel(row: SaveLineRow): string | null {
  const { clocks } = row.totals;
  if (clocks.length === 0) return null;
  if (clocks.length === 1) return `at ${pct(clocks[0][0])}`;
  const n = clocks.reduce((a, [, c]) => a + c, 0);
  return `avg ${pct(clocks.reduce((a, [clock, c]) => a + clock * c, 0) / n)}`;
}

export { JUMP_TO_LINE_EVENT } from './lineJump';

export function SaveLinesTable({ data, factoryId, factoryName, accent }: { data: FactorySaveData; factoryId: string; factoryName: string; accent: string }) {
  const actions = useActions();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  /** Floor and chain accordions that are open (everything starts closed, Rob Dec 5). */
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [flash, setFlash] = useState<{ key: string; n: number } | null>(null);
  const [confirming, setConfirming] = useState<FactoryLine | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const state = data.lineState;
  const machines = data.view?.membership.machines;
  const table = useMemo(
    () => (state && machines ? saveLineTable({ state, lines: data.lines, rates: data.lines?.machineRates, machines, names }) : null),
    [state, machines, data.lines],
  );
  const layout = useMemo(() => (table ? flowLayout(table.categories.flatMap((c) => c.rows), data.floors, rowLabel) : null), [table, data.floors]);
  /** Each chain's graph (lanes of what feeds what), by chain key. */
  const graphs = useMemo(() => new Map(layout?.floors.flatMap((f) => f.chains.map((c) => [c.key, chainGraph(c)] as const)) ?? []), [layout]);
  // Rob, Dec 5: hover a line or a lane to light it up and fade the rest; click its dot or the lane to
  // keep it lit. The Floor viewer lights up the same machines.
  const [pinned, setPinned] = useState<GraphFocus | null>(null);
  const [hover, setHover] = useState<GraphFocus | null>(null);
  const focus = hover ?? pinned;
  const hoverTo = useCallback((f: GraphFocus | null) => setHover((p) => (f && sameFocus(p, f) ? p : f)), []);
  const pick = useCallback((f: GraphFocus) => setPinned((p) => (sameFocus(p, f) ? null : f)), []);
  useEffect(() => {
    if (!pinned) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setPinned(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pinned]);
  const { setHighlight } = data;
  useEffect(() => {
    if (!focus || !layout) return setHighlight(null);
    const floor = layout.floors.find((f) => f.chains.some((c) => c.key === focus.chain));
    const chain = floor?.chains.find((c) => c.key === focus.chain);
    const g = chain && graphs.get(chain.key);
    setHighlight(floor && chain && g ? highlightFor(chain, g, focus, floor.index, itemName, accent) : null);
  }, [focus, layout, graphs, setHighlight, accent]);
  useEffect(() => () => setHighlight(null), [setHighlight]);

  // Jump to a line: open its floor, chain and row, scroll it into view, flash it.
  const jumpTo = useCallback(
    (key: string) => {
      const at = layout?.locate[key];
      if (!at) return;
      setOpened((c) => ({ ...c, [at.floor]: true, [at.chain]: true }));
      setOpen((o) => ({ ...o, [key]: true }));
      setFlash((f) => ({ key, n: (f?.n ?? 0) + 1 }));
    },
    [layout],
  );
  // Rob, Dec 5: the resource detail panel (right sidebar) jumps here by row key. The table may
  // mount (or finish reading the save) after the jump was asked for, so take the pending one too.
  useEffect(() => {
    const take = () => {
      const key = pendingLineJump();
      if (!key || !layout) return; // still reading: try again once the layout is in
      clearLineJump(key);
      jumpTo(key);
    };
    take();
    window.addEventListener(JUMP_TO_LINE_EVENT, take);
    return () => window.removeEventListener(JUMP_TO_LINE_EVENT, take);
  }, [jumpTo, layout]);
  useEffect(() => {
    if (!flash) return;
    const el = document.querySelector(`[data-testid="save-line-row"][data-row-key="${CSS.escape(flash.key)}"]`);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const t = setTimeout(() => setFlash(null), 1800);
    return () => clearTimeout(t);
  }, [flash]);

  if (data.error) return <div style={{ fontSize: 11.5, color: '#E5604D' }}>Couldn't read the save: {data.error}</div>;
  if (data.linesError) return <div style={{ fontSize: 11.5, color: '#E5604D' }}>Couldn't work out lines: {data.linesError}</div>;
  if (!table || !layout || !state || !machines || !data.lines) return <div data-testid="save-lines-loading" style={muted}>Reading the save…</div>;

  const toggle = (k: string) => setOpened((c) => ({ ...c, [k]: !c[k] }));
  const allKeys = layout.floors.flatMap((f) => [f.key, ...f.chains.map((c) => c.key)]);
  const anyOpen = allKeys.some((k) => opened[k]);
  const multiFloor = layout.floors.length > 1;

  return (
    <div
      data-testid="save-lines-table"
      data-confirmed={table.confirmed}
      data-suggested={table.suggested}
      data-archived={state.archived.length}
      data-floors={layout.floors.length}
      data-floor-source={data.floors?.source ?? ''}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, marginBottom: 10 }}>
        <div data-testid="save-lines-summary" style={{ fontSize: 11, color: '#8A909A', flex: 1 }}>
          {multiFloor ? `${layout.floors.length} floors` : '1 floor'}, each in the order lines feed each other.
          {data.floors?.source === 'machines' && ' Floors are guessed from machine heights (no foundations under this outline).'}
          {table.suggested > 0 && (
            <span>
              {' '}
              {table.suggested} {table.suggested === 1 ? 'line' : 'lines'} found in your save but not confirmed yet (marked suggested).
            </span>
          )}
          {layout.floors.some((f) => f.chains.some((c) => c.linked)) && (
            <span> Hover a line or a lane in the graph to light it up; click its dot or the lane to keep it lit.</span>
          )}
          {table.linksToReview > 0 && (
            <span style={{ color: '#F5D25B' }}>
              {' '}
              {table.linksToReview} {table.linksToReview === 1 ? 'link' : 'links'} between lines to review.
            </span>
          )}
        </div>
        {allKeys.length > 0 && (
          <button
            type="button"
            data-testid="save-lines-collapse-all"
            style={smallBtn}
            onClick={() => setOpened(anyOpen ? {} : Object.fromEntries(allKeys.map((k) => [k, true])))}
          >
            {anyOpen ? 'Collapse all' : 'Expand all'}
          </button>
        )}
      </div>
      {layout.floors.length === 0 && <div style={muted}>No production machines with a recipe here.</div>}
      {layout.floors.map((floor) => {
        const floorOpen = !!opened[floor.key];
        return (
          <section
            key={floor.key}
            data-testid="save-line-floor"
            data-floor={floor.key}
            data-label={floor.label}
            style={{ marginBottom: 14, border: '1px solid #1C2027', borderRadius: 11, overflow: 'hidden', background: '#0F1116' }}
          >
            <AccordionHeader
              testId="save-line-floor-toggle"
              open={floorOpen}
              onToggle={() => toggle(floor.key)}
              title={floor.label}
              big
              accent={accent}
              meta={`${floor.lines} ${floor.lines === 1 ? 'line' : 'lines'} · ${floor.machines} machines`}
              power={floor.powerMW}
            />
            {floorOpen && (
              <div style={{ padding: '10px 10px 2px' }}>
                {floor.chains.map((chain) => (
                  <ChainBlock
                    key={chain.key}
                    chain={chain}
                    open={!!opened[chain.key]}
                    onToggle={() => toggle(chain.key)}
                    accent={accent}
                    graph={graphs.get(chain.key)!}
                    focus={focus}
                    onHover={hoverTo}
                    onPick={pick}
                    renderRow={(step, laneColor) => (
                      <LineRow
                        key={step.row.key}
                        step={step}
                        state={state}
                        data={data}
                        accent={accent}
                        expanded={!!open[step.row.key]}
                        flash={flash?.key === step.row.key}
                        laneColor={laneColor}
                        onToggle={() => setOpen((o) => ({ ...o, [step.row.key]: !o[step.row.key] }))}
                        onConfirm={setConfirming}
                        onJump={jumpTo}
                        floorLabel={(i) => (i === null ? 'No floor' : (layout.floors.find((f) => f.index === i)?.label ?? `Floor ${i + 1}`))}
                        actions={actions}
                      />
                    )}
                  />
                ))}
              </div>
            )}
          </section>
        );
      })}

      <StorageRows state={state} actions={actions} />

      {state.archived.length > 0 && (
        <>
          <button type="button" data-testid="archived-toggle" style={{ ...smallBtn, marginTop: 10 }} onClick={() => setShowArchived((x) => !x)}>
            {showArchived ? 'Hide archived' : `Archived lines ${state.archived.length}`}
          </button>
          {showArchived && (
            <div data-testid="archived-lines" style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 5, fontSize: 11.5 }}>
              {state.archived.map((v) => (
                <div key={v.line.id} style={{ color: '#8A909A', padding: '4px 0' }}>
                  {v.line.name} <span style={{ fontSize: 10.5, color: '#5E646E' }}>{recipeDisplayName(v.line.recipe_short) ?? v.line.recipe_short}</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {confirming && (
        <ConfirmLineModal
          suggestion={confirming}
          factoryName={factoryName}
          onClose={() => setConfirming(null)}
          onConfirm={(name, section) => {
            void actions.confirmLine(confirmPayload(factoryId, confirming, name, section));
            setConfirming(null);
          }}
        />
      )}
    </div>
  );
}

/** A floor's or a chain's clickable header. */
function AccordionHeader({
  testId,
  open,
  onToggle,
  title,
  meta,
  power,
  accent,
  big,
}: {
  testId: string;
  open: boolean;
  onToggle: () => void;
  title: string;
  meta: string;
  power: number;
  accent: string;
  big?: boolean;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-expanded={open}
      onClick={onToggle}
      style={{
        all: 'unset',
        boxSizing: 'border-box',
        width: '100%',
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        cursor: 'pointer',
        padding: big ? '11px 14px' : '8px 12px',
        background: big ? '#13151B' : '#111319',
        borderBottom: open ? '1px solid #1C2027' : 'none',
      }}
    >
      <span style={{ width: 12, color: '#6B7280', fontSize: 11, display: 'inline-block', transition: 'transform .12s', transform: `rotate(${open ? 90 : 0}deg)` }}>▸</span>
      {big && <span style={{ width: 3, height: 15, borderRadius: 2, background: accent }}></span>}
      <span
        style={{
          fontFamily: SG,
          fontWeight: 600,
          fontSize: big ? 13.5 : 12.5,
          color: big ? '#E7E9ED' : '#C2C8D2',
          flex: 1,
          minWidth: 0,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {title}
      </span>
      <span style={{ fontSize: 10, fontWeight: 600, padding: '2px 8px', borderRadius: 5, color: '#8A909A', background: '#15171D', border: '1px solid #262B34', whiteSpace: 'nowrap' }}>{meta}</span>
      <span data-m-colhide="" style={{ fontSize: 11, color: '#6B7280', fontFamily: MONO, whiteSpace: 'nowrap' }}>{mw(power)}</span>
    </button>
  );
}

const colHead: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  padding: '7px 14px',
  fontSize: 10,
  letterSpacing: '.05em',
  textTransform: 'uppercase',
  color: '#5E646E',
  borderBottom: '1px solid #181B21',
};

/** The color of the lane that draws a feed into this line, or null when the graph doesn't draw it. */
export type LaneColorOf = (k: FlowLink) => string | null;

/**
 * One chain: lines in feed order, with the graph down the left (every feed between its lines as a
 * resource lane) and, where a line feeds the one right under it, what it passes down and at what rate.
 */
function ChainBlock({
  chain,
  graph,
  focus,
  onHover,
  onPick,
  open,
  onToggle,
  accent,
  renderRow,
}: {
  chain: FlowChain;
  graph: ChainGraph;
  focus: GraphFocus | null;
  onHover: (f: GraphFocus | null) => void;
  onPick: (f: GraphFocus) => void;
  open: boolean;
  onToggle: () => void;
  accent: string;
  renderRow: (step: FlowStep, laneColor: LaneColorOf) => ReactNode;
}) {
  const drawGraph = chain.linked && graph.lanes.length > 0;
  const mine = focus?.chain === chain.key ? focus : null;
  const lit = useMemo(() => focusRows(chain, graph, mine), [chain, graph, mine]);
  const lane = focusedLane(graph, mine);
  const look: GraphLook = {
    lane: (l: GraphLane): Emphasis => {
      if (!mine) return 'normal';
      if (lane) return l === lane ? 'on' : 'dim';
      return lit.main.includes(l.from) || l.consumers.some((c) => lit.main.includes(c.row)) ? 'on' : 'dim';
    },
    row: (r: number): Emphasis => (!mine ? 'normal' : lit.main.includes(r) ? 'on' : lit.linked.has(r) ? 'normal' : 'dim'),
    onLaneHover: (l) => onHover(l ? { kind: 'lane', chain: chain.key, from: l.from, item: l.item } : null),
    onLanePick: (l) => onPick({ kind: 'lane', chain: chain.key, from: l.from, item: l.item }),
    onNodePick: (r) => onPick({ kind: 'row', chain: chain.key, key: chain.steps[r].row.key }),
  };
  const laneColorFor = (step: FlowStep): LaneColorOf => (k) => (graph.drawn.has(drawnKey(k.otherKey, step.row.key, k.item_short)) ? (graph.colorOf[k.item_short] ?? null) : null);
  const rowFade = (r: number) => (look.row(r) === 'dim' ? 0.4 : 1);
  return (
    <div
      data-testid="save-line-chain"
      data-chain={chain.key}
      data-linked={chain.linked ? 'true' : 'false'}
      data-lanes={drawGraph ? graph.width : undefined}
      style={{ marginBottom: 10, border: '1px solid #1A1E25', borderRadius: 9, overflow: 'hidden', background: '#0D0F13' }}
    >
      <AccordionHeader
        testId="save-line-chain-toggle"
        open={open}
        onToggle={onToggle}
        title={chain.title}
        accent={accent}
        meta={`${chain.steps.length} ${chain.steps.length === 1 ? 'line' : 'lines'} · ${chain.machines} machines`}
        power={chain.powerMW}
      />
      {open && (
        <>
          <div style={{ display: 'flex' }}>
            {drawGraph && <span style={{ width: gutterWidthOf(graph), flex: '0 0 auto', borderBottom: '1px solid #181B21' }}></span>}
            <div style={{ ...colHead, flex: 1, minWidth: 0 }}>
              <span style={{ width: 18 }}></span>
              <span style={{ flex: 1, minWidth: 70 }}>Production line</span>
              <span data-m-colhide="" style={{ width: 82 }}>Building</span>
              <span style={{ width: 58, textAlign: 'center' }}>Machines</span>
              <span style={{ width: 86, textAlign: 'right' }}>Rate</span>
              <span data-m-colhide="" style={{ width: 66, textAlign: 'right' }}>Power</span>
            </div>
          </div>
          {mine && pinnedNote(chain, graph, mine, () => onPick(mine))}
          <div data-testid="flow-graph" onMouseLeave={() => onHover(null)}>
            {chain.steps.map((step, i) => {
              const fromAbove = step.inputs.filter((k) => k.place === 'above' && k.status !== 'rejected');
              const newRun = chain.linked && i > 0 && fromAbove.length === 0;
              const laneColor = laneColorFor(step);
              return (
                <div key={step.row.key}>
                  {fromAbove.length > 0 && (
                    <div style={{ display: 'flex', opacity: Math.max(rowFade(i - 1), rowFade(i)), transition: 'opacity .12s' }}>
                      {drawGraph && <GraphGapCell g={graph} r={i - 1} look={look} />}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <Connector links={fromAbove} laneColor={laneColor} />
                      </div>
                    </div>
                  )}
                  {newRun && (
                    <div style={{ display: 'flex' }}>
                      {drawGraph && <GraphGapCell g={graph} r={i - 1} look={look} />}
                      <div data-testid="save-line-run-break" style={{ flex: 1, height: 6, background: '#0A0B0E', borderTop: '1px solid #15181E' }}></div>
                    </div>
                  )}
                  <div
                    style={{ display: 'flex' }}
                    onMouseOver={drawGraph ? () => onHover({ kind: 'row', chain: chain.key, key: step.row.key }) : undefined}
                  >
                    {drawGraph && <GraphRowCell g={graph} r={i} look={look} />}
                    <div style={{ flex: 1, minWidth: 0, opacity: rowFade(i), transition: 'opacity .12s' }}>{renderRow(step, laneColor)}</div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

/** "Iron Ingot lane lit · Clear": what's kept lit in this chain, with a way to let it go. */
function pinnedNote(chain: FlowChain, graph: ChainGraph, f: GraphFocus, onClear: () => void) {
  const lane = focusedLane(graph, f);
  const step = lane ? chain.steps[lane.from] : chain.steps.find((s) => s.row.key === (f as { key?: string }).key);
  if (!step) return null;
  return (
    <div data-testid="flow-graph-focus" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 14px', fontSize: 10.5, color: '#8A909A', background: '#111319', borderBottom: '1px solid #181B21' }}>
      <span style={{ width: 8, height: 8, borderRadius: 4, background: lane?.color ?? graph.nodeColor[chain.steps.indexOf(step)] ?? '#8A909A' }}></span>
      <span style={{ color: '#C2C8D2' }}>{lane ? `${itemName(lane.item)} from ${step.row.name}` : step.row.name}</span>
      <span>{lane ? `feeds ${lane.consumers.length} ${lane.consumers.length === 1 ? 'line' : 'lines'}` : 'and the lines it links to'}</span>
      <button type="button" data-testid="flow-graph-clear" style={{ ...smallBtn, marginLeft: 'auto', padding: '1px 8px' }} onClick={onClear}>
        Clear
      </button>
    </div>
  );
}

/** The line above feeds the line below: what it passes down, in its lane's color. */
function Connector({ links, laneColor }: { links: FlowLink[]; laneColor: LaneColorOf }) {
  return (
    <div data-testid="save-line-connector" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '0 14px', minHeight: 24 }}>
      <span style={{ width: 18 }}></span>
      <span style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 10.5, color: '#8A909A' }}>
        {links.map((k) => (
          <span key={k.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <LaneSwatch color={laneColor(k)} />
            <ItemSquare item={itemName(k.item_short)} size={14} radius={3} fontSize={6} />
            <span style={{ color: '#C2C8D2' }}>{itemName(k.item_short)}</span>
            {k.rate !== null && k.rate > 0 && <span style={{ fontFamily: MONO, color: '#9097A1' }}>{fmt(k.rate)}/m</span>}
            <span style={{ color: '#5E646E' }}>by {k.medium === 'mixed' ? 'belt and pipe' : k.medium}</span>
          </span>
        ))}
      </span>
    </div>
  );
}

/** A short bar in a lane's color, so a label can be matched to its lane. */
function LaneSwatch({ color }: { color: string | null }) {
  if (!color) return null;
  return <span data-testid="lane-swatch" style={{ width: 10, height: 3, borderRadius: 2, background: color, flex: '0 0 auto' }}></span>;
}


/** A line's name for chain titles: its main product, else its recipe. */
function rowLabel(row: SaveLineRow): string {
  return row.primary ? itemName(row.primary) : row.recipeName;
}

function LineRow({
  step,
  state,
  data,
  accent,
  expanded,
  flash,
  laneColor,
  onToggle,
  onConfirm,
  onJump,
  floorLabel,
  actions,
}: {
  step: FlowStep;
  state: FactoryLineState;
  data: FactorySaveData;
  accent: string;
  expanded: boolean;
  flash: boolean;
  laneColor: LaneColorOf;
  onToggle: () => void;
  onConfirm: (s: FactoryLine) => void;
  onJump: (key: string) => void;
  floorLabel: (index: number | null) => string;
  actions: ReturnType<typeof useActions>;
}) {
  const row = step.row;
  // Fed from somewhere other than the line right above: shown as links under the row.
  const injected = step.inputs.filter((k) => k.place !== 'above' && k.status !== 'rejected');
  const where = (k: FlowLink) => (k.place === 'other-floor' ? floorLabel(k.floor) : k.place === 'floor' ? 'another chain' : 'this chain');
  const own = row.view ? customLabel(row.view.line.section_label, [row.recipeName, row.suggestion?.recipe_name, recipeDisplayName(row.recipe_short)]) : null;
  const prim = row.primary;
  const rate = prim ? (row.totals.products.find(([i]) => i === prim)?.[1] ?? 0) : 0;
  const chip = kindChip[row.kind];
  const clock = clockLabel(row);
  const toReview = [...row.fedBy, ...row.feeds].filter((c) => c.status === 'suggested').length;
  const machines = data.view?.membership.machines ?? {};
  const rates = data.lines?.machineRates;
  const splitting = data.split?.lineId === row.key;
  return (
    <div
      data-testid="save-line-row"
      data-kind={row.kind}
      data-line-id={row.view ? row.key : ''}
      data-row-key={row.key}
      data-count={row.keys.length}
      data-flash={flash ? 'true' : undefined}
      style={{
        borderBottom: '1px solid #15181E',
        transition: 'background-color .6s',
        background: flash ? '#2A2010' : undefined,
        ...(splitting ? { boxShadow: 'inset 2px 0 0 #F5882E' } : flash ? { boxShadow: `inset 2px 0 0 ${accent}` } : {}),
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 14px', minHeight: NODE_ZONE, boxSizing: 'border-box', opacity: row.kind === 'confirmed' ? 1 : 0.82 }}>
        <span
          onClick={onToggle}
          style={{ width: 18, textAlign: 'center', cursor: 'pointer', color: '#5E646E', fontSize: 11, display: 'inline-block', transition: 'transform .12s', transform: `rotate(${expanded ? 90 : 0}deg)` }}
        >
          ▸
        </span>
        <button
          type="button"
          data-testid="save-line-toggle"
          aria-expanded={expanded}
          onClick={onToggle}
          title={expanded ? 'Collapse details' : 'Expand details'}
          style={{
            all: 'unset',
            flex: 1,
            minWidth: 70,
            display: 'flex',
            alignItems: 'center',
            gap: 9,
            cursor: 'pointer',
            borderRadius: 6,
            padding: '3px 6px',
            margin: '-3px -6px',
            background: expanded ? '#12141A' : 'transparent',
          }}
        >
          <ItemSquare item={prim ? itemName(prim) : row.recipeName} size={24} radius={6} fontSize={9} />
          <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
            <span data-testid="save-line-name" style={{ fontWeight: 500, fontSize: 12.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {row.name}
            </span>
            {(row.name !== row.recipeName || row.notes.length > 0) && (
              <span data-testid="save-line-notes" style={{ fontSize: 10, color: '#6B7280', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {row.name !== row.recipeName && row.recipeName}
                {row.notes.map((n, i) => (
                  <span key={n.text} style={{ color: n.tone === 'warn' ? '#F5D25B' : '#B48CF0' }}>
                    {(i > 0 || row.name !== row.recipeName) && ' · '}
                    {n.text}
                  </span>
                ))}
              </span>
            )}
          </span>
          {chip && (
            <span title={chip.title} style={{ fontSize: 9, fontWeight: 600, letterSpacing: '.04em', color: '#5BA8F5', border: '1px solid #24405E', background: '#111A24', borderRadius: 4, padding: '1px 5px', flex: '0 0 auto' }}>
              {chip.label}
            </span>
          )}
          {own && (
            <span title="Your section label" style={{ fontSize: 9, fontWeight: 600, color: '#B48CF0', border: '1px solid #3A2C55', background: '#17121F', borderRadius: 4, padding: '1px 5px', flex: '0 0 auto' }}>
              {own}
            </span>
          )}
          {toReview > 0 && (
            <span title="Links to confirm or reject" style={{ fontSize: 9, fontWeight: 600, color: '#F5D25B', border: '1px solid #4A4020', background: '#1E1A10', borderRadius: 4, padding: '1px 5px', flex: '0 0 auto' }}>
              {toReview} {toReview === 1 ? 'LINK' : 'LINKS'}
            </span>
          )}
        </button>
        <span data-m-colhide="" style={{ width: 82, fontSize: 11.5, color: '#9097A1', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={row.building}>
          {row.building}
        </span>
        <span data-testid="save-line-count" style={{ width: 58, textAlign: 'center', fontFamily: MONO, fontSize: 12, color: '#E7E9ED' }}>
          {row.keys.length}
        </span>
        <span style={{ width: 86, textAlign: 'right', fontFamily: MONO, fontSize: 12, color: '#5BCB86' }}>
          <span data-testid="save-line-rate">{prim ? `+${fmt(rate)}/m` : '—'}</span>
          {clock && <span className="production-line-efficiency">{clock}</span>}
        </span>
        <span data-m-colhide="" style={{ width: 66, textAlign: 'right', fontFamily: MONO, fontSize: 11.5, color: '#F5A95B', whiteSpace: 'nowrap' }}>
          {mw(row.totals.powerMW)}
        </span>
      </div>
      {injected.length > 0 && (
        <div data-testid="save-line-injected" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', padding: '0 14px 8px 70px', marginTop: -3, fontSize: 10.5, color: '#6B7280' }}>
          <span>Also fed</span>
          {injected.map((k) => (
            <LineLink key={k.key} onJump={onJump} target={k.otherKey} title={`Go to ${k.other} (${where(k)})`} lane={laneColor(k)}>
              <LaneSwatch color={laneColor(k)} />
              <ItemSquare item={itemName(k.item_short)} size={13} radius={3} fontSize={6} />
              {itemName(k.item_short)}
              {k.rate !== null && k.rate > 0 && <span style={{ fontFamily: MONO, color: '#9097A1' }}>{fmt(k.rate)}/m</span>}
              <span style={{ color: '#6B7280' }}>
                from {k.other}
                {k.place === 'other-floor' ? ` · ${floorLabel(k.floor)}` : k.place === 'chain' ? ' ↑' : ''}
              </span>
            </LineLink>
          ))}
        </div>
      )}
      {expanded && (
        <div data-testid="save-line-detail" style={{ padding: '10px 16px 14px 42px', background: '#0B0C10', borderTop: '1px solid #15181E' }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 14, flexWrap: 'wrap', marginBottom: 14 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 9, letterSpacing: '.06em', textTransform: 'uppercase', color: '#5E646E' }}>Inputs</span>
              {row.totals.ingredients.map(([item, r]) => (
                <div key={item} style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                  <ItemSquare item={itemName(item)} />
                  <span style={{ fontSize: 11.5, color: '#C2C8D2' }}>{itemName(item)}</span>
                  <span style={{ fontFamily: MONO, fontSize: 11, color: '#E5604D' }}>{fmt(r)}/m</span>
                </div>
              ))}
              {row.totals.ingredients.length === 0 && <span style={{ fontSize: 11, color: '#5E646E' }}>{rates ? 'Raw / none' : 'Rates not loaded'}</span>}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, color: '#4B515B', paddingTop: 14 }}>
              <span style={{ fontFamily: MONO, fontSize: 10, color: '#6B7280' }}>
                {row.keys.length}× {row.building}
              </span>
              <span style={{ fontSize: 18, color: accent }}>→</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 9, letterSpacing: '.06em', textTransform: 'uppercase', color: '#5E646E' }}>Outputs</span>
              {row.totals.products.map(([item, r]) => (
                <div key={item} style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                  <ItemSquare item={itemName(item)} />
                  <span style={{ fontSize: 11.5, color: '#C2C8D2' }}>{itemName(item)}</span>
                  <span style={{ fontFamily: MONO, fontSize: 11, color: '#5BCB86' }}>{fmt(r)}/m</span>
                </div>
              ))}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 20, flexWrap: 'wrap', borderTop: '1px solid #15181E', paddingTop: 12, marginBottom: 12 }}>
            <div className="line-connections">
              <Connections title="Fed by" list={step.inputs} empty="No belts or pipes from another line here." actions={actions} onJump={onJump} floorLabel={floorLabel} />
              <Connections title="Feeds" list={step.outputs} empty="No belts or pipes to another line here." actions={actions} onJump={onJump} floorLabel={floorLabel} />
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, borderTop: '1px solid #15181E', paddingTop: 12 }}>
            {row.view && (
              <LineTools v={row.view} state={state} machines={machines} actions={actions} split={data.split} onSplit={data.setSplit} />
            )}
            {row.kind === 'suggested' && row.suggestion && (
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                <button type="button" data-testid="save-line-confirm" style={primaryBtn} onClick={() => onConfirm(row.suggestion!)}>
                  Confirm line
                </button>
                <span style={{ fontSize: 10.5, color: '#8A909A' }}>Confirm it to rename, split or merge it and to confirm its links.</span>
              </div>
            )}
            {row.kind === 'unwired' && <span style={{ fontSize: 10.5, color: '#8A909A' }}>No belt or pipe connects these machines, so they aren't a line yet.</span>}
            {row.view && row.view.current.length > 0 && (
              <details data-testid="save-line-machines">
                <summary style={{ fontSize: 10.5, color: '#8A909A', cursor: 'pointer' }}>Machines and clocks</summary>
                <div style={{ marginTop: 6 }}>
                  <LineDetailLite row={row} machines={machines} rates={rates} />
                </div>
              </details>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function LineDetailLite({ row, machines, rates }: { row: SaveLineRow; machines: Record<string, MemberMachine>; rates: Record<string, FactoryMachineRate> | undefined }) {
  if (!row.view) return null;
  return <LineDetail v={row.view} totals={row.totals} rates={rates} machines={machines} />;
}

function Connections({
  title,
  list,
  empty,
  actions,
  onJump,
  floorLabel,
}: {
  title: string;
  list: FlowLink[];
  empty: string;
  actions: ReturnType<typeof useActions>;
  onJump: (key: string) => void;
  floorLabel: (index: number | null) => string;
}) {
  return (
    <div className="line-connection-column">
      <div className="line-connection-heading">{title}</div>
      {list.map((c) => {
        const k = c.link;
        const payload = k
          ? { link_id: k.link_id, suggestion_fingerprint: k.suggestion?.fingerprint ?? k.key, from_line: k.from.line.id, to_line: k.to.line.id, item_short: k.item_short, medium: k.medium }
          : null;
        return (
          <div key={`${c.key}:${c.other}`} className="line-allocation" data-testid="line-link" data-status={c.status} data-key={c.key}>
            <span style={{ color: c.status === 'rejected' ? '#5E646E' : undefined }}>
              <LineLink onJump={onJump} target={c.otherKey} title={`Go to ${c.other}`} plain>
                {c.other}
                {c.place === 'other-floor' && <span style={{ color: '#6B7280', fontSize: 10.5 }}> · {floorLabel(c.floor)}</span>}
              </LineLink>
              <small>
                {itemName(c.item_short)} by {c.medium === 'mixed' ? 'belt and pipe' : c.medium}
                {c.status === 'unconfirmed' && ' · confirm both lines to link them'}
              </small>
            </span>
            {c.rate !== null && c.rate > 0 && <span style={{ fontFamily: MONO, color: '#9097A1' }}>{fmt(c.rate)}/m</span>}
            {payload && c.status !== 'confirmed' && (
              <button type="button" data-testid="link-confirm" style={c.status === 'suggested' ? primaryBtn : smallBtn} onClick={() => void actions.confirmLink(payload)}>
                Confirm
              </button>
            )}
            {payload && c.status !== 'rejected' && (
              <button type="button" data-testid="link-reject" style={smallBtn} onClick={() => void actions.rejectLink(payload)}>
                Reject
              </button>
            )}
            {c.status === 'confirmed' && <span style={{ fontSize: 10, color: '#5BCB86' }}>Confirmed</span>}
            {c.status === 'rejected' && <span style={{ fontSize: 10, color: '#5E646E' }}>Rejected</span>}
          </div>
        );
      })}
      {list.length === 0 && <span style={{ color: '#8A939F', fontSize: 11 }}>{empty}</span>}
    </div>
  );
}

/** A link to another line: opens its floor and chain and scrolls to it. */
function LineLink({ target, onJump, title, plain, lane, children }: { target: string; onJump: (key: string) => void; title: string; plain?: boolean; lane?: string | null; children: ReactNode }) {
  return (
    <button
      type="button"
      data-testid="line-jump"
      data-target={target}
      title={title}
      onClick={(e) => {
        e.stopPropagation();
        onJump(target);
      }}
      style={
        plain
          ? { all: 'unset', cursor: 'pointer', color: '#7CB6F5', textDecoration: 'underline', textDecorationColor: '#2D4A6B', textUnderlineOffset: 3 }
          : {
              all: 'unset',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '2px 7px',
              borderRadius: 5,
              border: `1px solid ${lane ? `${lane}66` : '#24405E'}`,
              background: '#101824',
              color: '#C2C8D2',
            }
      }
    >
      {children}
    </button>
  );
}
