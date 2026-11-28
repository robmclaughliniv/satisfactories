import { z } from 'zod';
import { BuildableCategorySchema, ConnectionStateSchema } from '../snapshot/tables';

export const IMPORT_REPORT_VERSION = 1 as const;

const Count = z.number().int().nonnegative();
const Ms = z.number().nonnegative();

/** One class the importer couldn't place, with how many objects had it. */
export const UnresolvedClassSchema = z.object({
  /** Full class path (`typePath`). */
  classPath: z.string(),
  /** `shortClass(classPath)`, e.g. `Build_ConstructorMk1_C`. */
  classShort: z.string(),
  count: Count,
});
export type UnresolvedClass = z.infer<typeof UnresolvedClassSchema>;

/**
 * What `mapSave` found, built by `@satisfactories/importer` (Track 1b). JSON-safe: the import
 * modal's "Copy report" button copies it as is, and the full-save tests compare its counts with
 * committed golden reports (Track 1d / 2).
 */
export const ImportReportSchema = z.object({
  reportVersion: z.literal(IMPORT_REPORT_VERSION),
  /** Rows written per snapshot data table (`buildable`, `component`, …). Tables with no rows may be left out. */
  tables: z.record(z.string(), Count),
  /** `buildable` rows per category. */
  categories: z.partialRecord(BuildableCategorySchema, Count),
  /** `Build_*` classes that fell through to `other`: the 50 most frequent, plus totals. */
  unresolvedClasses: z.object({
    top: z.array(UnresolvedClassSchema).max(50),
    /** Distinct unresolved class paths. */
    distinct: Count,
    /** Objects with an unresolved class. */
    total: Count,
  }),
  /** Unresolved production classes as a share of production-like buildables, 0..1 (acceptance: < 0.01 on L33 Andarr). */
  unresolvedProductionShare: z.number().min(0).max(1),
  partial: z.object({
    /** `buildable` rows with `partial = true`. */
    buildables: Count,
    /** Components that had trailing data. */
    components: Count,
  }),
  /** Belt and pipe ports by `component.connection_state`. */
  ports: z.partialRecord(ConnectionStateSchema, Count),
  unknownObjects: z.object({
    /** Objects that qualified for `unknown_object`. */
    total: Count,
    /** Rows actually stored (capped at 10k). */
    stored: Count,
  }),
  foundations: z.object({
    /** Instances read from `FGLightweightBuildableSubsystem`. */
    lightweightInstances: Count,
    /** Foundations and floors folded into `foundation_tile`. */
    tiled: Count,
    /** Walls, beams, ramps and other architecture: counted here only. */
    otherArchitecture: Count,
  }),
  provisionalTransport: z.object({
    /** `opts.includeProvisionalTransport`. */
    included: z.boolean(),
    /** Property paths looked for and not found, e.g. `BP_Train_C.properties.TimeTable`. */
    missingPaths: z.array(z.string()),
  }),
  /** Parser warnings (from `ParseWarnings`) plus the importer's own. */
  warnings: z.object({
    total: Count,
    rawBytesObjects: Count,
    trailingDataObjects: Count,
    /** Up to 50 messages for the summary. */
    sample: z.array(z.string()).max(50),
  }),
  /** From the header's modded-save flag. The modal shows a warning when true. */
  hasMods: z.boolean(),
  reference: z.object({
    datasetId: z.string(),
    /** The dataset's game build, when it records one. */
    buildVersion: z.number().int().nullable(),
    /** True when the save's `buildVersion` is newer than the dataset's. */
    saveIsNewer: z.boolean(),
  }),
  /** Milliseconds per mapping phase (e.g. `buildable`, `component`, `edge`, `foundation_tile`). */
  mapTimings: z.record(z.string(), Ms),
});
export type ImportReport = z.infer<typeof ImportReportSchema>;
