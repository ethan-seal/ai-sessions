---
# claude-sessions-62i8
title: Share the stamped-file refresh and the list row between stores
status: draft
type: task
tags:
    - refactor
created_at: 2026-12-02T00:32:43Z
updated_at: 2026-12-02T00:32:43Z
parent: claude-sessions-zefk
blocked_by:
    - claude-sessions-6e2d
---

## Review

**Refactor: the stamped per-file refresh (stat, keep current rows, rebuild the rest, drop paths not given, notice past 100) becomes one shared `refreshStamped`, and the `list` row of one session becomes `sessionRow`.**

**For:** claude-sessions-nmlj (commits store and `commits` output), claude-sessions-l8mo (files store and `files` output) and claude-sessions-kuzt (the same for omp and Codex). Each needs a per-file store refreshed like the message index and prints sessions as `list` does; without this each copies about 100 lines of refresh and the row format.

**Not in this bean:** any new store or command (the beans above); moving the cache modules (claude-sessions-6e2d, the blocker).

**Background**: after claude-sessions-6e2d the cache modules live in `src/shared/cache/`. `refreshIndex` in `message-index.ts` stats every path, keeps rows whose size, mtime and version match, rebuilds the rest, deletes rows of paths it is not given, and prints `Indexing session history…` when more than `NOTICE_THRESHOLD` (100) files need reading [E1]. `summary-store.ts` repeats the size, mtime and version check in `readRow` [E2]. `renderSessionGroups` in `src/output/human.ts` builds each session's row inline [E3].

## The edit

### Commit 1: Share the stamped-file refresh between cache stores

`isCurrent` and `NOTICE_THRESHOLD` move into `cache-db.ts`. `refreshStamped(paths, known, version, build, drop)` is extracted from `refreshIndex`: it stats each path, builds the ones not current, drops known paths not given, and prints the notice past the threshold. `refreshIndex` calls it, and `readRow` uses `isCurrent`. Messages, thresholds and the order of writes are unchanged.

### Commit 2: Extract the list row of a session

`sessionRow(session)` in `human.ts` returns the row `renderSessionGroups` prints for one session today; `renderSessionGroups` calls it. Output is unchanged.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/shared src/sources src/output` | exit 0 after each commit, unedited |
| `bun run check` | exit 0 |

- [ ] (commit 1) `refreshStamped` over a temp directory with a fake builder: an unchanged file is not rebuilt, a grown one is, a path not given is dropped, and the notice prints past 100 stale files and not at 100.
- [ ] (commit 2) `sessionRow` of a fixed session equals the row `renderSessionGroups` printed before the change.

### Manual

- `bun src/index.ts list` and `bun src/index.ts search functools` print the same bytes before and after.

---

## Evidence

### Code

**E1.** `src/sources/claude/message-index.ts` `refreshIndex` stats every path, re-indexes those whose size, mtime or version differ, deletes rows of known paths not given, and prints `Indexing session history…` when more than `NOTICE_THRESHOLD` files are stale.

**E2.** `src/sources/claude/summary-store.ts` `readRow` returns a row only when its stored size, mtime and version equal the file's.

**E3.** `src/output/human.ts` `renderSessionGroups` formats each session's row inline in its loop.
