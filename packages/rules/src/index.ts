/**
 * `@satisfactories/rules` v1 (Phase 2.3): pure, deterministic functions from snapshot rows +
 * reference data to derived-view pieces. Suggestions only: nothing here writes decisions.
 * No imports from apps/web, snapshot-store or the DOM.
 */
export { snapshotViewFromRows, type SnapshotView, type TransportView } from './view';
export {
  buildGraph,
  classifyBuildable,
  portRoleFromName,
  type BuildGraphOptions,
  type EndpointKind,
  type FlowMedium,
  type Graph,
  type GraphEdge,
  type GraphNode,
  type NodeKind,
} from './graph';
export { findManifolds, type EndpointPorts, type Manifold, type ManifoldMedium, type ManifoldSet } from './manifolds';
export { suggestLines, idleMachines, LINE_FLAGS, type LineFlag, type LineSuggestion } from './lines';
export { suggestLineLinks, type LinkSuggestion } from './links';
export { suggestTransportLinks, type TransportItemSource, type TransportMedium, type TransportSuggestion } from './transport';
export { machineRates, lineRates, POWER_CLOCK_EXPONENT, type LineRates, type MachineRates, type RateNote } from './rates';
export {
  detectFloors,
  floorOf,
  nearestFloor,
  TILE_CM,
  Z_BUCKET_CM,
  type DetectFloorsOptions,
  type Floor,
  type ManualFloorSettings,
} from './floors';
export {
  pointInPolygon,
  membersOfPolygon,
  bboxOf,
  gridIndex,
  queryBbox,
  MEMBER_CATEGORIES,
  type Bbox,
  type GridIndex,
  type MembershipOverrides,
  type Point,
} from './polygon';
export { derive, deriveFromView, summarize, type Derived, type DerivedSummary } from './derive';
export { stableHash, hashParts } from './hash';
export { formatReport } from './report';
export {
  worldBalance,
  machineFlowOf,
  emptyBalanceGroup,
  type BalanceGroup,
  type BalanceInput,
  type BalanceNote,
  type BalanceSource,
  type BalanceSourceKind,
  type ItemFlow,
  type MachineFlow,
  type WorldBalance,
} from './balance';
export { worldMembership, type MembershipFactory, type WorldMembership } from './membership';
export {
  diffSnapshots,
  changedFields,
  factoryChangeSummaries,
  MOVE_THRESHOLD_CM,
  RATE_EPSILON,
  RATE_DELTA_EPSILON,
  type FactoryChangeSummaryInput,
  type SummaryLine,
} from './diff';
export {
  reconcile,
  auditFingerprint,
  clusters,
  MATCH_JACCARD,
  MATCH_SURVIVOR_SHARE,
  SPLIT_SHARE,
  UNASSIGNED_CLUSTER_CM,
  UNASSIGNED_CATEGORIES,
  type ReconcileInput,
} from './reconcile';
export { planConversionContext, classRecipeLookup, appRecipeLookup } from './planContext';
