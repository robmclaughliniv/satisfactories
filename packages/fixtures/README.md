# @satisfactories/fixtures

Test-only helpers for the full-save fixtures in [`fixtures/`](../../fixtures/README.md).
Node only (uses `node:fs`); never import it from the app bundle.

- `readManifest()`, `upstreamFixtures()`, `localFixtures()`: what's listed and what's on disk.
- `readFixture(fixture)`: the file as an `ArrayBuffer`, SHA-256 checked for manifest saves.
- `projectCounts(header, report)`, `diffCounts(expected, actual)`, `readGolden()`, `writeGolden()`.
- `@satisfactories/fixtures/vitest`: `defineGoldenSuite({ runImport })` registers one test per
  manifest save (golden compare) and per local save (report written beside it).

Step 6 Track 2 wires the real `runImport` in `src/fullSave.test.ts`. A Playwright test can use
`upstreamFixtures().find((f) => f.name === 'Another-1-2')` for the file path and `present` flag.
