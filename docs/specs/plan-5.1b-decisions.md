# Phase 5.1b — open decisions, ready to approve

**Status:** Proposed 2026-12-04, waiting on Rob. Companion to `plan-layer-design-5.0.md` §9.
**Decided already:** D1–D4 (Dec 3) and D7 (Dec 4).
**How to answer:** "Take your picks", or list the ones you'd change (e.g. "all but D11: don't wait").

Numbers below are from the 5.1a shadow report on the Northern Stretch sample (`plan:report -- --sample`): 85 v10 ids, 0 missing, 7 D7 folds, nameplate parity 0 deltas over 40 cells, 0 uncommitted factories, 30 metric snapshots. Run it on L33 Andarr and CeedaPak exports to see yours.

| # | Question, in plain words | Options | Pick | The catch |
|---|---|---|---|---|
| **D5** | When the plan is the truth, does it still warn "this line is starved" the way the old editor does? | **A.** Port today's feed engine (claims, least-supplied input, delivery pauses) onto the plan tables. **B.** Nameplate only: each line shows its full rate, no shortage math | **A** | Cutover now needs `planFlows` (5.3) done first, because the parity check has to compare feed efficiency too. 5.1b can't ship before it |
| **D6** | Should planned rates come from the same class reference as the save, instead of the old game-data JSON? | **A.** Switch at cutover, list every changed number in the report. **B.** Keep the old JSON for plans | **A** | A planned number can move. On Northern Stretch none did (0 of 40), so expect few or none on yours |
| **D8** | You have edits since your last Commit. What happens to them at cutover? | **A.** Keep your current edits as the plan, and save the last Commit as one draft ("Last commit (before the plan update)"). **B.** Keep only the last Commit. **C.** Keep only the current edits | **A** | One extra draft per world that had uncommitted edits. Nothing is lost either way |
| **D9** | Commit goes away. What keeps the history of your resource numbers? | **A.** Freeze the plan history as it is, and start recording a balance snapshot on each save import. **B.** Snapshot the plan each time you save a draft | **A** | The per-import history is new work (4.2's follow-up), not part of 5.1b. Until it lands, history stops growing at cutover |
| **D10** | How does a planned line get tied to the save line you built for it? | **A.** Suggest a match when exactly one planned and one save line share a factory and recipe; you confirm. **B.** Match automatically. **C.** Only by hand | **A** | One tap per line. Per-recipe Compare works without any matching |
| **D11** | Factory pins move from "percent of the map image" to world cm at cutover. Wait for your calibration redo first? | **A.** Wait; pins convert with the good calibration. **B.** Convert now with the wiki bounds | **A** | Cutover waits on a desktop session. In practice it waits on 5.2 and 5.3 anyway, which take longer than the redo |
| **D12** | Is cutover something you click (after saving an export), or does it just happen? And how close is "on plan" in Compare? | **A.** You click it, export first; tolerance 1% of plan or 0.5/min, whichever is larger (0.05 machines). **B.** Automatic on update | **A** | If you never click, the old editors stay. I'd add a gentle banner until you do |
| **D13** | After cutover, keep the frozen old plan data inside each world? | **A.** Keep it until you ask for a cleanup. **B.** Delete it once the plan tables are written | **A** | A bit more storage and a bigger export. It's what makes "Rebuild plan from the old data" possible |
| **D14** | Can you still plan trains, trucks and drones in a world linked to a save? | **A.** Yes, in both kinds of world; transport Compare waits for 4.1. **B.** Only in plan-only worlds | **A** | A save-linked world shows planned stations next to the save's own until 4.1 matches them |

## What changes if you pick differently

- **D5 = B** removes the `planFlows` port from 5.3 and lets cutover follow 5.2 directly, but the plan loses shortage warnings.
- **D8 = B or C** drops either your uncommitted edits or your last Commit at cutover; the backup still has both.
- **D11 = B** lets cutover happen before the calibration redo; pins may land a little off and need moving.
- **D12 = B** switches every world on the first load after the update. The in-database backup still runs, but you don't get to save an export file first.

## Not a decision, but follows from these

- 5.1b ships **with** the 5.2 editors (D3), so the switch can't be clicked before 5.2 lands, whatever is picked here.
- The groundwork on the 5.1b branch (empty plan stores, backup and report stores, the dry run, the parity tests) doesn't depend on any of these.
- The golden tests found that the Northern Stretch template reuses one allocation id (`at_rip_modular`) on two lines. The conversion now renames the second one (`at_rip_modular__2`) and lists it in the report. Worlds started from the template likely have the same.
