/**
 * Stable 64-bit string hash (cyrb53-style, two 32-bit lanes), as 16 hex characters.
 * Not cryptographic: it only has to be deterministic and spread well, so the same input
 * always gives the same fingerprint on every machine and run.
 */
export function stableHash(input: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

/** Hash of a list of parts joined with a separator that can't occur in class names or keys. */
export function hashParts(parts: readonly string[]): string {
  return stableHash(parts.join('\u0001'));
}

/** Ascending string compare without locale rules, so sorting is the same everywhere. */
export function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
