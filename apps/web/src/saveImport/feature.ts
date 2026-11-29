// Step 6 Track 1c: the `.sav` import UI is hidden behind `?feature=savImport` until Track 2
// wires the real worker pipeline and removes the flag.

function params(): URLSearchParams {
  return new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search);
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** True for a loopback hostname (dev server, `vite preview`, Playwright). */
export function isLocalHost(hostname: string): boolean {
  return LOCAL_HOSTS.has(hostname.toLowerCase()) || hostname.toLowerCase().endsWith('.localhost');
}

/**
 * The mock import writes a world link and synthetic snapshots into this origin's storage, so it
 * only runs where that storage is throwaway: the dev server, or a loopback host (`vite preview`,
 * Playwright). Browser storage is per origin, so nothing it writes there can reach the deployed
 * site's worlds. Track 2 replaces this gate when the real importer lands.
 */
export function mockImportAllowed(): boolean {
  if (import.meta.env.DEV) return true;
  return typeof window !== 'undefined' && isLocalHost(window.location.hostname);
}

/**
 * `?feature=savImport` (comma-separated lists work too: `?feature=a,savImport`). Ignored outside
 * local hosts while the mock is the only import client.
 */
export function savImportEnabled(): boolean {
  if (!mockImportAllowed()) return false;
  return params()
    .getAll('feature')
    .flatMap((v) => v.split(','))
    .some((v) => v.trim() === 'savImport');
}

export const MOCK_SCENARIOS = ['auto', 'imported', 'unchanged', 'failed', 'mods'] as const;
export type MockScenario = (typeof MOCK_SCENARIOS)[number];

/**
 * `?mockImport=<scenario>` forces the simulated import (and picks its outcome). Today the mock
 * is the only client, so it runs with `auto` when the parameter is missing.
 */
export function mockScenario(): MockScenario | null {
  const v = params().get('mockImport');
  if (v === null) return null;
  return (MOCK_SCENARIOS as readonly string[]).includes(v) ? (v as MockScenario) : 'auto';
}
