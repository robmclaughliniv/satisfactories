import { shortClass } from '@satisfactories/reference';
import type { SaveObjectLike, SaveProperty, SaveObjectRef } from './saveLike';

/** First property with this name (the library keeps an array when the game wrote several). */
export function prop(obj: { properties?: Record<string, SaveProperty | SaveProperty[]> }, name: string): SaveProperty | undefined {
  const p = obj.properties?.[name];
  if (p === undefined) return undefined;
  return Array.isArray(p) ? p[0] : p;
}

export function num(obj: SaveObjectLike | { properties?: Record<string, SaveProperty | SaveProperty[]> }, name: string): number | null {
  const v = prop(obj, name)?.value;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function bool(obj: SaveObjectLike, name: string): boolean | null {
  const v = prop(obj, name)?.value;
  return typeof v === 'boolean' ? v : null;
}

/** `pathName` of an `ObjectProperty`, or null when absent or empty. */
export function ref(obj: { properties?: Record<string, SaveProperty | SaveProperty[]> }, name: string): string | null {
  const v = prop(obj, name)?.value as SaveObjectRef | undefined;
  return v && typeof v.pathName === 'string' && v.pathName !== '' ? v.pathName : null;
}

/** Text of a `StrProperty` (string) or a `TextProperty` (`{ value }`). */
export function text(obj: SaveObjectLike, name: string): string | null {
  const v = prop(obj, name)?.value;
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object' && typeof v.value === 'string') return v.value;
  return null;
}

/** `EnumProperty` value with the `Type::` prefix removed, e.g. `FCD_INPUT`. */
export function enumValue(obj: SaveObjectLike, name: string): string | null {
  const v = prop(obj, name)?.value;
  const s = typeof v === 'string' ? v : v && typeof v === 'object' ? (v.value as unknown) : null;
  if (typeof s !== 'string') return null;
  const i = s.lastIndexOf('::');
  return i >= 0 ? s.slice(i + 2) : s;
}

/** Struct values of an `ArrayProperty`. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function arrayValues(obj: SaveObjectLike, name: string): any[] {
  const v = prop(obj, name)?.values;
  return Array.isArray(v) ? v : [];
}

/** The last segment of an instance name: `….Build_X_C_123.Output0` → `Output0`. */
export function suffixOf(instanceName: string, parentName: string | undefined): string {
  if (parentName && instanceName.startsWith(parentName + '.')) return instanceName.slice(parentName.length + 1);
  const dot = instanceName.lastIndexOf('.');
  return dot >= 0 ? instanceName.slice(dot + 1) : instanceName;
}

export { shortClass };

/**
 * Trailing data the importer treats as harmless. In 4.1.2, almost every component ends with four
 * zero bytes the library doesn't consume (every component with trailing data in Release-032,
 * Ported-11-to-12-Exp and Another-1-2 had exactly `[0,0,0,0]`), so they are not counted as partial.
 */
export function hasMeaningfulTrailingData(obj: SaveObjectLike): boolean {
  const t = obj.trailingData;
  if (!t || t.length === 0) return false;
  if (t.length === 4 && t[0] === 0 && t[1] === 0 && t[2] === 0 && t[3] === 0) return false;
  return true;
}

export function hasBenignTrailingData(obj: SaveObjectLike): boolean {
  const t = obj.trailingData;
  return !!t && t.length > 0 && !hasMeaningfulTrailingData(obj);
}

/** True when any top-level property was kept as raw bytes by the library. */
export function hasRawBytes(obj: SaveObjectLike): boolean {
  for (const p of Object.values(obj.properties ?? {})) {
    if (Array.isArray(p)) {
      if (p.some((x) => Array.isArray(x?.rawBytes) && x.rawBytes.length > 0)) return true;
    } else if (Array.isArray(p?.rawBytes) && p.rawBytes.length > 0) return true;
  }
  return false;
}
