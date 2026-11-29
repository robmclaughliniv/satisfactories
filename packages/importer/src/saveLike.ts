/**
 * The slice of `@etothepii/satisfactory-file-parser` 4.1.2's `SatisfactorySave` that the importer
 * reads, declared structurally (D-6a/D-6b). `saveLike.typetest.ts` checks that the library's own
 * types are assignable to these, so a library upgrade that changes the shape fails `tsc`.
 *
 * Declaring the shape here (rather than importing the library's classes) lets the unit tests feed
 * plain JSON excerpts, and keeps this package free of a runtime dependency on the parser.
 */

export type SaveObjectRef = { levelName: string; pathName: string };

export type Vec3 = { x: number; y: number; z: number };
export type Vec4 = Vec3 & { w: number };
export type SaveTransform = { rotation: Vec4; translation: Vec3; scale3d?: Vec3 };

/** One generic property. `value` (or `values` for containers) holds the payload. */
export type SaveProperty = {
  type: string;
  name?: string;
  index?: number;
  rawBytes?: number[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any;
};

/** The library allows several properties with one name (different `index`). */
export type SavePropertiesMap = { [name: string]: SaveProperty | SaveProperty[] };

export type SaveObjectLike = {
  typePath: string;
  instanceName: string;
  properties: SavePropertiesMap;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  specialProperties?: { type: string; [key: string]: any };
  trailingData?: number[];
  /** `SaveEntity` or `SaveComponent`. */
  type?: string;
  /** Components only. */
  parentEntityName?: string;
  /** Entities only. */
  transform?: SaveTransform;
  /** Entities only. */
  components?: SaveObjectRef[];
};

export type SaveLevelLike = { objects: SaveObjectLike[] };

export type SaveLike = { levels: { [levelName: string]: SaveLevelLike } };
