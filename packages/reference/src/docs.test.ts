import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  classRef,
  dataset as current,
  decodeDocs,
  diffDatasets,
  formatDiffMarkdown,
  fromDocs,
  nativeClassName,
  parsePacked,
  readDocs,
  ReferenceDatasetSchema,
  sharedOnly,
  type ReferenceDataset,
} from './index';

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixturePath = path.join(pkg, 'src/test/fixtures/docs-fake/FAKE-en-US.json');
const fixtureText = readFileSync(fixturePath, 'utf8');

/** The game ships the file as UTF-16 LE with a BOM and Windows line ends. */
function asShipped(text: string): Uint8Array {
  const body = Buffer.from(text.replace(/\n/g, '\r\n'), 'utf16le');
  return new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), body]));
}

const opts = { gameVersion: '1.2-fake', buildVersion: 999999 };
const read = () => readDocs(asShipped(fixtureText), opts);

describe('decodeDocs', () => {
  const sample = '[{"a":"ü"}]';
  it('reads UTF-16 LE/BE and UTF-8, with or without a BOM', () => {
    const le = Buffer.from(sample, 'utf16le');
    const be = Buffer.from(le).swap16();
    expect(decodeDocs(Buffer.concat([Buffer.from([0xff, 0xfe]), le]))).toBe(sample);
    expect(decodeDocs(Buffer.concat([Buffer.from([0xfe, 0xff]), be]))).toBe(sample);
    expect(decodeDocs(le)).toBe(sample);
    expect(decodeDocs(be)).toBe(sample);
    expect(decodeDocs(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(sample)]))).toBe(sample);
    expect(decodeDocs(Buffer.from(sample))).toBe(sample);
    expect(decodeDocs(`﻿${sample}`)).toBe(sample);
    expect(decodeDocs(new Uint8Array(Buffer.from(sample)).buffer)).toBe(sample);
  });
});

describe('packed text', () => {
  it('reads 1.0 item amounts', () => {
    const v = parsePacked(
      `((ItemClass="/Script/Engine.BlueprintGeneratedClass'/Game/FactoryGame/Resource/RawResources/OreIron/Desc_OreIron.Desc_OreIron_C'",Amount=7),(ItemClass="/Script/Engine.BlueprintGeneratedClass'/Game/FactoryGame/Resource/RawResources/Water/Desc_Water.Desc_Water_C'",Amount=4000))`,
    ) as Array<Record<string, string>>;
    expect(v).toHaveLength(2);
    expect(classRef(v[0]!.ItemClass!)).toBe('Desc_OreIron_C');
    expect(v[1]!.Amount).toBe('4000');
  });

  it('reads the older item amount spelling', () => {
    const v = parsePacked(`((ItemClass=BlueprintGeneratedClass'"/Game/FactoryGame/Resource/Parts/IronRod/Desc_IronRod.Desc_IronRod_C"',Amount=1))`) as Array<
      Record<string, string>
    >;
    expect(classRef(v[0]!.ItemClass!)).toBe('Desc_IronRod_C');
  });

  it('reads plain lists, nested structs and empty values', () => {
    expect(parsePacked('(RF_LIQUID,RF_GAS)')).toEqual(['RF_LIQUID', 'RF_GAS']);
    expect(parsePacked('(B=0,G=0,R=0,A=0)')).toEqual({ B: '0', G: '0', R: '0', A: '0' });
    expect(parsePacked('((A=(1,2)),(A=()))')).toEqual([{ A: ['1', '2'] }, { A: [] }]);
    expect(parsePacked('')).toEqual([]);
    expect(parsePacked('()')).toEqual([]);
    expect(parsePacked('"a\\"b"')).toBe('a"b');
  });

  it('rejects malformed text', () => {
    expect(() => parsePacked('((ItemClass="x",Amount=1)')).toThrow(/unterminated/);
    expect(() => parsePacked('(A=1,2)')).toThrow(/mixes/);
    expect(() => parsePacked('(a) b')).toThrow(/trailing/);
    expect(() => parsePacked('("x')).toThrow(/unterminated string/);
  });

  it('takes the short class from any reference spelling', () => {
    expect(classRef('Desc_Coal_C')).toBe('Desc_Coal_C');
    expect(classRef('"/Game/FactoryGame/Buildable/Factory/SmelterMk1/Build_SmelterMk1.Build_SmelterMk1_C"')).toBe('Build_SmelterMk1_C');
    expect(classRef('/Script/FactoryGame.FGBuildableAutomatedWorkBench')).toBe('FGBuildableAutomatedWorkBench');
    expect(classRef('')).toBe('');
    expect(classRef('None')).toBe('');
  });

  it('reads both NativeClass spellings', () => {
    expect(nativeClassName("/Script/CoreUObject.Class'/Script/FactoryGame.FGRecipe'")).toBe('FGRecipe');
    expect(nativeClassName("Class'/Script/FactoryGame.FGItemDescriptorBiomass'")).toBe('FGItemDescriptorBiomass');
    expect(() => nativeClassName('Something else')).toThrow(/NativeClass/);
  });
});

