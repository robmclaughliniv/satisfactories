// The graph down the left of a chain's lines (Rob, Dec 5: "like a git tree in GitKraken"). Each
// line row and each gap between rows draws its own slice of the graph, so lanes stay joined however
// tall a row gets (an opened row, a row of links). Layout comes from flowGraph.ts.
import type { CSSProperties, ReactNode } from 'react';
import { gapLanes, rowCell, type ChainGraph, type GraphLane } from './flowGraph';

/** Height of the node zone at the top of a row; the node sits in its middle. */
export const NODE_ZONE = 48;
const CY = NODE_ZONE / 2;
const X0 = 12;
const W = 12;
/** Where side lanes' horizontals meet the node's fan-in, left of the first side lane's curve. */
const EDGE = X0 + 11;
const NODE_R = 5;
const CURVE = 6;
const BG = '#0D0F13';

const laneX = (lane: number) => (lane === 0 ? X0 : EDGE + 2 + lane * W);
export const gutterWidth = (g: ChainGraph) => (g.width === 0 ? X0 * 2 + 4 : laneX(g.width) + 10);
export const laneId = (l: Pick<GraphLane, 'from' | 'item'>) => `${l.from}|${l.item}`;

/** How a lane or a row shows given what's highlighted: normal, lit up, or faded back. */
export type Emphasis = 'normal' | 'on' | 'dim';

export type GraphLook = {
  lane: (l: GraphLane) => Emphasis;
  row: (r: number) => Emphasis;
  onLaneHover: (l: GraphLane | null) => void;
  onLanePick: (l: GraphLane) => void;
  onNodePick: (r: number) => void;
};

const strokeW = (e: Emphasis) => (e === 'on' ? 3 : 2);
const opacity = (e: Emphasis) => (e === 'dim' ? 0.16 : e === 'on' ? 1 : 0.85);
const dash = (firm: boolean) => (firm ? undefined : '4 3');

/** A vertical run of a lane below the node zone (or through a gap), as a div so it stretches. */
function Run({ l, top, look, testId }: { l: GraphLane; top: number; look: GraphLook; testId?: string }) {
  const e = look.lane(l);
  const x = laneX(l.lane);
  return (
    <span
      data-testid={testId}
      data-lane={laneId(l)}
      onMouseEnter={() => look.onLaneHover(l)}
      onMouseLeave={() => look.onLaneHover(null)}
      onMouseOver={(ev) => ev.stopPropagation()}
      onClick={(ev) => {
        ev.stopPropagation();
        look.onLanePick(l);
      }}
      style={{ position: 'absolute', left: x - 5, width: 10, top, bottom: 0, cursor: 'pointer' }}
    >
      <span
        style={{
          position: 'absolute',
          left: 5 - strokeW(e) / 2,
          top: 0,
          bottom: 0,
          borderLeft: `${strokeW(e)}px ${l.firm ? 'solid' : 'dashed'} ${l.color}`,
          opacity: opacity(e),
          transition: 'opacity .12s',
        }}
      />
    </span>
  );
}

/** A path drawn with a dark halo (so crossings read as bridges) and a wide invisible hit stroke. */
function LanePath({ d, l, firm, look, halo }: { d: string; l: GraphLane; firm: boolean; look: GraphLook; halo?: boolean }) {
  const e = look.lane(l);
  return (
    <g
      data-lane={laneId(l)}
      onMouseEnter={() => look.onLaneHover(l)}
      onMouseLeave={() => look.onLaneHover(null)}
      onMouseOver={(ev) => ev.stopPropagation()}
      onClick={(ev) => {
        ev.stopPropagation();
        look.onLanePick(l);
      }}
      style={{ cursor: 'pointer' }}
    >
      {halo && <path d={d} fill="none" stroke={BG} strokeWidth={6} strokeLinecap="round" />}
      <path d={d} fill="none" stroke={l.color} strokeWidth={strokeW(e)} strokeDasharray={dash(firm)} strokeOpacity={opacity(e)} strokeLinecap="round" />
      <path d={d} fill="none" stroke="transparent" strokeWidth={10} style={{ pointerEvents: 'stroke' }} />
    </g>
  );
}

/** A small arrowhead with its tip at (x, y), pointing along (dx, dy). */
function Arrow({ x, y, dx, dy, color, e }: { x: number; y: number; dx: number; dy: number; color: string; e: Emphasis }) {
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const s = e === 'on' ? 6 : 5;
  const bx = x - ux * s;
  const by = y - uy * s;
  const px = -uy * s * 0.6;
  const py = ux * s * 0.6;
  return <polygon points={`${x},${y} ${bx + px},${by + py} ${bx - px},${by - py}`} fill={color} fillOpacity={opacity(e)} style={{ pointerEvents: 'none' }} />;
}

