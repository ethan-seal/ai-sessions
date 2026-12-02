---
# claude-sessions-nrli
title: Spend less of an agent's context on session reads
status: draft
type: epic
priority: normal
created_at: 2026-12-01T21:28:49Z
updated_at: 2026-12-02T00:47:43Z
---

## Review

**Decision: `show` and `search` return the part of a session an agent needs, addressed so it can fetch more.**

- Context budgeting for agent callers: digests, match windows, record addresses, seen-content markers and byte budgets
- An agent reads edits, commands and conclusions instead of whole file dumps, and never receives the same content twice in one investigation
- The full `show` view stays the default for people

**Breaks or can't be undone:** nothing.

**Not in this epic:** model-written per-session summaries (not planned); ranking and grouping hits (beyond-archive epic).

**My choices, unconfirmed:** none at the epic level; each subtask lists its own.

## Subtasks, in order

| Bean | Blocked by | Workable now |
|---|---|---|
| claude-sessions-uegy Address each transcript record and show a slice of one with --records | qgv7 | no |
| claude-sessions-6y69 Print a record address on each search hit | uegy, qgv7 | no |
| claude-sessions-bb6w Show only the turns around a term with show --around | uegy, qgv7 | no |
| claude-sessions-hp6f List Codex custom tool calls in the transcript | none | yes |
| claude-sessions-pt7g Carry tool-call facts on transcript entries | uegy, hp6f, qgv7 | no |
| claude-sessions-kmjd Show a rule-based digest of a session with show --digest | uegy, bb6w, pt7g, qgv7 | no |
| claude-sessions-e6uv Cap show and search output with --max-bytes | uegy, s5wo, bb6w, kmjd, qgv7 | no |
| claude-sessions-ficq Skip tool output already returned with show --seen | uegy, kmjd, e6uv, qgv7, 11l6 | no |
| claude-sessions-he75 Set the search preview width with --snippet | qgv7 | no |
| claude-sessions-wz08 Print search hits one line per session with --compact | 6y69, lbln, ui54, e6uv, qgv7, he75 | no |
