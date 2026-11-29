// Step 6 Track 1c: the `.sav` import UI is hidden behind `?feature=savImport` until Track 2
// wires the real worker pipeline and removes the flag.

function params(): URLSearchParams {
  return new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search);
}

/** `?feature=savImport` (comma-separated lists work too: `?feature=a,savImport`). */
export function savImportEnabled(): boolean {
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
