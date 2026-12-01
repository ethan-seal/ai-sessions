---
# claude-sessions-pbwe
title: Keep search cheap to repeat
status: draft
type: epic
priority: normal
created_at: 2026-12-01T21:28:49Z
updated_at: 2026-12-01T21:49:29Z
---

## Review

**Decision: a grown session file costs only its new lines, and repeated calls print identical bytes.**

- Incremental indexing for append-only JSONL, and deterministic output for model prompt caches
- Searching during a live session stays fast; an agent re-running a query gets a byte-identical prefix
- Results do not change, only cost

**Breaks or can't be undone:** nothing; the cache directory stays safe to delete.

**Not in this epic:** caching and indexing omp, Codex and OpenCode (claude-sessions-rcbm); cached model-written digests (not planned).

**My choices, unconfirmed:** none at the epic level; each subtask lists its own.

## Subtasks, in order

| Bean | Blocked by | Workable now | Reviewed |
|---|---|---|---|
| claude-sessions-ggz0 Index only the appended lines of a grown Claude session file | 6e2d | no | yes |
| claude-sessions-lzrl Print sessions in the same order on every run | none | yes | yes |
