---
# claude-sessions-6e2d
title: Move the cache layer out of the Claude source
status: completed
type: task
priority: normal
tags:
    - refactor
created_at: 2026-12-01T20:48:26Z
updated_at: 2026-12-02T20:58:32Z
parent: claude-sessions-rcbm
---

## Review

**Refactor: the SQLite cache modules (`cache-db.ts`, `summary-store.ts`, `message-index.ts`, `summary-store.test.ts`) move from `src/sources/claude/` to `src/shared/cache/` with source-neutral headers, each source gets its own cache file through `sourceCacheFile(source)`, and `isListable` moves to `src/shared/fs.ts`.**

**For:** claude-sessions-gk27 (the shared discovery loop), claude-sessions-f7tz and claude-sessions-hh26 (summary caches for omp and Codex) and claude-sessions-oi4q (the shared file search). Each imports the store and the index, needs a cache file of its own, and must not import from the Claude source.

**Not in this bean:** omp or Codex using the modules (the beans above).

**Background**: the store and the index take their file, parser or text function and version as arguments and import nothing Claude-specific [E4], yet live under `src/sources/claude/`. A store's `prune` and an index's `refresh` delete every row whose path is not among the paths they are given [E1], so two sources sharing one cache file would each delete the other's rows. `SESSION_CACHE_FILE` names one file and only the Claude source uses it [E3]. `isListable`, private to the Claude source, makes discovery and search skip the deletion when the top directory cannot be listed [E2]; a nested directory that cannot be listed still loses its rows, which costs a rebuild and no wrong result.

## The edit

### Commit 1: Move the cache modules to `src/shared/cache/`

A move: the four files change directory and every importer follows. `message-index.test.ts` and `search.test.ts` stay; they use Claude's generator and `searchedText`. Only comments change, to state each contract where the code is: the headers name no Claude function and say a source whose files are rewritten must change their size or nanosecond mtime (rule 2); `summary-store.ts` says a row is never written for `unreadable` and that `parse` must give facts without `projectDir`, which the type does not reject; `TextOf` says it must give every string the source's pick tests, or a match is dropped silently; rule 2 of `message-index.ts` says the pick keeps its per-line prefilter; `prune` and `refresh` say a cache file serves one source.

### Commit 2: Name each source's cache file

`sourceCacheFile(source: Source)` in `src/shared/paths.ts` replaces `SESSION_CACHE_FILE`: `sessions.sqlite` for `claude`, `<source>.sqlite` for every other source, in the directory `SESSION_CACHE_FILE` is in today. Its comment says why one file per source, and that Claude's name stays because renaming it rebuilds the index. The Claude source calls it. README's configuration section and the `paths.ts` comment stop describing one file.

### Commit 3: Move `isListable` to `src/shared/fs.ts`

`isListable(dir)` moves, exported; the Claude source imports it.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test` | exit 0 |
| `bun run check` | exit 0 |

The existing suite passes with only import paths edited.

- [ ] (commit 2) `sourceCacheFile`: `claude` gives a file named `sessions.sqlite`, every other source a different file named `<source>.sqlite`, all four in one directory.

### Manual

- Claude history here holds over 100 session files, so a rebuild prints `Indexing session history…`. Run `bun src/index.ts search functools` once before the change and once after commit 3: no message on stderr and identical output; the cache file was reused.
- Negative: name Claude's file `claude.sqlite` locally; the second run prints the message. Restore it.

### Code review

With the change, nothing under `src/shared/cache/` imports from `src/sources/`.
```sh
rg -l 'sources/' src/shared/cache
```
→ exit 1

---

## Evidence

### Code

**E1.** `src/sources/claude/summary-store.ts` `prune` deletes the rows of every stored path not given, and `src/sources/claude/message-index.ts` `refresh` drops the rows of every path not given.

**E2.** `src/sources/claude/index.ts` `isListable` is a private function that reads a directory and says whether that worked; discovery and search call it on `projectsDir` before dropping rows.

### Lists

**E3.** `SESSION_CACHE_FILE` is defined once in `paths.ts` and used only in `src/sources/claude/index.ts`.
```sh
rg -c SESSION_CACHE_FILE src | sort
```
```expect
src/shared/paths.ts:1
src/sources/claude/index.ts:2
```

**E4.** The three cache modules and their test import nothing from `./index` and no generator.
```sh
rg -l 'from "\./index"|generated-history' src/sources/claude/cache-db.ts src/sources/claude/summary-store.ts src/sources/claude/message-index.ts src/sources/claude/summary-store.test.ts
```
→ exit 1
