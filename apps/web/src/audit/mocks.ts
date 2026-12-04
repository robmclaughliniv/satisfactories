// Phase 3 track 1c: fixture `ReconcileResult` and `FactoryChangeSummary[]` for a world, so the
// tray, the overview and the import "What changed" step can be built and tested before track 2
// wires the worker. Deterministic: the same world and decisions give the same items. Items that
// act on lines use the world's real confirmed lines, so their one-tap actions work.
import type {
  AuditDetail,
  AuditItem,
  AuditItemType,
  FactoryChangeSummary,
  LineRow,
  LinkRow,
  PerMin,
  ReconcileResult,
} from '@satisfactories/model';
import { AUDIT_ITEM_TYPES } from '@satisfactories/model';

export type MockAuditInput = {
  worldId: string;
  factories: readonly { id: string; name: string }[];
  lines: readonly LineRow[];
  links: readonly LinkRow[];
};

const MOCK_KEY = 'Persistent_Level:PersistentLevel.';

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Items in tray order: type order, then factory, then fingerprint (as `reconcile` sorts them). */
export function sortAuditItems(items: AuditItem[]): AuditItem[] {
  const order = new Map(AUDIT_ITEM_TYPES.map((t, i) => [t, i]));
  return [...items].sort(
    (a, b) =>
      (order.get(a.type) ?? 99) - (order.get(b.type) ?? 99) ||
      (a.factory_id ?? '￿').localeCompare(b.factory_id ?? '￿') ||
      a.fingerprint.localeCompare(b.fingerprint),
  );
}

