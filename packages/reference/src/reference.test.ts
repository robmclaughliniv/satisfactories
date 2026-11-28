import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  classToLegacyName,
  dataset,
  fromDocs,
  getBuilding,
  getItem,
  getRecipe,
  joinClassNames,
  legacyNameMap,
  legacyNameToClass,
  LegacyNameMapSchema,
  ReferenceDatasetSchema,
  shortClass,
} from './index';

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(pkg, '../..');
const readJson = (p: string) => JSON.parse(readFileSync(p, 'utf8'));

describe('dataset', () => {
  it('validates against the Zod schema', () => {
    expect(() => ReferenceDatasetSchema.parse(dataset)).not.toThrow();
    expect(() => LegacyNameMapSchema.parse(legacyNameMap)).not.toThrow();
  });

  it('has referential integrity', () => {
    const broken: string[] = [];
    for (const r of Object.values(dataset.recipes)) {
      for (const b of r.producedIn) if (!dataset.buildings[b]) broken.push(`${r.className} producedIn ${b}`);
      for (const a of [...r.ingredients, ...r.products]) if (!dataset.items[a.item]) broken.push(`${r.className} item ${a.item}`);
    }
    for (const res of Object.keys(dataset.resources)) if (!dataset.items[res]) broken.push(`resource ${res}`);
    expect(broken).toEqual([]);
  });

  it('passes spot checks', () => {
    expect(getItem('Desc_OreGold_C')?.displayName).toBe('Caterium Ore');
    expect(getItem('Desc_Stone_C')?.displayName).toBe('Limestone');
    const plate = getRecipe('Recipe_IronPlate_C')!;
    expect(plate.products).toEqual([{ item: 'Desc_IronPlate_C', amount: 2 }]);
    expect(plate.producedIn).toEqual(['Build_ConstructorMk1_C']);
    expect(getBuilding('Build_ConstructorMk1_C')?.displayName).toBe('Constructor');
    expect(getBuilding('Desc_ConstructorMk1_C')?.className).toBe('Build_ConstructorMk1_C');
    // Save actor classes that differ from the source's descriptor name.
    expect(getBuilding('Build_GeneratorBiomass_C')?.className).toBe('Build_GeneratorBiomass_Automated_C');
    expect(getBuilding('Build_GeneratorIntegratedBiomass_C')?.className).toBe('Build_GeneratorBiomass_Automated_C');
  });

  it('stores fluids in m³ per craft', () => {
    expect(getItem('Desc_Water_C')?.form).toBe('liquid');
    expect(getItem('Desc_NitrogenGas_C')?.form).toBe('gas');
    expect(getItem('Desc_RocketFuel_C')?.form).toBe('gas');
    expect(getItem('Desc_Water_C')?.stackSize).toBeUndefined();
    // Steamed Copper Sheet: 3 Copper Ingot + 3 m³ Water → 3 Copper Sheet every 8 s (22.5 m³/min of water).
    const steamed = getRecipe('Recipe_Alternate_SteamedCopperSheet_C')!;
    expect(steamed.ingredients).toContainEqual({ item: 'Desc_Water_C', amount: 3 });
    // No fluid amount should look like mL.
    const fluids = new Set(Object.values(dataset.items).filter((i) => i.form !== 'solid').map((i) => i.className));
    const tooBig = Object.values(dataset.recipes).flatMap((r) =>
      [...r.ingredients, ...r.products].filter((a) => fluids.has(a.item) && a.amount >= 1000).map((a) => `${r.className}:${a.item}`),
    );
    expect(tooBig).toEqual([]);
  });

  it('keeps per-recipe min/max power on variable-power buildings', () => {
    for (const b of ['Build_Converter_C', 'Build_HadronCollider_C', 'Build_QuantumEncoder_C']) {
      const recipes = Object.values(dataset.recipes).filter((r) => r.producedIn.includes(b));
      expect(recipes.length).toBeGreaterThan(0);
      for (const r of recipes) expect(r.powerMW, r.className).toBeDefined();
      expect(typeof getBuilding(b)?.powerMW).toBe('object');
    }
  });
});

describe('shortClass', () => {
  it('takes the segment after the last dot', () => {
    expect(shortClass('/Game/FactoryGame/Recipes/Constructor/Recipe_IronPlate.Recipe_IronPlate_C')).toBe('Recipe_IronPlate_C');
    expect(shortClass("BlueprintGeneratedClass'/Game/FactoryGame/Resource/Parts/IronPlate/Desc_IronPlate.Desc_IronPlate_C'")).toBe(
      'Desc_IronPlate_C',
    );
    expect(shortClass('Desc_OreGold_C')).toBe('Desc_OreGold_C');
    expect(getRecipe('/Game/FactoryGame/Recipes/Constructor/Recipe_IronPlate.Recipe_IronPlate_C')?.className).toBe(
      'Recipe_IronPlate_C',
    );
  });
});

