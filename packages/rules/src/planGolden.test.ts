import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  checkPlanRows,
  migratePersisted,
  migrationReportRow,
  planCutoverDryRun,
  planRowsFromTables,
  v10ToDecisionsV1,
  type PlanDryRun,
  type WorldDecisions,
} from "@satisfactories/model";
import { dataset } from "@satisfactories/reference";
import {
  appRecipeLookup,
  classRecipeLookup,
  planConversionContext,
} from "./planContext";

/**
 * Phase 5.1b golden fixtures (design §5.5, §10): before anything writes plan rows, pin what the
 * cutover's dry run makes of the Northern Stretch sample and of envelopes saved by older builds.
 *
 * Fixtures live in `test/fixtures/plan-5.1b/`. `northern-stretch-v10.json` is the sample template
 * instantiated once, with its run-specific ids (world, vehicles) and timestamps fixed. The `old-*`
 * files are one small world as older builds saved it: unversioned, v6 (train route, before
 * stations), v8 (row destinations) and v9 (row sources).
 *
 * Goldens are in `__golden__/`. A change to the conversion that moves them is a real change to
 * what Rob's data would become: look at the diff, then update with `vitest -u`.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, "test/fixtures/plan-5.1b");
const goldens = path.join(fixtures, "__golden__");
const web = path.resolve(here, "../../../apps/web/src/data");
const appData = JSON.parse(
  readFileSync(path.join(web, "satisfactory-game-data.json"), "utf8"),
);
const v10Recipes = appRecipeLookup(appData.recipes);
const ctx = {
  conversion: planConversionContext(),
  parity: {
    v10Recipes,
    planRecipes: classRecipeLookup(dataset),
    itemClass: planConversionContext().itemClass,
  },
};

function load(name: string): WorldDecisions[] {
  const raw = JSON.parse(readFileSync(path.join(fixtures, name), "utf8"));
  const env = migratePersisted(raw, v10Recipes);
  if (!env) throw new Error(`${name} did not migrate to v10`);
  return v10ToDecisionsV1(env).worlds;
}

/**
 * Ids the v6 → v7 migration makes with `freshId` (`prefix_<time>_<n>`) change every run, also
 * inside ids built from them (`veh_<vehicle id>`). Number each one in order of first appearance
 * so the golden is stable.
 */
function stable(value: unknown): string {
  const seen = new Map<string, string>();
  const text = JSON.stringify(value, null, 2);
  return (
    text.replace(/_m[0-9a-z]{7}_[0-9a-z]+/g, (m) => {
      if (!seen.has(m)) seen.set(m, `_#${seen.size + 1}`);
      return seen.get(m)!;
    }) + "\n"
  );
}

/** What a reviewer needs to see change: statuses, counts, ids, folds, parity. */
function summary(run: PlanDryRun) {
  const target = run.world;
  const r = target.conversion?.report;
  return {
    ok: run.ok,
    world: {
      status: target.status,
      problems: target.problems,
      counts: r?.counts,
      ids: r && {
        total: r.ids.total,
        kept: r.ids.kept,
        folded: r.ids.folded,
        missing: r.ids.missing,
      },
      fractional_counts: r?.fractional_counts,
      unknown_names: r?.unknown_names,
      lines_needs_review: r?.lines_needs_review.map((l) => l.id),
      links_needs_review: r?.links_needs_review.map((l) => l.id),
      folded_transport: r?.folded_transport.map((f) => ({
        kind: f.kind,
        id: f.id,
        transport_rate: f.transport_rate,
        export_rate: f.export_rate,
      })),
      supply_medium_unset: r?.supply_medium_unset,
      pending: r?.pending,
      parity: target.parity && {
        blocking: target.parity.blocking,
        cells: target.parity.cells,
        deltas: target.parity.deltas,
      },
    },
    drafts: run.drafts.map((d) => ({
      id: d.id,
      status: d.status,
      problems: d.problems,
    })),
  };
}

const OLD = [
  "old-legacy-unversioned.json",
  "old-v6.json",
  "old-v8.json",
  "old-v9.json",
];

describe("5.1b golden: Northern Stretch", () => {
  const [d] = load("northern-stretch-v10.json");
  const run = planCutoverDryRun(d, ctx);

  it("passes the dry run with nameplate parity", () => {
    expect(run.ok).toBe(true);
    expect(run.world.status).toBe("ok");
    expect(run.world.parity?.blocking).toBe(false);
    expect(run.world.conversion?.report.ids.missing).toEqual([]);
  });

  it("matches the golden summary", async () => {
    await expect(stable(summary(run))).toMatchFileSnapshot(
      path.join(goldens, "northern-stretch.summary.json"),
    );
  });

  it("matches the golden plan rows", async () => {
    const rows = planRowsFromTables(run.world.conversion!.tables);
    expect(checkPlanRows(rows, d.world!.id)).toEqual([]);
    await expect(stable(rows)).toMatchFileSnapshot(
      path.join(goldens, "northern-stretch.rows.json"),
    );
  });

  it("is the same on a second run (deterministic)", () => {
    const again = planCutoverDryRun(load("northern-stretch-v10.json")[0], ctx);
    expect(stable(summary(again))).toBe(stable(summary(run)));
    expect(stable(again.world.conversion!.tables)).toBe(
      stable(run.world.conversion!.tables),
    );
  });

  it("records a report row that survives a JSON round trip", () => {
    const row = migrationReportRow(run, "2026-12-04T00:00:00.000Z");
    expect(JSON.parse(JSON.stringify(row))).toEqual(row);
  });
});

describe("5.1b golden: envelopes from older builds", () => {
  for (const name of OLD) {
    it(`${name}: migrates, passes the dry run, matches the golden`, async () => {
      const worlds = load(name);
      expect(worlds).toHaveLength(1);
      const run = planCutoverDryRun(worlds[0], ctx);
      expect(run.world.problems).toEqual([]);
      expect(run.ok).toBe(true);
      expect(run.world.parity?.blocking).toBe(false);
      const base = name.replace(/\.json$/, "");
      await expect(stable(summary(run))).toMatchFileSnapshot(
        path.join(goldens, `${base}.summary.json`),
      );
      await expect(
        stable(planRowsFromTables(run.world.conversion!.tables)),
      ).toMatchFileSnapshot(path.join(goldens, `${base}.rows.json`));
    });
  }
});
