---
# claude-sessions-62i8
title: Share the stamped-file refresh and the list row between stores
status: draft
type: task
priority: normal
tags:
    - refactor
created_at: 2026-12-02T00:32:43Z
updated_at: 2026-12-03T18:08:43Z
parent: claude-sessions-zefk
blocked_by:
    - claude-sessions-6e2d
    - claude-sessions-ggz0
---

## Review

**Refactor: the stamped per-file refresh becomes one shared `refreshStamped`, and the `list` row of one session becomes `sessionRow`.**

**For:** claude-sessions-nmlj (commits store and `commits` output), claude-sessions-l8mo (files store and `files` output) and claude-sessions-kuzt (the same for omp and Codex). Each needs a per-file store refreshed like the message index and prints sessions as `list` does; without this each copies about 100 lines of refresh and the row format.

**Not in this bean:** any new store or command (the beans above); moving the cache modules (claude-sessions-6e2d, a blocker); extending a grown file's index rows (claude-sessions-ggz0, a blocker, which changes `refreshIndex` first).

**Background**: `refreshIndex` in `src/shared/cache/message-index.ts` returns when it cannot read the stored stamps; otherwise it stats every path, skips one it cannot stat, keeps rows whose size, mtime and version match, rebuilds the rest with the stamp taken before the read (after claude-sessions-ggz0, extends a grown file before rebuilding it), prints `Indexing session history…` when more than `NOTICE_FILES` (100) files or `NOTICE_BYTES` (100 MiB) need reading, and after every build deletes rows of known paths not given [E1]. `isCurrent` compares a `StoredStamp` with the string `stampText` builds, and OpenCode's `session-index.ts` imports it too [E4]. `summary-store.ts` repeats the size, mtime and version check in `readRow` over separate columns [E2]. `renderSessionGroups` in `src/output/human.ts` builds each session's row inline [E3].

## The edit

### Commit 1: Share the stamped-file refresh between cache stores

`isCurrent`, `StoredStamp`, `stampText`, `NOTICE_FILES` and `NOTICE_BYTES` move into `cache-db.ts`, which `message-index.ts` already imports, and OpenCode's import of `isCurrent` follows. `refreshStamped(paths, known, version, build, drop)` is extracted from `refreshIndex`: it runs the steps Background lists, with `build(path, stamp)` given the stamp taken before its read and `drop` supplied by the caller. `refreshIndex` calls it with ggz0's `extendFile`, then `indexFile` when that declines, as its `build`, and `readRow` builds a `StoredStamp` from its columns with `stampText` and uses `isCurrent`. Messages, thresholds, concurrency and the order of writes are unchanged. OpenCode's `candidateSessions` keeps its own refresh: its stamps come from OpenCode's database, not a stat.

### Commit 2: Extract the list row of a session

`sessionRow(session)` in `human.ts` returns the row `renderSessionGroups` prints for one session today; `renderSessionGroups` calls it. Output is unchanged.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/shared src/sources src/output` | exit 0 after each commit, unedited |
| `bun run check` | exit 0 |

- [ ] (commit 1) `refreshStamped` over a temp directory with a fake builder: an unchanged file is not rebuilt, a grown one is, a path not given is dropped, a path that cannot be statted is neither rebuilt nor dropped, and the notice prints for 101 small files and for two 60 MB files and not for 100 small files.
- [ ] (commit 2) `sessionRow` of a fixed session equals the row `renderSessionGroups` printed before the change.

### Manual

- `bun src/index.ts list` and `bun src/index.ts search functools` print the same bytes before and after.

---

## Evidence

### Code

**E1.** `src/shared/cache/message-index.ts` `refreshIndex` (lines 306-338) returns when `stamps()` is null, stats every path, re-indexes those whose size, mtime or version differ, prints `Indexing session history…` when `stale.length > NOTICE_FILES || staleBytes > NOTICE_BYTES` (lines 57-59, 326-329), and deletes rows of known paths not given.

**E2.** `src/shared/cache/summary-store.ts` `readRow` returns a row only when its stored size, `mtime_ns` and version equal the file's.

**E3.** `src/output/human.ts` `renderSessionGroups` formats each session's row inline in its loop.

**E4.** `src/shared/cache/message-index.ts` declares `StoredStamp`, `isCurrent` and the private `stampText`; `src/sources/opencode/session-index.ts` imports `isCurrent` from it.
