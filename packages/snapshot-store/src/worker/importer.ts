// The real importer deps for `importSave` (D-6a/D-6b): our header reader and the pinned parser
// from `@satisfactories/sav-parser`, `mapSave` from `@satisfactories/importer`, and the bundled
// reference dataset. Loaded with a dynamic import from the worker, so the parser and the dataset
// only download the first time a save is imported.
import type { SaveReader } from '@satisfactories/model';
import { mapSave } from '@satisfactories/importer';
import { dataset } from '@satisfactories/reference';
import { savReader, type RawSave } from '@satisfactories/sav-parser';
import type { ImporterDeps } from './importSave';

const reader = savReader satisfies SaveReader<RawSave['save']>;

export const importerDeps: ImporterDeps = { reader, mapSave, reference: dataset };

export default importerDeps;
