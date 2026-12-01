---
# claude-sessions-dmt8
title: Match the omp archive's search and scope
status: draft
type: epic
priority: normal
created_at: 2026-12-01T21:28:49Z
updated_at: 2026-12-01T21:56:42Z
---

## Review

**Decision: `search` and `list` gain the query, scope and output controls omp's `archive` has.**

- Feature parity with omp's `archive` eval namespace, minus titles, recaps and prompt history (not planned)
- An agent gets machine-readable records, multi-word queries, any project scope and a result limit from one call
- Default output for a bare `ai-sessions search <term>` stays as it is

**Breaks or can't be undone:** nothing.

**Not in this epic:** titles, recaps and prompt history (not planned); indexing more sources (claude-sessions-rcbm); the library API the JSON records come from (library epic).

**My choices, unconfirmed:** none at the epic level; each subtask lists its own.

## Subtasks, in order

| Bean | Blocked by | Workable now | Reviewed |
|---|---|---|---|
| claude-sessions-o0r9 Search with AND words, quoted phrases, OR and exclusions | oi4q, 3zbg, 50oq, 9ccm, qgv7 | no | yes |
| claude-sessions-14tv Search several queries in one call and merge their hits by session | o0r9, oi4q, 3zbg, 50oq, lbln, qgv7 | no | yes |
| claude-sessions-8i0q Scope list and search to a project with --project and --all | ui54, 9ccm, qgv7 | no | yes |
| claude-sessions-s5wo Limit search results with --limit | lzrl, lbln, qgv7 | no | yes |
| claude-sessions-amk0 Choose the search order with --sort time or hits | lzrl, lbln, s5wo, qgv7 | no | yes |
| claude-sessions-vcxu Print list, search and show as JSON or JSONL | qgv7, lbln, uegy, 6y69 | no | yes |