/** The graph's slice beside one line row: lanes passing, lanes coming in, the node, lanes leaving. */
export function GraphRowCell({ g, r, look }: { g: ChainGraph; r: number; look: GraphLook }) {
  const cell = rowCell(g, r);
  const w = gutterWidth(g);
  const parts: ReactNode[] = [];
  const runs: ReactNode[] = [];
  const edge = EDGE;

  for (const l of cell.through) {
    parts.push(<LanePath key={`t${laneId(l)}`} d={`M${laneX(l.lane)} 0V${NODE_ZONE}`} l={l} firm={l.firm} look={look} />);
    runs.push(<Run key={`tr${laneId(l)}`} l={l} top={NODE_ZONE} look={look} />);
  }

  // Into the node: the column from above, then side lanes, inner lanes higher up.
  const side = cell.arrive.filter((a) => a.lane.lane > 0).sort((a, b) => a.lane.lane - b.lane.lane);
  for (const a of cell.arrive.filter((a) => a.lane.lane === 0)) {
    const tip = CY - NODE_R - 1;
    parts.push(<LanePath key={`a0${laneId(a.lane)}`} d={`M${X0} 0V${tip - 3}`} l={a.lane} firm={a.firm} look={look} />);
    parts.push(<Arrow key={`ah0${laneId(a.lane)}`} x={X0} y={tip} dx={0} dy={1} color={a.lane.color} e={look.lane(a.lane)} />);
  }
  side.forEach((a, i) => {
    const l = a.lane;
    const x = laneX(l.lane);
    const y = Math.max(5, CY - 3 - 4 * (side.length - 1 - i));
    const ang = Math.atan2(y - CY, edge - X0);
    const tx = X0 + Math.cos(ang) * (NODE_R + 1);
    const ty = CY + Math.sin(ang) * (NODE_R + 1);
    const d = `M${x} 0V${y - CURVE}Q${x} ${y} ${x - CURVE} ${y}H${edge}L${tx + Math.cos(ang) * 4} ${ty + Math.sin(ang) * 4}`;
    if (a.continues) {
      parts.push(<LanePath key={`c${laneId(l)}`} d={`M${x} 0V${NODE_ZONE}`} l={l} firm={l.firm} look={look} />);
      runs.push(<Run key={`cr${laneId(l)}`} l={l} top={NODE_ZONE} look={look} />);
      parts.push(<LanePath key={`b${laneId(l)}`} d={`M${x} ${y - CURVE}Q${x} ${y} ${x - CURVE} ${y}H${edge}L${tx + Math.cos(ang) * 4} ${ty + Math.sin(ang) * 4}`} l={l} firm={a.firm} look={look} halo />);
    } else {
      parts.push(<LanePath key={`e${laneId(l)}`} d={d} l={l} firm={a.firm} look={look} halo />);
    }
    parts.push(<Arrow key={`ah${laneId(l)}`} x={tx} y={ty} dx={tx - edge} dy={ty - y} color={l.color} e={look.lane(l)} />);
  });

  // Out of the node: the column straight down, then side lanes, outer lanes higher up.
  const leaveSide = cell.leave.filter((l) => l.lane > 0).sort((a, b) => a.lane - b.lane);
  for (const l of cell.leave.filter((l) => l.lane === 0)) {
    parts.push(<LanePath key={`l0${laneId(l)}`} d={`M${X0} ${CY + NODE_R}V${NODE_ZONE}`} l={l} firm={l.firm} look={look} />);
    runs.push(<Run key={`lr0${laneId(l)}`} l={l} top={NODE_ZONE} look={look} />);
  }
  leaveSide.forEach((l, j) => {
    const x = laneX(l.lane);
    const y = Math.min(NODE_ZONE - CURVE - 1, CY + 3 + 4 * (leaveSide.length - 1 - j));
    const ang = Math.atan2(y - CY, edge - X0);
    const sx = X0 + Math.cos(ang) * NODE_R;
    const sy = CY + Math.sin(ang) * NODE_R;
    parts.push(<LanePath key={`d${laneId(l)}`} d={`M${sx} ${sy}L${edge} ${y}H${x - CURVE}Q${x} ${y} ${x} ${y + CURVE}V${NODE_ZONE}`} l={l} firm={l.firm} look={look} halo />);
    runs.push(<Run key={`dr${laneId(l)}`} l={l} top={NODE_ZONE} look={look} />);
  });

  const node = cell.node;
  const re = look.row(r);
  return (
    <div data-testid="flow-graph-cell" data-row={r} style={{ position: 'relative', width: w, flex: '0 0 auto', alignSelf: 'stretch' }}>
      {runs}
      <svg width={w} height={NODE_ZONE} style={{ position: 'absolute', left: 0, top: 0, overflow: 'visible' }}>
        {parts}
        <circle
          data-testid="flow-graph-node"
          cx={X0}
          cy={CY}
          r={re === 'on' ? NODE_R + 1.5 : NODE_R}
          fill={node ?? BG}
          fillOpacity={re === 'dim' ? 0.25 : 1}
          stroke={node ? '#0B0C10' : '#6B7280'}
          strokeWidth={node ? 2 : 1.5}
          style={{ cursor: 'pointer' }}
          onClick={(ev) => {
            ev.stopPropagation();
            look.onNodePick(r);
          }}
        >
          <title>Highlight this line and its links</title>
        </circle>
        {re === 'on' && <circle cx={X0} cy={CY} r={NODE_R + 4} fill="none" stroke={node ?? '#C2C8D2'} strokeWidth={1.2} strokeOpacity={0.7} style={{ pointerEvents: 'none' }} />}
      </svg>
    </div>
  );
}

/** The graph's slice beside a gap (a connector or a break): lanes passing straight through. */
export function GraphGapCell({ g, r, look, style }: { g: ChainGraph; r: number; look: GraphLook; style?: CSSProperties }) {
  return (
    <div data-testid="flow-graph-gap" style={{ position: 'relative', width: gutterWidth(g), flex: '0 0 auto', alignSelf: 'stretch', ...style }}>
      {gapLanes(g, r).map((l) => (
        <Run key={laneId(l)} l={l} top={0} look={look} />
      ))}
    </div>
  );
}
