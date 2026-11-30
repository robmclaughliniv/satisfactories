// Step 6: the `.sav` import UI is on for everyone since Track 2 (the `?feature=savImport` flag
// is gone). What's left here is the simulated import, which is a test and demo aid only.

function params(): URLSearchParams {
  return new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search);
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** True for a loopback hostname (dev server, `vite preview`, Playwright). */
export function isLocalHost(hostname: string): boolean {
  return LOCAL_HOSTS.has(hostname.toLowerCase()) || hostname.toLowerCase().endsWith('.localhost');
}

/**
 * The simulated import writes a world link and synthetic snapshots into this origin's storage,
 * so it only runs where that storage is throwaway: the dev server, or a loopback host
 * (`vite preview`, Playwright). Browser storage is per origin, so nothing it writes there can
 * reach the deployed site's worlds.
 */
export function mockImportAllowed(): boolean {
  if (import.meta.env.DEV) return true;
  return typeof window !== 'undefined' && isLocalHost(window.location.hostname);
}

export const MOCK_SCENARIOS = ['auto', 'imported', 'unchanged', 'failed', 'mods'] as const;
export type MockScenario = (typeof MOCK_SCENARIOS)[number];

/**
 * `?mockImport=<scenario>` swaps the real importer for the simulated one (and picks its
 * outcome), on a local copy only. Null otherwise: the real importer runs.
 */
export function mockScenario(): MockScenario | null {
  if (!mockImportAllowed()) return null;
  const v = params().get('mockImport');
  if (v === null) return null;
  return (MOCK_SCENARIOS as readonly string[]).includes(v) ? (v as MockScenario) : 'auto';
}

/**
 * `?mockBuildables=<n>` (with `?mockImport`, local hosts only) sizes the simulated snapshot, so a
 * linked world with tens of thousands of machines can be timed on the map. Null: the default size.
 */
export function mockBuildables(): number | null {
  if (!mockImportAllowed()) return null;
  const n = Number(params().get('mockBuildables'));
  return Number.isInteger(n) && n > 0 ? Math.min(n, 200_000) : null;
}

/**
 * Phase 3: `?mockFactories=<n>` (with `?mockImport`, local hosts only) adds n wired factory
 * districts to the simulated snapshot, so it has real line suggestions and links; `?mockVariant=b`
 * builds the "later save" variant of them (one Constructor fewer, a Smelter moved), `?mockVariant=c`
 * the one with more going on (a split, a line gone, a new line, a lone Smelter; see
 * syntheticFactories.ts).
 */
export function mockFactories(): { count: number; variant: 'a' | 'b' | 'c' } | null {
  if (!mockImportAllowed()) return null;
  const n = Number(params().get('mockFactories'));
  if (!Number.isInteger(n) || n <= 0) return null;
  const v = params().get('mockVariant');
  return { count: Math.min(n, 400), variant: v === 'b' || v === 'c' ? v : 'a' };
}