describe('fromDocs on the FAKE fixture', () => {
  it('produces a valid dataset keyed by build', () => {
    const { dataset } = read();
    expect(() => ReferenceDatasetSchema.parse(dataset)).not.toThrow();
    expect(dataset).toMatchObject({ datasetId: 'docs-1.2-fake', source: 'docs', gameVersion: '1.2-fake', buildVersion: 999999 });
    expect(Object.keys(dataset.items)).toHaveLength(11);
    expect(Object.keys(dataset.recipes).sort()).toEqual([
      'Recipe_Alternate_PureIronIngot_C',
      'Recipe_Alternate_Screw_C',
      'Recipe_Coal_Iron_C',
      'Recipe_IngotIron_C',
      'Recipe_IngotSAM_C',
      'Recipe_IronPlate_C',
      'Recipe_IronRod_C',
      'Recipe_Screw_C',
    ]);
    expect(Object.keys(dataset.resources).sort()).toEqual(['Desc_Coal_C', 'Desc_OreIron_C', 'Desc_SAM_C', 'Desc_Water_C']);
  });

  it('gives the same result for every encoding', () => {
    const shipped = read().dataset;
    expect(fromDocs(fixtureText, opts)).toEqual(shipped);
    expect(fromDocs(new Uint8Array(Buffer.from(fixtureText)), opts)).toEqual(shipped);
  });

  it('converts units and parses packed lists', () => {
    const { dataset } = read();
    // 4000 mL of water per craft → 4 m³.
    expect(dataset.recipes.Recipe_Alternate_PureIronIngot_C).toEqual({
      className: 'Recipe_Alternate_PureIronIngot_C',
      displayName: 'Alternate: Pure Iron Ingot',
      alternate: true,
      durationSec: 12,
      producedIn: ['Build_OilRefinery_C'],
      ingredients: [
        { item: 'Desc_OreIron_C', amount: 7 },
        { item: 'Desc_Water_C', amount: 4 },
      ],
      products: [{ item: 'Desc_IronIngot_C', amount: 13 }],
    });
    // Older ingredient spelling, and producers that aren't machines are dropped.
    expect(dataset.recipes.Recipe_Screw_C).toMatchObject({ ingredients: [{ item: 'Desc_IronRod_C', amount: 1 }], producedIn: ['Build_ConstructorMk1_C'] });
    expect(dataset.recipes.Recipe_IronPlate_C!.producedIn).toEqual(['Build_ConstructorMk1_C']);
    expect(dataset.recipes.Recipe_IronPlate_C!.alternate).toBe(false);
    // Fluids: no stack size, fuel energy per m³.
    expect(dataset.items.Desc_Water_C).toEqual({ className: 'Desc_Water_C', displayName: 'Water', form: 'liquid', sinkPoints: 5000 });
    expect(dataset.items.Desc_LiquidFuel_C!.energyMJ).toBe(750);
    expect(dataset.items.Desc_IronScrew_C!.stackSize).toBe(500);
    expect(dataset.items.Desc_Coal_C!.energyMJ).toBe(300);
  });

  it('reads power, extraction and generation', () => {
    const { dataset } = read();
    const b = dataset.buildings;
    expect(b.Build_ConstructorMk1_C).toEqual({ className: 'Build_ConstructorMk1_C', displayName: 'Constructor', category: 'production', powerMW: 4, somersloopSlots: 1 });
    expect(b.Build_Converter_C!.powerMW).toEqual({ min: 100, max: 400 });
    expect(dataset.recipes.Recipe_Coal_Iron_C!.powerMW).toEqual({ min: 100, max: 400 });
    expect(b.Build_MinerMk1_C).toMatchObject({ category: 'extraction', powerMW: 5, extraction: { perMin: 60, purity: true } });
    expect(b.Build_MinerMk1_C!.somersloopSlots).toBeUndefined();
    // 2000 mL per 1 s cycle → 120 m³/min; no node purity.
    expect(b.Build_WaterPump_C).toMatchObject({ category: 'extraction', powerMW: 20, extraction: { perMin: 120, purity: false } });
    expect(b.Build_GeneratorCoal_C).toEqual({
      className: 'Build_GeneratorCoal_C',
      displayName: 'Coal-Powered Generator',
      category: 'power',
      generation: { powerMW: 75, fuels: [{ item: 'Desc_Coal_C', supplement: 'Desc_Water_C' }], supplementPerMW: 0.6 },
    });
    // FGItemDescriptorBiomass as a fuel class → every burnable biomass item.
    expect(b.Build_GeneratorBiomass_Automated_C!.generation).toEqual({ powerMW: 30, fuels: [{ item: 'Desc_Leaves_C' }] });
    expect(b.Build_ConveyorBeltMk1_C).toBeUndefined();
  });

  it('reports what it skipped and ignored', () => {
    const { report } = read();
    expect(report.warnings).toEqual([]);
    expect(report.skippedRecipes).toEqual({ 'build gun': ['Recipe_ConstructorMk1_C'], 'workbench or workshop only': ['Recipe_FakeHandOnly_C'] });
    expect(report.nativeClasses.filter((n) => !n.used).map((n) => n.name)).toEqual(['FGBuildableConveyorBelt']);
  });

  it('matches the current dataset on every class both have, apart from the trimmed generator fuels', () => {
    const shared = sharedOnly(diffDatasets(current, read().dataset));
    const changed = Object.fromEntries(
      Object.entries(shared.sections).flatMap(([k, s]) => s.changed.map((c) => [`${k}.${c.className}`, c.changes.map((x) => x.path)])),
    );
    // The fixture lists one coal fuel and one biomass fuel; the real generators burn more.
    expect(changed).toEqual({
      'buildings.Build_GeneratorBiomass_Automated_C': ['generation.fuels'],
      'buildings.Build_GeneratorCoal_C': ['generation.fuels'],
    });
  });

  it('applies building aliases and extraction overrides', () => {
    const { dataset, report } = readDocs(fixtureText, {
      ...opts,
      buildingAliases: { Build_GeneratorBiomass_C: 'Build_GeneratorBiomass_Automated_C', Build_Nope_C: 'Build_Missing_C' },
      extractionOverrides: { Build_WaterPump_C: { perMin: 100, purity: false } },
    });
    expect(dataset.buildingAliases).toEqual({ Build_GeneratorBiomass_C: 'Build_GeneratorBiomass_Automated_C' });
    expect(dataset.buildings.Build_WaterPump_C!.extraction).toEqual({ perMin: 100, purity: false });
    expect(report.warnings).toEqual(['building alias Build_Nope_C → Build_Missing_C dropped (Build_Missing_C is not a building)']);
  });

  it('warns and skips instead of guessing', () => {
    const docs = JSON.parse(fixtureText) as Array<{ NativeClass: string; Classes: Array<Record<string, string>> }>;
    const group = (name: string) => docs.find((g) => g.NativeClass.endsWith(`.${name}'`))!.Classes;
    group('FGItemDescriptor').find((c) => c.ClassName === 'Desc_IronPlate_C')!.mStackSize = 'SS_GIGANTIC';
    const rod = group('FGRecipe').find((c) => c.ClassName === 'Recipe_IronRod_C')!;
    rod.mProduct = rod.mProduct!.replace(/Desc_IronRod/g, 'Desc_Mystery');
    group('FGRecipe').find((c) => c.ClassName === 'Recipe_IronPlate_C')!.mIngredients = '((ItemClass=';
    const { dataset, report } = readDocs(JSON.stringify(docs), opts);
    expect(dataset.items.Desc_IronPlate_C!.stackSize).toBeUndefined();
    expect(dataset.recipes.Recipe_IronRod_C).toBeUndefined();
    expect(dataset.recipes.Recipe_IronPlate_C).toBeUndefined();
    expect(report.skippedRecipes['unknown item']).toEqual(['Recipe_IronRod_C']);
    expect(report.skippedRecipes['unreadable ingredients or products']).toEqual(['Recipe_IronPlate_C']);
    expect(report.warnings.join('\n')).toMatch(/Desc_IronPlate_C: unknown mStackSize SS_GIGANTIC/);
    expect(report.warnings.join('\n')).toMatch(/Recipe_IronRod_C: unknown item Desc_Mystery_C/);
  });

  it('rejects files that are not Docs files', () => {
    expect(() => fromDocs('{}', opts)).toThrow(/not an array/);
    expect(() => fromDocs('[{"Classes":[]}]', opts)).toThrow(/NativeClass/);
  });
});

