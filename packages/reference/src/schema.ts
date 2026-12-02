import { z } from 'zod';

/**
 * Short class name: the segment after the last `.` of a game class path,
 * e.g. `Recipe_IronPlate_C`, `Desc_OreGold_C`, `Build_ConstructorMk1_C`.
 * This is the identity used by save files (schema-design-step3 §0.4).
 */
export const ClassShortSchema = z.string().regex(/^[A-Za-z0-9_]+_C$/, 'expected a short class name ending in _C');
export type ClassShort = z.infer<typeof ClassShortSchema>;

export const ItemFormSchema = z.enum(['solid', 'liquid', 'gas']);
export type ItemForm = z.infer<typeof ItemFormSchema>;

export const MinMaxMWSchema = z
  .object({ min: z.number().nonnegative(), max: z.number().nonnegative() })
  .refine((v) => v.min <= v.max, 'min must be <= max');
export type MinMaxMW = z.infer<typeof MinMaxMWSchema>;

export const ItemSchema = z.object({
  className: ClassShortSchema,
  displayName: z.string().min(1),
  form: ItemFormSchema,
  stackSize: z.number().int().positive().optional(),
  sinkPoints: z.number().int().nonnegative().optional(),
  category: z.string().optional(),
  /** Energy when burnt as fuel: MJ per item, or per m³ for fluids. Only on items that burn. */
  energyMJ: z.number().positive().optional(),
});
export type ReferenceItem = z.infer<typeof ItemSchema>;

/** Amount per craft. Fluids are in m³ (not the game's mL). */
export const ItemAmountSchema = z.object({
  item: ClassShortSchema,
  amount: z.number().positive(),
});
export type ItemAmount = z.infer<typeof ItemAmountSchema>;

export const RecipeSchema = z.object({
  className: ClassShortSchema,
  displayName: z.string().min(1),
  alternate: z.boolean(),
  durationSec: z.number().positive(),
  producedIn: z.array(ClassShortSchema).min(1),
  ingredients: z.array(ItemAmountSchema),
  products: z.array(ItemAmountSchema).min(1),
  /** Only on variable-power recipes (Converter, Particle Accelerator, Quantum Encoder). */
  powerMW: MinMaxMWSchema.optional(),
});
export type ReferenceRecipe = z.infer<typeof RecipeSchema>;

export const BuildingCategorySchema = z.enum(['production', 'extraction', 'power']);
export type BuildingCategory = z.infer<typeof BuildingCategorySchema>;

export const GeneratorFuelSchema = z.object({
  item: ClassShortSchema,
  /** Burnt alongside the fuel (water), in m³/min per MW of output (see `GenerationSchema`). */
  supplement: ClassShortSchema.optional(),
  /** Waste per fuel item burnt (nuclear). */
  byproduct: ClassShortSchema.optional(),
  byproductPerFuel: z.number().positive().optional(),
});
export type GeneratorFuel = z.infer<typeof GeneratorFuelSchema>;

export const GenerationSchema = z.object({
  powerMW: z.number().positive(),
  fuels: z.array(GeneratorFuelSchema),
  /** m³/min of a fuel's `supplement` per MW produced (Coal 0.6, Nuclear 0.096). */
  supplementPerMW: z.number().positive().optional(),
});

export const BuildingSchema = z.object({
  className: ClassShortSchema,
  displayName: z.string().min(1),
  category: BuildingCategorySchema,
  /** Consumption at 100% clock. A range for variable-power buildings. Omitted when the source gives none. */
  powerMW: z.union([z.number().positive(), MinMaxMWSchema]).optional(),
  somersloopSlots: z.number().int().nonnegative().optional(),
  /**
   * Extractors: output per minute at 100% clock on a normal node (items, or m³ for fluids).
   * `purity: false` when node purity doesn't apply (Water Extractor).
   */
  extraction: z.object({ perMin: z.number().positive(), purity: z.boolean() }).optional(),
  /** Generators with a fixed output: nameplate MW at 100% clock and the fuels it burns. */
  generation: GenerationSchema.optional(),
});
export type ReferenceBuilding = z.infer<typeof BuildingSchema>;

export const ResourceSchema = z.object({
  className: ClassShortSchema,
  displayName: z.string().min(1),
});
export type ReferenceResource = z.infer<typeof ResourceSchema>;

const keyedBy = <T extends z.ZodType<{ className: string }>>(value: T) =>
  z.record(ClassShortSchema, value).superRefine((rec, ctx) => {
    for (const [key, entry] of Object.entries(rec)) {
      if (entry.className !== key) {
        ctx.addIssue({ code: 'custom', path: [key], message: `key ${key} != className ${entry.className}` });
      }
    }
  });

export const ReferenceDatasetSchema = z.object({
  datasetId: z.string().min(1),
  source: z.enum(['greeny', 'docs']),
  gameVersion: z.string().min(1),
  /** Game BuildVersion if known (matches the save header). Null for greeny. */
  buildVersion: z.number().int().nullable(),
  items: keyedBy(ItemSchema),
  recipes: keyedBy(RecipeSchema),
  buildings: keyedBy(BuildingSchema),
  resources: keyedBy(ResourceSchema),
  /**
   * Save actor class → dataset building, for buildables whose save class isn't the Desc_ → Build_
   * rewrite of the source's descriptor (hand-maintained in sources/building-aliases.json).
   */
  buildingAliases: z.record(ClassShortSchema, ClassShortSchema).optional(),
}).superRefine((ds, ctx) => {
  for (const [from, to] of Object.entries(ds.buildingAliases ?? {})) {
    if (!ds.buildings[to]) ctx.addIssue({ code: 'custom', path: ['buildingAliases', from], message: `alias target ${to} is not a building` });
    if (ds.buildings[from]) ctx.addIssue({ code: 'custom', path: ['buildingAliases', from], message: `${from} is already a building` });
  }
});
export type ReferenceDataset = z.infer<typeof ReferenceDatasetSchema>;

/** Display-name ↔ class-name bridge for today's app data (`apps/web/src/data`). */
export const LegacyNameMapSchema = z.object({
  datasetId: z.string(),
  /** Item display name → item class. */
  items: z.record(z.string(), ClassShortSchema),
  /** Building display name → building class. */
  buildings: z.record(z.string(), ClassShortSchema),
  /** App recipe id → recipe class plus its app display name (names aren't unique in the app). */
  recipes: z.record(z.string(), z.object({ name: z.string(), className: ClassShortSchema })),
});
export type LegacyNameMap = z.infer<typeof LegacyNameMapSchema>;
