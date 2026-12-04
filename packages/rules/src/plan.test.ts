import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  formatPlanReport,
  instantiateTemplate,
  migratePersisted,
  PlanTablesSchema,
  planFromV10,
  planParity,
  WorldTemplateSchema,
  type World,
} from "@satisfactories/model";
import { dataset } from "@satisfactories/reference";
import {
  appRecipeLookup,
  classRecipeLookup,
  planConversionContext,
} from "./planContext";

const web = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../apps/web/src/data",
);
const appData = JSON.parse(
  readFileSync(path.join(web, "satisfactory-game-data.json"), "utf8"),
);
const v10Recipes = appRecipeLookup(appData.recipes);
const parityCtx = {
  v10Recipes,
  planRecipes: classRecipeLookup(dataset),
  itemClass: planConversionContext().itemClass,
};

function northernStretch(): World {
  const raw = JSON.parse(
    readFileSync(path.join(web, "templates/northern-stretch.json"), "utf8"),
  );
  return instantiateTemplate(WorldTemplateSchema.parse(raw), v10Recipes);
}

describe("5.1a shadow conversion on Northern Stretch", () => {
  const world = northernStretch();
  const { tables, report } = planFromV10(world, planConversionContext());
  const parity = planParity(world, tables, parityCtx);

  it("builds valid tables with every v10 id accounted for", () => {
    expect(() => PlanTablesSchema.parse(tables)).not.toThrow();
    expect(report.validation_errors).toEqual([]);
    expect(report.ids.missing).toEqual([]);
    expect(report.counts.lines).toBe(
      world.factories.flatMap((f) => f.sections.flatMap((s) => s.rows)).length,
    );
    expect(report.counts.factories).toBe(6);
  });

  it("resolves every recipe and item name", () => {
    expect(report.unknown_names).toEqual({ items: [], recipes: [] });
    expect(report.lines_needs_review).toEqual([]);
    expect(
      tables.planned_lines.every((l) => l.recipe_short.startsWith("Recipe_")),
    ).toBe(true);
    expect(
      tables.planned_links.every(
        (l) =>
          l.item_short.startsWith("Desc_") || l.item_short.startsWith("BP_"),
      ),
    ).toBe(true);
  });

  it("keeps nameplate parity, with only reference-switch differences", () => {
    expect(parity.blocking).toBe(false);
    expect(parity.v10_unknown_recipes).toEqual([]);
    for (const d of parity.deltas)
      expect(Object.keys(d.causes)).toEqual(["reference_switch"]);
  });

  it("formats a readable report", () => {
    const text = formatPlanReport(report, parity);
    expect(text).toContain("Northern Stretch");
    expect(text).toContain("Tables valid.");
    expect(text).not.toContain("BLOCKING");
  });
});

describe("5.1a on older envelopes (v8/v9 → v10, then the plan)", () => {
  const shell = (id: string, rows: object[]) => ({
    id,
    name: id,
    color: "#F5882E",
    status: "planned",
    tier: "Mini-factory",
    tagline: "",
    tags: [],
    cover: "",
    x: 10,
    y: 20,
    sections: [{ id: `${id}_s`, name: "Floor", rows }],
    localInputs: [{ id: `${id}_ore`, item: "Iron Ore", rate: 60, t: "Belt" }],
    importOrder: [],
    exportOrder: [],
    stationSeq: 0,
    baseline: "[]",
  });
  const envelope = (schemaVersion: number, rowsA: object[]) => ({
    schemaVersion,
    worlds: [
      {
        id: "w8",
        name: "Old world",
        factories: [shell("A", rowsA), shell("B", [])],
        routes: [
          {
            id: "r1",
            from: "A",
            to: "B",
            item: "Iron Ingot",
            rate: 60,
            t: "Belt",
          },
        ],
        stations: [],
        createdAt: "2020-01-01T00:00:00.000Z",
        updatedAt: "2020-01-01T00:00:00.000Z",
      },
    ],
    worldId: "w8",
    favItems: [],
    favFactories: [],
  });

  it("converts a v8 world whose rows still had destinations", () => {
    const v8 = envelope(8, [
      {
        id: "ingot",
        recipeId: "iron_ingot",
        count: 2,
        destinations: [{ kind: "export" }],
      },
    ]);
    const env = migratePersisted(v8, v10Recipes)!;
    const world = env.worlds[0];
    const { tables, report } = planFromV10(world, planConversionContext());
    expect(report.validation_errors).toEqual([]);
    expect(report.ids.missing).toEqual([]);
    // v8 → v10 turned the export destination into an allocation to B; D7 folds route r1 into it.
    const exportLink = tables.planned_links.find(
      (l) => l.origin === "v10_allocation",
    )!;
    expect(exportLink).toMatchObject({
      to: { kind: "factory", id: "B" },
      item_short: "Desc_IronIngot_C",
      rate: 60,
      medium: "belt",
    });
    expect(report.folded_transport.map((f) => f.id)).toEqual(["r1"]);
    expect(planParity(world, tables, parityCtx).blocking).toBe(false);
  });

  it("converts a v9 world whose rows claim a local input", () => {
    const v9 = envelope(9, [
      {
        id: "ingot",
        recipeId: "iron_ingot",
        count: 2,
        destinations: [{ kind: "export" }],
        sources: [{ kind: "local", localInputId: "A_ore", rate: 60 }],
      },
    ]);
    const world = migratePersisted(v9, v10Recipes)!.worlds[0];
    const { tables, report } = planFromV10(world, planConversionContext());
    expect(report.validation_errors).toEqual([]);
    expect(report.ids.missing).toEqual([]);
    expect(tables.planned_supply.find((p) => p.id === "A_ore")).toMatchObject({
      factory_id: "A",
      item_short: "Desc_OreIron_C",
      rate: 60,
      medium: "belt",
    });
    expect(
      tables.planned_links.find((l) => l.origin === "v10_claim"),
    ).toMatchObject({
      from: { kind: "supply", id: "A_ore" },
      to: { kind: "line", id: "ingot" },
      item_short: "Desc_OreIron_C",
      rate: 60,
    });
    expect(planParity(world, tables, parityCtx).blocking).toBe(false);
  });
});