describe('diffDatasets', () => {
  const base = (): ReferenceDataset => structuredClone(read().dataset);

  it('lists added, removed and changed fields', () => {
    const a = base();
    const b = base();
    b.recipes.Recipe_IronPlate_C!.durationSec = 5;
    b.items.Desc_IronIngot_C!.sinkPoints = 2 + 1e-9; // within tolerance
    delete b.items.Desc_Leaves_C;
    b.items.Desc_New_C = { className: 'Desc_New_C', displayName: 'New', form: 'solid' };
    b.buildings.Build_MinerMk1_C!.extraction = { perMin: 90, purity: true };
    const d = diffDatasets(a, b);
    expect(d.sections.items.added).toEqual(['Desc_New_C']);
    expect(d.sections.items.removed).toEqual(['Desc_Leaves_C']);
    expect(d.sections.items.changed).toEqual([]);
    expect(d.sections.recipes.changed).toEqual([{ className: 'Recipe_IronPlate_C', changes: [{ path: 'durationSec', from: 6, to: 5 }] }]);
    expect(d.sections.buildings.changed[0]!.changes).toEqual([{ path: 'extraction.perMin', from: 60, to: 90 }]);
    const md = formatDiffMarkdown(d);
    expect(md).toContain('| recipes | 7 | 1 | 0 | 0 |');
    expect(md).toContain('  - durationSec: 6 → 5');
    expect(md).toContain('- `Desc_New_C`');
  });

  it('finds nothing between a dataset and itself', () => {
    const d = diffDatasets(current, current);
    for (const s of Object.values(d.sections)) expect([s.added, s.removed, s.changed]).toEqual([[], [], []]);
  });
});

