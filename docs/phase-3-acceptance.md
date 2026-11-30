# Phase 3 acceptance (track 2: integration)

Re-import → what changed → audit → fix → drafts. This page is the checklist from the Phase 3
handoff, with where each item is proven.

## Checklist

- [x] **Every matching rule and audit type covered by tests; constants exported and documented.**
  `packages/rules/src/reconcile.test.ts` (1a) covers every matching rule and audit type on synthetic
  before/after rows; `MATCH_JACCARD`, `MATCH_SURVIVOR_SHARE`, `SPLIT_SHARE`, `UNASSIGNED_CLUSTER_CM`, `MOVE_THRESHOLD_CM` and the rate epsilons are
  exported and described in `packages/rules/README.md`. Track 2 adds
  `packages/snapshot-store/src/worker/audit.engine.test.ts`: the same rules through the worker on
  two snapshots written in a row (the previous one read through `ATTACH`), raising `line_split`,
  `line_empty`, `line_unmatched`, `orphaned_override`, `link_orphaned`, `link_unconfirmed`,
  `ambiguous_storage`, `unwired_machine` and `unassigned_machine` live.
- [x] **Fingerprint stability.** The rules tests re-run unchanged input (same items), dismiss
  (hidden) and change (new fingerprint). End to end, `apps/web/e2e/reimport.spec.ts` reloads after
  acting on every card (badge stays 0) and re-imports B (import says unchanged, badge stays 0).
- [x] **Change summary and tray working end to end with synthetic before/after.**
  `apps/web/e2e/reimport.spec.ts`: import A, link it, draw a factory, confirm three lines and a
  belt link; import B (synthetic variant c); the What changed step lists the factory; Review opens
  the overview; the tray shows the expected types; Show on map highlights a split line; every card
  is acted on; reload; re-import B.
- [ ] **Real before/after pair: PENDING.** Rob is making one in early December (move one machine,
  delete one, add one). When it exists, run on his PC:

  ```
  pnpm --filter @satisfactories/rules report:diff a.sav b.sav
  ```

  CeedaPak and L33 aren't in the cloud workspace, so no real save ran in this phase.
- [x] **Perf numbers reported.** See below.
- [x] **Drafts save/restore round trip; export/import includes drafts.** `apps/web/e2e/drafts.spec.ts`
  (save, change, restore, state matches, `restoreDraft` in the command log);
  `packages/decisions-store/src/exportImport.test.ts` round-trips drafts through export and import.
  With track 2 a restore is a decisions commit, so reconcile reruns 300 ms after it.
- [x] **Manual UI parity.** The manual plan, pins, routes and stations aren't touched by Phase 3:
  the audit runner only reads decisions and the snapshot, and the existing e2e suites for the map
  shell, shapes and manual layers pass unchanged.
- [x] **D-P3a documented.** `link_orphaned` in `packages/model/src/derived/types.ts` and in
  `packages/rules/README.md`. Types only; no table or schema changed.

## Perf

Measured in the cloud workspace (headless Chromium, Linux), **not on Rob's M5**, with synthetic
saves; the handoff's targets are for CeedaPak on the M5, so these are indicative. Run with
`AUDIT_PERF=1 pnpm --filter web exec playwright test e2e/reimport.spec.ts -g perf`
(`AUDIT_PERF_N`, `AUDIT_PERF_DISTRICTS` change the size).

150,000 buildables, 100 synthetic factory districts, 823 audit items after the re-import
(variant a, then variant c). Times are the page's round trip to the worker unless marked.

| Step | Target | Measured |
|---|---|---|
| Reconcile after re-import B (includes B's derive, 461 ms in the worker) | < 1 s | 768 ms |
| Diff current vs previous after re-import (worker) | < 1 s | 139 ms |
| Per-factory change summaries after re-import | (none) | 113 ms |
| Reconcile on A after a decisions change (derive cached) | < 1 s | 316 ms |
| Review overview open, 823 items, to the next frame | < 200 ms | 19 ms |
| **Cold start** (reload, nothing in memory): reconcile, of which read and derive | < 1 s | 8.6 s, 7.0 s |
| **Cold start**: diff (reads the previous snapshot through `ATTACH`) | < 1 s | 6.7 s |

The re-import path meets the targets because nothing is read back: the new snapshot derives from
the rows the import just wrote, and the previous snapshot's derive is the one already in memory.
The cold start misses them: after a reload both snapshots are read from SQLite (about 6.5 s per
150k-row snapshot in this browser, against about 1.3 s in Node for the same read). It runs once
per app load, in the worker; the badge appears when it ends. Other worker calls made meanwhile
wait for it.
For scale, CeedaPak on Rob's PC derived in 124 ms with about 2,600 production machines, so these
synthetic saves are large. Rob's M5 run on CeedaPak is still to do.

The tray inside a factory panel pages its cards per group (as the overview does), so it renders
the same way.

## How track 2 runs it

- **Worker:** `diffCurrentPrevious()` attaches the previous snapshot file and diffs it against the
  current one by buildable key; `factoryChangeSummaries(slice)` restricts that to each factory's
  members (before and after) with line rate deltas; `reconcile(slice)` runs `rules.reconcile` on
  the current snapshot's derive. The main thread sends the slim decisions slice.
- **Triggers** (`apps/web/src/audit/useAuditRunner.ts`): app load and opening a linked world
  (now), a finished import (now, for whichever world the save is linked to, open or not), any
  decisions commit (300 ms after the last). Runs never overlap; a run that finds the store moved to
  another save keeps nothing and tries once more.
- **Cache** (`apps/web/src/audit/runner.ts`): per world by (current snapshot id, last
  `command_log.seq`, the tab's commit counter). In the worker: one derive per snapshot; on a
  write, the new snapshot derives from the rows it was just given and the old current's derive
  becomes the previous view, so a re-import reads nothing back. After a reload both are read
  once.
- `?mockAudit=1` still shows the 1c fixtures and turns the runner off.
