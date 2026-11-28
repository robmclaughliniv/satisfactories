import datasetJson from '../data/reference-greeny-1.2.5.0.json';
import legacyJson from '../data/legacy-name-map.json';
import { createLookup } from './lookup';
import type { LegacyNameMap, ReferenceDataset } from './schema';

export * from './schema';
export { shortClass, createLookup, joinClassNames, type Lookup, type JoinReport } from './lookup';
export { fromSatisfactoryTools, descToBuild, type SatisfactoryToolsOptions } from './normalize/satisfactorytools';
export { fromDocs, type DocsOptions } from './normalize/docs';
export { buildLegacyMap, type LegacyCoverage, type LegacyOverrides } from './legacy';
export { CURRENT_SOURCE } from './current';

/** The current dataset (validated by tests and by build:data, not at import time). */
export const dataset = datasetJson as ReferenceDataset;
export const legacyNameMap = legacyJson as LegacyNameMap;

const lookup = createLookup(dataset, legacyNameMap);
export const getItem = lookup.getItem;
export const getRecipe = lookup.getRecipe;
export const getBuilding = lookup.getBuilding;
export const legacyNameToClass = lookup.legacyNameToClass;
export const classToLegacyName = lookup.classToLegacyName;
