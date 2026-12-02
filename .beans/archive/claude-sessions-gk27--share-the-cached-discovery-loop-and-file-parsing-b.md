---
# claude-sessions-gk27
title: Share the cached discovery loop and file parsing between sources
status: completed
type: task
priority: normal
tags:
    - refactor
created_at: 2026-12-01T21:18:32Z
updated_at: 2026-12-02T21:27:25Z
parent: claude-sessions-rcbm
blocked_by:
    - claude-sessions-6e2d
---

## Review

**Refactor: two steps the Claude source performs for its cache move beside the summary store: `summarizeListed` (list through the store, prune, add each project directory) and `parseSessionFile` (read a file into a `FileSummary`).**

**For:** claude-sessions-f7tz (omp) and claude-sessions-hh26 (Codex), whose discovery and file parsing are the same steps with another record parser and project directory. Without it each copies them: three copies.

**Not in this bean:** omp or Codex calling them (the beans above); the shared file search for `search`, claude-sessions-oi4q.

**Background**: `discoverClaudeSessions` [E1] and `parseClaudeFile` [E2] name no Claude record except through the parser and project-directory functions they call. The project-directory step, `withProjectDir`, is private, returns the Claude-named `ClaudeParse`, and is used by discovery, `searchResult` and `parseClaudeSession`. The store and `isListable` are moved to `src/shared/` by claude-sessions-6e2d.

## The edit

### Commit 1: Share the cached discovery loop

In `src/shared/cache/summary-store.ts`: `withProjectDir(summary, projectDirOf)` returns a non-session summary unchanged and otherwise sets `projectDir` from `projectDirOf(session.cwd, session.backingRef)`; `summarizeListed(store, dir, paths, projectDirOf)` returns `SessionSummary[]`. `discoverClaudeSessions` lists the directory first, as today, then calls `summarizeListed` with the listability it found, `claudeProjectDir` and `FILE_READ_CONCURRENCY` work as in [E1]. `searchResult` and `parseClaudeSession` call `withProjectDir`; the private copy goes. The store's header says it now lists and reads. Output is unchanged.

### Commit 2: Share reading a session file into a summary

`parseSessionFile(path, asRecord, summarize)` in the same module: `asRecord` is `(value: unknown) => R | null`, `summarize` is `(path, records) => SessionFacts | null`. It runs the steps of [E2]. `parseClaudeFile` calls it. The `SUMMARY_VERSION` comment names `parseSessionFile` instead of `readJsonlObjects`, and `readJsonlObjects`'s comment says it gives `[]` for an unreadable file, like an empty one.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/claude src/shared` | exit 0 |
| `bun run check` | exit 0 |

Unchanged: the Claude discovery and summary-store tests pass without edits.

- [ ] (commit 1) `withProjectDir` returns a non-session summary unchanged and sets `projectDir` from `projectDirOf(session.cwd, session.backingRef)`.
- [ ] (commit 1) `summarizeListed` over a store and a temp directory: rows of files no longer listed are dropped; with a directory that cannot be listed none are; each session has the project directory `projectDirOf` gives.
- [ ] (commit 2) `parseSessionFile` with a `summarize` that gives null for no records: a missing file and a mode-000 file (skipped as root) are `unreadable`; an empty file and a file whose `summarize` gives null are `no-session`; otherwise `session`.

### Manual

- Before the change run `XDG_CACHE_HOME=$(mktemp -d) bun src/index.ts list > before.txt`; after each commit run the same into `after.txt`: `diff` prints nothing. Repeat with a cache the old code filled, to check its rows read the same.
- Negative: make `parseSessionFile` read through `readJsonlObjects` locally; the missing-file test fails. Restore it.

---

## Evidence

### Code

**E1.** `src/sources/claude/index.ts` `discoverClaudeSessions` calls `isListable`, then `store.prune(paths)` only when it is true, then `store.summary` per path through `mapConcurrent` at `FILE_READ_CONCURRENCY`, then `withProjectDir`, and keeps the `session` results.

**E2.** `src/sources/claude/index.ts` `parseClaudeFile` calls `readFileBytes`, returns `unreadable` when it is null, parses with `parseJsonlBytes` and `asClaudeRecord`, and returns `no-session` when `parseClaudeRecords` gives nothing.