describe('docs:report', () => {
  it('reads a shipped-style file and writes a report without touching data/', () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'docs-report-'));
    try {
      const file = path.join(tmp, 'en-US.json');
      writeFileSync(file, asShipped(fixtureText));
      const dataDir = path.join(pkg, 'data/reference-greeny-1.2.5.0.json');
      const before = readFileSync(dataDir, 'utf8');
      const out = execFileSync(
        path.join(pkg, 'node_modules/.bin/tsx'),
        ['scripts/docs-report.ts', '--', file, '--game-version', '1.2-fake', '--build-version', '999999', '--out', path.join(tmp, 'out')],
        { cwd: pkg, stdio: 'pipe', encoding: 'utf8', env: { ...process.env, INIT_CWD: pkg } },
      );
      expect(out).toContain('docs-1.2-fake: items 11, recipes 8, buildings 8, resources 4; warnings 0');
      const md = readFileSync(path.join(tmp, 'out/report.md'), 'utf8');
      expect(md).toContain('## Skipped recipes');
      expect(md).toContain('# Reference data diff');
      const written = JSON.parse(readFileSync(path.join(tmp, 'out/reference-docs-1.2-fake.json'), 'utf8'));
      expect(() => ReferenceDatasetSchema.parse(written)).not.toThrow();
      expect(written.buildVersion).toBe(999999);
      expect(readFileSync(dataDir, 'utf8')).toBe(before);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 60_000);
});
