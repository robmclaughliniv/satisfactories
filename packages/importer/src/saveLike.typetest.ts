/**
 * Compile-time check (run by `tsc --noEmit`, not by Vitest): the parser library's save type must
 * fit `SaveLike`, so a library upgrade that changes the shape the importer reads fails the build.
 */
import type { SatisfactorySave } from '@etothepii/satisfactory-file-parser';
import type { SaveLike } from './saveLike';

type Assert<T extends true> = T;
// eslint-disable-next-line @typescript-eslint/no-unused-vars
type _LibrarySaveFitsSaveLike = Assert<SatisfactorySave extends SaveLike ? true : false>;
