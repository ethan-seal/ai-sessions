---
# claude-sessions-qyfs
title: Share the generated-history engine between sources
status: completed
type: task
priority: normal
tags:
    - refactor
created_at: 2026-12-01T21:18:32Z
updated_at: 2026-12-02T21:03:01Z
parent: claude-sessions-rcbm
---

## Review

**Refactor: the parts of `src/sources/claude/generated-history.ts` that name no Claude record move to a module every source's generator imports: `Rng`, `historySeeds`, `HistoryState`, `PlantedWord`, and the step driver, generic over a source's file spec.**

**For:** claude-sessions-255e (omp) and claude-sessions-dq9u (Codex), whose generators supply only their step runners, record builders and an `expectedSession(file)` callback. Without it each copies the driver.

**Not in this bean:** the omp and Codex generators (the beans above).

**Background**: `claudeHistory` makes a temporary root with `dispose()`, runs `stepsOf`, and `applyStep` sorts the expected sessions by `backingRef` and collects each file's planted words into a `HistoryState`; `applyRandomChange` picks a step kind by weight and drops a runner that returns null; a planter attaches at most one word to a record's strings. Of Claude's record fields these read only each file's `records[].words`; the step runners, record builders, renderers and `expectedSession` read the rest [E1]. Four names the driver builds on are defined in that file today [E2].

## The edit

### Commit 1: Move the generator engine to a shared module

The shared module holds `Rng`, `historySeeds`, `HistoryState`, `PlantedWord`, `Planter` and its word, id and timestamp helpers, the step loop, and a driver that takes a first runner (Claude's `addSession`), a table of weighted runners in today's key order, and `expectedSession(file)`. Its world holds `rng`, `root`, `files`, `usedIds` and `usedWords`; Claude's keeps `projectsDir`, `hyphenatedDirExists` and `nextCwd`, and its `expectedSession` closes over it. A file spec has `records` with `words`. Root setup is a hook inside the cleanup `try`: `claudeHistory` keeps its `claude-history-` prefix, `assertRootDecodes` and `projects` directory. Draws from `rng` are unchanged in number and order. Importers of the moved names follow. The driver's comment says runners write only under the root and never read a real source directory.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/claude` | exit 0 |
| `bun run check` | exit 0 |

### Manual

- Before the change, write for seeds 1 to 12 every step's description, sessions and words from `claudeHistory` to a JSON file with `bun -e`, replacing the temporary root (`dirname(history.projectsDir)`) with `<root>` in every string. Write it twice: `diff` prints nothing. After the change write it again: `diff` against the first prints nothing.
- Negative: change the weights table locally; the diff is not empty. Restore it.

### Code review

- `git diff --color-moved` shows the engine's code moved, not rewritten.

---

## Evidence

### Code

**E1.** `src/sources/claude/generated-history.ts` `claudeHistory`, `stepsOf`, `applyRandomChange`, `newPlanter`, `Rng`, `historySeeds` and the `HistoryState` and `PlantedWord` types read no Claude record's fields; `applyStep` reads only `records[].words` of each file and calls `addSession` for step 0; `expectedSession`, `rewriteSameSize` and the renderers read the rest.

### Lists

**E2.** `src/sources/claude/generated-history.ts` defines the four shared names.
```sh
grep -cE "class Rng|export function historySeeds|export interface HistoryState|export interface PlantedWord" src/sources/claude/generated-history.ts
```
→ prints `4`, after prints `0`