describe('legacy name map', () => {
  const app = readJson(path.join(repo, 'apps/web/src/data/satisfactory-game-data.json'));
  const unlocks = readJson(path.join(repo, 'apps/web/src/data/resource-unlocks.json'));

  it('covers 100% of today’s app data', () => {
    for (const name of Object.keys(app.items)) expect(legacyNameToClass(name), name).toBeDefined();
    for (const name of Object.keys(app.buildings)) expect(legacyNameToClass(name, 'building'), name).toBeDefined();
    for (const r of app.recipes) expect(legacyNameToClass(r.id, 'recipe'), r.id).toBeDefined();
    for (const name of Object.keys(unlocks)) expect(legacyNameToClass(name), name).toBeDefined();
  });

  it('round-trips names', () => {
    expect(legacyNameToClass('Iron Plate')).toBe('Desc_IronPlate_C');
    expect(classToLegacyName('Desc_IronPlate_C')).toBe('Iron Plate');
    expect(legacyNameToClass('Constructor', 'building')).toBe('Build_ConstructorMk1_C');
    expect(classToLegacyName('Build_ConstructorMk1_C')).toBe('Constructor');
  });

  it('maps every app recipe to the same building and per-minute rates', () => {
    const diffs: string[] = [];
    for (const r of app.recipes) {
      const rec = getRecipe(legacyNameToClass(r.id, 'recipe')!)!;
      if (!rec.producedIn.includes(legacyNameToClass(r.building, 'building')!)) diffs.push(`${r.id}: building`);
      const perMin = (list: { item: string; amount: number }[]) =>
        new Map(list.map((a) => [a.item, (a.amount * 60) / rec.durationSec]));
      const ins = perMin(rec.ingredients);
      const outs = perMin(rec.products);
      const check = (side: { item: string; rate: number }[], ref: Map<string, number>, label: string) => {
        expect(side.length, `${r.id} ${label} count`).toBe(ref.size);
        for (const x of side) {
          const got = ref.get(legacyNameToClass(x.item)!);
          if (got === undefined || Math.abs(got - x.rate) > 1e-3) diffs.push(`${r.id} ${label} ${x.item}: app ${x.rate}, ref ${got}`);
        }
      };
      check(r.inputs, ins, 'in');
      check(r.outputs, outs, 'out');
    }
    expect(diffs).toEqual([]);
  });
});

describe('save join', () => {
  it('resolves machines, items and recipes and leaves other buildables unresolved', () => {
    const report = joinClassNames(dataset, [
      '/Game/FactoryGame/Buildable/Factory/ConstructorMk1/Build_ConstructorMk1.Build_ConstructorMk1_C',
      '/Game/FactoryGame/Recipes/Constructor/Recipe_IronPlate.Recipe_IronPlate_C',
      '/Game/FactoryGame/Resource/RawResources/OreGold/Desc_OreGold.Desc_OreGold_C',
      '/Game/FactoryGame/Buildable/Building/Foundation/Build_Foundation_8x4_01.Build_Foundation_8x4_01_C',
    ]);
    expect(report.unresolved).toEqual(['Build_Foundation_8x4_01_C']);
    expect(report.resolvedPct).toBe(75);
  });

  // Class names from the spike's findings/class-names.json (Rob's 1.2 save), as { classPaths, shortNames }.
  // Saves only list actor classes here; item and recipe classes live in properties, so this checks buildings.
  const fixture = path.join(pkg, 'src/test/fixtures/class-names.json');
  it.skipIf(!existsSync(fixture))('reports how many spike class names resolve', () => {
    const raw = readJson(fixture);
    const names: string[] = Array.isArray(raw) ? raw : (raw.classPaths ?? raw.shortNames ?? Object.keys(raw));
    const report = joinClassNames(dataset, names);
    console.log(`save join: ${report.resolved}/${report.total} (${report.resolvedPct}%)\n${report.unresolved.join('\n')}`);
    const machines = report.unresolved.filter((c) =>
      /^(Build_(ConstructorMk1|AssemblerMk1|ManufacturerMk1|SmelterMk1|FoundryMk1|OilRefinery|Blender|Packager|HadronCollider|MinerMk\d|OilPump|WaterPump|Fracking\w+|Generator\w+)_C|Recipe_|Desc_)/.test(c),
    );
    expect(machines).toEqual([]);
  });
});

describe('build:data', () => {
  it('is deterministic (rerun leaves data/ unchanged)', () => {
    const files = ['data/reference-greeny-1.2.5.0.json', 'data/legacy-name-map.json', 'data/legacy-coverage.json'];
    const before = files.map((f) => readFileSync(path.join(pkg, f), 'utf8'));
    execFileSync(path.join(pkg, 'node_modules/.bin/tsx'), ['scripts/build-reference.ts'], { cwd: pkg, stdio: 'pipe' });
    const after = files.map((f) => readFileSync(path.join(pkg, f), 'utf8'));
    expect(after).toEqual(before);
  }, 60_000);
});

describe('fromDocs', () => {
  it.skip('normalizes CommunityResources/Docs/en-US.json (TODO: needs the real 1.2 file)', () => {
    expect(() => fromDocs(new Uint8Array(), { gameVersion: '1.2', buildVersion: null })).not.toThrow();
  });
});