export function mockReconcileResult(input: MockAuditInput): ReconcileResult {
  const items: AuditItem[] = [];
  const push = (type: AuditItemType, factoryId: string | undefined, refs: string[], message: string, detail: AuditDetail) =>
    items.push({ fingerprint: `a_mock_${hash([type, factoryId ?? '', ...refs].join('\u0001')).toString(16)}`, world_id: input.worldId, factory_id: factoryId, type, refs, message, detail });

  const f = input.factories[0];
  if (f) {
    const confirmed = input.lines.filter((l) => l.factory_id === f.id && l.status === 'confirmed');
    const [l1, l2] = confirmed;
    const sameRecipe = l1 ? confirmed.filter((l) => l.recipe_short === l1.recipe_short) : [];
    const recipe = l1?.recipe_short ?? 'Recipe_IronPlate_C';

    if (l1 && l1.member_keys.length >= 2) {
      const half = Math.ceil(l1.member_keys.length / 2);
      const parts = [l1.member_keys.slice(0, half), l1.member_keys.slice(half)];
      push('line_split', f.id, [l1.id, ...parts.map((p) => p.join(','))], `${l1.name} now runs as 2 separate groups (${parts[0].length} + ${parts[1].length} machines)`, {
        kind: 'line_split',
        line_id: l1.id,
        recipe_short: l1.recipe_short,
        parts: parts.map((member_keys, i) => ({ suggestion_fingerprint: `l_mock_split_${i}`, member_keys })),
      });
    }
    if (sameRecipe.length >= 2) {
      const keys = [...sameRecipe[0].member_keys, ...sameRecipe[1].member_keys].sort();
      push('lines_merged', f.id, [recipe, ...keys], `${sameRecipe[0].name} and ${sameRecipe[1].name} now share one manifold (${keys.length} machines)`, {
        kind: 'lines_merged',
        suggestion_fingerprint: 'l_mock_merged',
        recipe_short: recipe,
        member_keys: keys,
        line_ids: [sameRecipe[0].id, sameRecipe[1].id],
      });
    }
    const empty = l2 ?? l1;
    if (empty) {
      push('line_empty', f.id, [empty.id], `${empty.name}: none of its machines are in this save any more`, {
        kind: 'line',
        line_id: empty.id,
        recipe_short: empty.recipe_short,
        member_keys: [],
      });
    }
    const newKeys = [0, 1, 2].map((i) => `${MOCK_KEY}Build_ConstructorMk1_C_mock${i}`);
    push('line_unmatched', f.id, [recipe, ...newKeys], `New line found: 3 machines on one manifold`, {
      kind: 'suggestion',
      suggestion_fingerprint: 'l_mock_new',
      recipe_short: recipe,
      member_keys: newKeys,
      same_recipe_line_ids: sameRecipe.map((l) => l.id),
    });
    if (l1 && l2) {
      push('link_unconfirmed', f.id, [`from:${l1.id}`, `to:${l2.id}`, 'Desc_IronIngot_C'], `${l1.name} feeds ${l2.name} with Iron Ingot by belt`, {
        kind: 'link',
        suggestion_fingerprint: 'k_mock_link',
        from_line_id: l1.id,
        to_line_id: l2.id,
        item_short: 'Desc_IronIngot_C',
        medium: 'belt',
      });
    }
    const confirmedLink = input.links.find((k) => k.status === 'confirmed' && k.from.kind === 'line' && k.to.kind === 'line');
    if (confirmedLink) {
      push('link_orphaned', f.id, [confirmedLink.id, 'line_empty'], `A confirmed link lost a line`, {
        kind: 'link',
        link_id: confirmedLink.id,
        from_line_id: confirmedLink.from.id,
        to_line_id: confirmedLink.to.id,
        item_short: confirmedLink.item_short,
        medium: confirmedLink.medium === 'pipe' ? 'pipe' : 'belt',
        reason: 'line_empty',
      });
    }
    // Phase 4.1: a train route from this factory to a station outside every factory, and a
    // confirmed drone link whose route is gone.
    const station = { kind: 'station' as const, id: `${MOCK_KEY}Build_TrainStation_C_mock` };
    push('transport_link_unconfirmed', f.id, [`from:factory:${f.id}`, `to:station:${station.id}`, 'Desc_Coal_C', 'train'], `This factory sends Coal to Mock Yard by train`, {
      kind: 'transport_link',
      suggestion_fingerprints: ['t_mock_train'],
      from: { kind: 'factory', id: f.id },
      to: station,
      from_name: 'This factory',
      to_name: 'Mock Yard',
      item_short: 'Desc_Coal_C',
      medium: 'train',
      terminal_keys: [`${MOCK_KEY}Build_TrainDockingStation_C_mock`],
      via_vehicle_key: `${MOCK_KEY}BP_Train_C_mock`,
      measured_rate: null,
    });
    push('transport_link_orphaned', f.id, ['lk_mock_drone', 'route_missing'], `This factory → Mock Yard (Motor by drone): no drone runs it in this save`, {
      kind: 'transport_link',
      link_id: 'lk_mock_drone',
      from: { kind: 'factory', id: f.id },
      to: station,
      from_name: 'This factory',
      to_name: 'Mock Yard',
      item_short: 'Desc_Motor_C',
      medium: 'drone',
      via_vehicle_key: null,
      reason: 'route_missing',
    });
    const gone = [`${MOCK_KEY}Build_SmelterMk1_C_gone0`];
    push('orphaned_override', f.id, ['membership', ...gone], `1 machine override points at a machine no longer in the save`, {
      kind: 'overrides',
      scope: 'membership',
      owner_id: f.id,
      machine_keys: gone,
    });
    const box = `${MOCK_KEY}Build_StorageContainerMk1_C_mock0`;
    push('ambiguous_storage', f.id, [box], `A storage container sits between two lines: pass-through or endpoint?`, {
      kind: 'storage',
      machine_key: box,
      from_line_ids: l1 ? [l1.id] : [],
      to_line_ids: l2 ? [l2.id] : [],
    });
    const loose = [`${MOCK_KEY}Build_AssemblerMk1_C_mock0`];
    push('unwired_machine', f.id, ['Recipe_IronPlateReinforced_C', ...loose], `1 × Reinforced Iron Plate with no belts or pipes connected`, {
      kind: 'machines',
      member_keys: loose,
      recipe_short: 'Recipe_IronPlateReinforced_C',
      center: { x: 20_000, y: -10_000 },
      byClass: { Build_AssemblerMk1_C: 1 },
    });
  }
  // Outside every factory: one suggested line and one 64 m cluster.
  const outA = [0, 1, 2, 3].map((i) => `${MOCK_KEY}Build_SmelterMk1_C_out${i}`);
  push('unassigned_machine', undefined, ['Recipe_IngotCopper_C', ...outA], `4 × Copper Ingot outside every factory`, {
    kind: 'machines',
    member_keys: outA,
    recipe_short: 'Recipe_IngotCopper_C',
    center: { x: -60_000, y: 40_000 },
    byClass: { Build_SmelterMk1_C: 4 },
  });
  const outB = [`${MOCK_KEY}Build_ConstructorMk1_C_out0`, `${MOCK_KEY}Build_MinerMk1_C_out0`];
  push('unassigned_machine', undefined, ['cluster', ...outB], `2 machines outside every factory (Constructor, Miner Mk.1)`, {
    kind: 'machines',
    member_keys: outB,
    recipe_short: null,
    center: { x: 90_000, y: -120_000 },
    byClass: { Build_ConstructorMk1_C: 1, Build_MinerMk1_C: 1 },
  });

  const byType = Object.fromEntries(AUDIT_ITEM_TYPES.map((t) => [t, 0])) as Record<AuditItemType, number>;
  for (const i of items) byType[i.type]++;
  return {
    lineMatches: Object.fromEntries(input.lines.map((l) => [l.id, l.status === 'confirmed' ? `l_mock_${l.id}` : null])),
    currentLineMembers: Object.fromEntries(input.lines.map((l) => [l.id, [...l.member_keys].sort()])),
    auditItems: sortAuditItems(items),
    stats: { lines: input.lines.length, matched: input.lines.length, unmatchedLines: 0, suggestions: 0, byType, dismissed: 0, ms: 0 },
  };
}

const pm = (n: number) => n as PerMin;

/** One summary per factory; every third factory is unchanged. */
export function mockChangeSummaries(input: MockAuditInput): FactoryChangeSummary[] {
  return input.factories.map((f, i): FactoryChangeSummary => {
    if (i % 3 === 2) {
      return { factory_id: f.id, added: {}, removed: {}, changed: { recipe: 0, clock: 0, boost: 0, transform: 0 }, item_rates: [], line_rates: [], unchanged: true };
    }
    const h = hash(f.id);
    const removed = 1 + (h % 4);
    const added = 1 + ((h >> 3) % 4);
    return {
      factory_id: f.id,
      added: { Build_AssemblerMk1_C: added },
      removed: { Build_ConstructorMk1_C: removed },
      changed: { recipe: (h >> 5) % 2, clock: (h >> 6) % 3, boost: 0, transform: (h >> 8) % 2 },
      item_rates: [
        { item_short: 'Desc_IronRod_C', before: pm(120), after: pm(120 - 30 * removed) },
        { item_short: 'Desc_IronPlateReinforced_C', before: pm(5), after: pm(5 + 5 * added) },
      ],
      line_rates: input.lines
        .filter((l) => l.factory_id === f.id && l.status === 'confirmed')
        .slice(0, 2)
        .map((l) => ({ line_id: l.id, name: l.name, rates: [{ item_short: 'Desc_IronPlate_C', before: pm(80), after: pm(60) }] })),
      unchanged: false,
    };
  });
}
