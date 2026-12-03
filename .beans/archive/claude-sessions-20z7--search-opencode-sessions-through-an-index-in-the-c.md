---
# claude-sessions-20z7
title: Search OpenCode sessions through an index in the cache
status: completed
type: task
priority: normal
created_at: 2026-12-03T16:28:32Z
updated_at: 2026-12-03T17:14:52Z
parent: claude-sessions-rcbm
blocked_by:
    - claude-sessions-xd0p
---

## Review

**Decision: OpenCode search answers from an index in the cache, brought up to date for any session OpenCode marks as changed, and dropped for any deleted session.**
- Why: searching OpenCode 2 without an index takes 343 to 410 ms per search, because its replies are buried in 172 MB of other message data; checking which sessions changed or were archived takes under 1 ms [E1].
- In all six kinds of edit tested (claude-sessions-mnf1), OpenCode marked the session changed every time its text changed, and only after the change was saved [E1].

**Breaks or can't be undone:** a new cache file beside the others; deleting the cache directory is safe. The existing message index rebuilds once (commit 1).

**Not in this bean:** showing or searching OpenCode 2 sessions at all (claude-sessions-xd0p, which this waits on).

## The edit

### Commit 1: Key the message index by an opaque key and stamp

Behaviour-preserving, `src/shared/cache/message-index.ts`, which is tied to files today (`message_files` `path`, `size`, `mtime_ns`; `stampOf`; byte offsets). `message_files` becomes `(key TEXT UNIQUE, stamp TEXT, version)`. A core function takes `(key, stamp, rows of {text, locator})` and replaces that key's rows in one transaction; another returns `Map<key, {stamp, version, locators}>` for a term. `refreshIndex`, `indexFile`, `messageRows` and `isCurrent` stay as the file adapter (key = path, stamp = `size:mtimeNs`, locator = byte offset), so `IndexedFile` and `searchFileTree` see the same values. Kept as they are: `createIndex`'s FTS5 table, `matchingRows`, `readCandidates`, the `ROWS_PER_FILE` ranges with `removeRows` and `removeFile`, `indexCanAnswer`.

### Commit 2: Index OpenCode 2 sessions

Stamps: `SELECT id, time_updated, time_archived FROM session_v2`. Call the core with key = session id and stamp = `time_updated`, drop sessions whose row is gone through `removeFile`, and filter archived sessions with the same query instead of storing archive state. The text is the three places claude-sessions-xd0p reads; a database OpenCode 2 has not migrated keeps xd0p's scan. claude-sessions-6e2d and claude-sessions-oi4q, which claude-sessions-mnf1 named as blockers, are completed.

## Verify

| Command | Expect |
|---|---|
| `bun run check` | exit 0 |

- [ ] (commit 1) The existing tests of `src/shared/cache` pass unchanged.
- [ ] (commit 2) Index and scan return the same OpenCode sessions over a generated database after adding, changing, archiving and deleting sessions.

---
## Evidence

**E1.** claude-sessions-mnf1's answer, 2026-12-03.
