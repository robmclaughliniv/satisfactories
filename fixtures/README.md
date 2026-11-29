# Save fixtures

Whole `.sav` files are never committed. This folder holds what's needed to fetch
and check them:

| Path | Committed | What |
| --- | --- | --- |
| `manifest.json` | yes | The upstream test saves, pinned to one commit, with size and SHA-256 |
| `golden/<name>.json` | yes | Expected counts for each manifest save (`pending` until recorded) |
| `*.sav` | no | Downloaded by `pnpm fixtures:fetch` |
| `local/` | no | Your own saves and the reports the tests write for them |

## Fetch the upstream saves

```bash
pnpm fixtures:fetch            # download what's missing, verify size + SHA-256
pnpm fixtures:fetch --check    # verify only
pnpm fixtures:fetch --force    # download again
pnpm fixtures:fetch Another-1-2
```

The saves come from [`etothepii4/satisfactory-file-parser`](https://github.com/etothepii4/satisfactory-file-parser)
(MIT) at tag `v4.1.2`, commit `9574911981d0cda60a554900d487738c38c9cf11`, the same
version the app's parser pins (D-6a):

| Fixture | Game | Why |
| --- | --- | --- |
| `Another-1-2.sav` | 1.2 fresh start | Smallest 1.2 save; the Playwright import fixture |
| `Ported-11-to-12-Exp.sav` | 1.1 ported to 1.2 | Port path, more partial objects |
| `Release-032.sav` | 1.0 | Older save version, more objects |

To change the pin, update `source.commit` and each file's `bytes` and `sha256`
in `manifest.json`, then re-record the goldens.

## Full-save tests and goldens

`packages/fixtures/src/fullSave.test.ts` runs as part of `pnpm test`. For each
manifest save it imports the file and compares the report's counts with
`golden/<name>.json`: the header's save identifier and versions, rows per table and
buildables per category. Timings, warning text and class lists aren't compared, so
goldens only change when the mapping does.

A test skips, with the reason shown, when:

- no importer is wired in yet (until Step 6 Track 2),
- the save isn't downloaded, or
- its golden is still `pending`.

Record or refresh goldens after a deliberate mapping change, and review the diff:

```bash
UPDATE_GOLDENS=1 pnpm --filter @satisfactories/fixtures test
```

A golden recorded from different bytes (another SHA-256) fails until re-recorded.

## Your own saves: `fixtures/local/`

Copy any `.sav` into `fixtures/local/` (gitignored). Each one gets the same
import, with no golden: the test checks the report is valid and writes
`fixtures/local/<name>.report.json`, the same shape as the app's "Copy report".
Saves are usually in `%LOCALAPPDATA%\FactoryGame\Saved\SaveGames\` on Windows.

`SATISFACTORIES_FIXTURES_DIR=/some/path` makes both the fetch script and the tests
use another folder, e.g. a shared cache.
