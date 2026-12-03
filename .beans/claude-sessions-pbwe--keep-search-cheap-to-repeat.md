---
# claude-sessions-pbwe
title: Keep search cheap to repeat
status: todo
type: epic
priority: normal
created_at: 2026-12-01T21:28:49Z
updated_at: 2026-12-03T18:04:59Z
---

## Review

**Decision: a grown session file costs only its new lines, and running the same search again prints the same output.**

- When a session file grows, search reads only the lines added since the last search, and the same search always prints exactly the same text, so an agent that repeats a query pays less for it
- Searching during a live session stays fast; an agent re-running a search sees the same output, starting the same way
- Results do not change, only cost

**Breaks or can't be undone:** nothing; the cache directory stays safe to delete.

**Not in this epic:** caching and indexing omp, Codex and OpenCode (claude-sessions-rcbm); cached model-written digests (not planned).

**My choices, unconfirmed:** none at the epic level; each subtask lists its own.

## Subtasks, in order

| Bean | Blocked by | Workable now |
|---|---|---|
| claude-sessions-ggz0 Read only the new lines of a session file that has grown | 6e2d | no |
| claude-sessions-lzrl Print sessions in the same order on every run | qgv7 | no |
