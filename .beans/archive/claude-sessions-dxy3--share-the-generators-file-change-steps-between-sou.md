---
# claude-sessions-dxy3
title: Share the generators' file-change steps between sources
status: completed
type: task
priority: normal
tags:
    - refactor
created_at: 2026-12-02T21:54:30Z
updated_at: 2026-12-02T22:59:46Z
parent: claude-sessions-rcbm
---

## Review

**Refactor: `deleteFile`, `appendRecords`, `rewriteSameSize`, `fileAt` and `renderedSize` move from the Claude, omp and Codex generators into `src/shared/generated-history.ts`; the three `byPath` test helpers become one.**

**For:** the duplication claude-sessions-255e's review confirmed and claude-sessions-dq9u then copied a third time: the generators' file-change steps match line for line except for the record builder and the first-prompt functions.

**Not in this bean:** `promptOf`, `withPromptText`, `renderRecord` and the record builders, which depend on each source's record shape; the steps that add files, which differ per source.

**Background**: The shared engine owns the `Rng`, the world and the step loop. Its `HistoryFile` names only `records` with their `words` [E1]. Each generator keeps its own `FileSpec` (`path`, `id`, `records`, and source fields) and writes its own copies of five functions [E2, E4]. They differ in the record builder `appendRecords` calls and in how `rewriteSameSize` reaches the first prompt; each renders records through its own `renderRecord` [E3]. `byPath` sorts sessions by `backingRef`, as `stateAfter` does, in each source's test file [E5].

## The edit

### Commit 1: Share the file-change steps, starting with Claude's

In `src/shared/generated-history.ts`: `HistoryFile` also carries `path` and `id`, and its records are generic. The module exports `deleteFile`, `appendRecords(world, newRecord, render)` and `rewriteSameSize(world, prompts)` as step runners over any world, where `newRecord(file)` builds one record (Claude's passes the file), `render(records)` is the source's text for a file, and `prompts` gives a record's first prompt text, replaces it, and renders records. `renderedSize` and `fileAt` move with them. It also exports a `backingRef` comparator of sessions, which `byPath` becomes; `stateAfter` uses it.

Claude's generator and `src/sources/claude/index.test.ts` call these; their private copies go. Each runner makes the same `rng` draws in the same order and returns the same description as today.

Add `src/shared/generated-history.test.ts` for the three runners over a one-record-kind world.

### Commit 2: Use them in the omp generator

Same replacement in `src/sources/omp/generated-history.ts` and `src/sources/omp/index.test.ts`.

### Commit 3: Use them in the Codex generator

Same replacement in `src/sources/codex/generated-history.ts` and `src/sources/codex/index.test.ts`.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/shared src/sources` | exit 0 |
| `bun run check` | exit 0 |

Unchanged: the three sources' generated discovery and search tests pass without edits to their assertions after every commit.

- [ ] (commit 1) `appendRecords` writes the records `newRecord` gave to the file and adds them to the world's file; `deleteFile` removes the file and its entry; `rewriteSameSize` leaves the file's byte size unchanged and its content different, and returns null when no file has a prompt.

### Manual

- Before commit 1, write each generator's `description`, `sessions` and `words` (as `word`, `role`, `session.id`) for every step of seeds 1–40 to `/tmp/before-<source>.json` with `bun -e`, replacing `world.root` with `<root>` in every string: the random root name is in `backingRef`, `projectDir` and descriptions. Run the old code twice first: `diff` prints nothing. After each commit write `/tmp/after-<source>.json` the same way: `diff` prints nothing for the sources the commit changed. The old code is gone afterwards, and the generated tests do not pin the draw order.
- Negative: in the shared `appendRecords` draw the record count before the file index; the diff is not empty. Restore it.

## Do not

- Do not change the order or number of `rng` draws in any runner. Every seed then replays a different history and the tests still pass.

---

## Evidence

### Code

**E1.** `src/shared/generated-history.ts` `HistoryFile` is `records` whose items carry `words`, and the module exports no `deleteFile`, `appendRecords`, `rewriteSameSize`, `fileAt` or `renderedSize`.

**E2.** `src/sources/claude/generated-history.ts`, `src/sources/omp/generated-history.ts` and `src/sources/codex/generated-history.ts` each define `FileSpec` with `path`, `id` and `records`, and each defines `appendRecords`, `deleteFile`, `rewriteSameSize`, `fileAt` and `renderedSize`.

**E3.** The three `deleteFile` and `fileAt` bodies are the same. `appendRecords` differs in its `buildRecord` call: Claude's passes the file, `KIND_WEIGHTS` and `false`, the others pass `APPEND_KIND_WEIGHTS`. `rewriteSameSize` differs in its `promptOf` guard (none in Claude's, `isUserSpec` in omp's, `isPromptSpec` in Codex's) and in the record type `withPromptText` takes; `promptOf` already returns null for any other record, so a guard never fires. `appendRecords`, `rewriteSameSize` and `renderedSize` render through the source's `renderRecords`.

### Lists

**E4.** Three generators define the five functions today; after the change none does: `rg -l -g generated-history.ts '^function (deleteFile|fileAt|appendRecords|rewriteSameSize|renderedSize)\(' src/sources | wc -l` → prints `3`, after prints `0`

**E5.** The three `byPath` bodies are the same, a `backingRef` comparison, and three test files define it today: `rg -l 'function byPath' src | wc -l` → prints `3`, after prints `0`
