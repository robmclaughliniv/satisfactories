/**
 * Readers for the low-level formats inside the game's Docs file (`CommunityResources/Docs/en-US.json`).
 *
 * - `decodeDocs`: the shipped file is UTF-16 LE with a BOM. Accepts UTF-16 LE/BE (with or without a
 *   BOM), UTF-8 (with or without a BOM) or an already-decoded string.
 * - `parsePacked`: many values are Unreal's text export of a struct or array, e.g.
 *   `((ItemClass="/Script/Engine.BlueprintGeneratedClass'/Game/.../Desc_IronIngot.Desc_IronIngot_C'",Amount=3))`.
 *   `( … )` is a list; a list whose entries are all `Key=Value` is an object. Values are double-quoted
 *   strings or bare tokens. A bare token can contain quotes (pre-1.0 spelling:
 *   `BlueprintGeneratedClass'"/Game/....Desc_X_C"'`), so quoted runs inside a bare token are kept whole.
 * - `classRef`: the short class name out of any class reference spelling.
 */

export type Packed = string | Packed[] | { [key: string]: Packed };

export function decodeDocs(input: ArrayBuffer | Uint8Array | string): string {
  if (typeof input === 'string') return input.replace(/^﻿/, '');
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder('utf-8').decode(bytes.subarray(3));
  // No BOM: a JSON file starts with ASCII, so a zero high/low byte gives UTF-16 away.
  if (bytes.length >= 2 && bytes[0] !== 0 && bytes[1] === 0) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes.length >= 2 && bytes[0] === 0 && bytes[1] !== 0) return new TextDecoder('utf-16be').decode(bytes);
  return new TextDecoder('utf-8').decode(bytes);
}

/** Parse one packed value. Empty or whitespace-only text is an empty list. */
export function parsePacked(text: string): Packed {
  const src = text.trim();
  if (src === '') return [];
  let i = 0;
  const fail = (msg: string): never => {
    throw new Error(`parsePacked: ${msg} at ${i} in ${JSON.stringify(src.length > 120 ? `${src.slice(0, 120)}…` : src)}`);
  };

  const readQuoted = (): string => {
    // At a double quote. Returns the content without the quotes; `\"` and `\\` unescape.
    i++;
    let out = '';
    while (i < src.length && src[i] !== '"') {
      if (src[i] === '\\' && i + 1 < src.length) {
        out += src[i + 1];
        i += 2;
      } else out += src[i++];
    }
    if (src[i] !== '"') fail('unterminated string');
    i++;
    return out;
  };

  const readBare = (): string => {
    let out = '';
    while (i < src.length && !',()='.includes(src[i]!)) {
      if (src[i] === '"') out += `"${readQuoted()}"`;
      else out += src[i++];
    }
    return out.trim();
  };

  const readValue = (): Packed => {
    while (src[i] === ' ') i++;
    if (src[i] === '(') return readList();
    if (src[i] === '"') return readQuoted();
    return readBare();
  };

  const readList = (): Packed => {
    i++; // (
    const values: Packed[] = [];
    const keyed: Record<string, Packed> = {};
    let keys = 0;
    while (src[i] === ' ') i++;
    if (src[i] === ')') {
      i++;
      return [];
    }
    for (;;) {
      while (src[i] === ' ') i++;
      const start = i;
      let value = readValue();
      while (src[i] === ' ') i++;
      if (src[i] === '=') {
        if (typeof value !== 'string' || value === '' || /[()"]/.test(src.slice(start, i))) fail('bad key');
        i++;
        keyed[value as string] = readValue();
        keys++;
      } else {
        values.push(value);
      }
      while (src[i] === ' ') i++;
      if (src[i] === ',') {
        i++;
        continue;
      }
      if (src[i] === ')') {
        i++;
        break;
      }
      fail(i >= src.length ? 'unterminated list' : `unexpected ${JSON.stringify(src[i])}`);
    }
    if (keys > 0 && values.length > 0) fail('list mixes keyed and plain entries');
    return keys > 0 ? keyed : values;
  };

  const result = readValue();
  while (src[i] === ' ') i++;
  if (i !== src.length) fail('trailing text');
  return result;
}

/** A packed value as a list (a single value becomes a one-entry list). */
export function packedList(text: string | undefined): Packed[] {
  if (text === undefined) return [];
  const v = parsePacked(text);
  return Array.isArray(v) ? v : [v];
}

/**
 * Short class name from any spelling: a bare `Desc_Coal_C`, a path `/Game/....Desc_Coal_C`, the 1.0
 * `/Script/Engine.BlueprintGeneratedClass'/Game/....Desc_Coal_C'`, the older
 * `BlueprintGeneratedClass'"/Game/....Desc_Coal_C"'`, or a native class `/Script/FactoryGame.FGBuildGun`
 * (→ `FGBuildGun`). Empty for an empty reference or `None`.
 */
export function classRef(ref: string): string {
  const s = ref.trim().replace(/^["']+|["']+$/g, '');
  if (s === '' || s === 'None') return '';
  const last = s.split('.').pop() ?? '';
  return last.replace(/["']+$/g, '');
}
