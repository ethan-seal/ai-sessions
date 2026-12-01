---
# claude-sessions-rcbm
title: Cache and index every source's history
status: draft
type: epic
priority: normal
created_at: 2026-12-01T20:48:26Z
updated_at: 2026-12-01T21:21:17Z
---

## Review

**Decision: omp and Codex sessions get the cache Claude Code sessions have; OpenCode waits on a finding.**

- Each gets a per-file summary cache for `list` and a trigram index for `search`; OpenCode has no files to stamp
- Each source keeps its own cache file beside Claude's (`omp.sqlite`, `codex.sqlite`); results do not change, only speed
- The gain is large for omp and small for Codex, whose `list` already comes from its state database (table below)
- Each source gets a seeded generator of session directories for tests, so every cached or indexed answer is compared with a fresh scan

**Breaks or can't be undone:** nothing. Two new cache files; deleting the cache directory is safe.

**Not in this epic:** OpenCode caching or indexing, until claude-sessions-mnf1 is answered; the Claude style nits the review rounds left (duplicate `asObject` and `stringValue` in the Codex and omp sources, `messageRows` pushing to an outer array), not planned.

**My choices, unconfirmed:** a cache file per source, Claude's keeping `sessions.sqlite`; the indexing notice also fires past 100 MB (claude-sessions-3zbg); Codex's two beans filed although the measured gain is small, because the epic's aim is every source.

## Measured state, 2026-12-01

| Source | `list` today | `search functools` today |
|---|---|---|
| Claude Code (cached) | 224 ms | 344 ms |
| omp (96 files, 972 MB) | 851 to 1,000 ms | 1,032 to 1,090 ms |
| Codex with state database | 1 to 3 ms | 126 to 149 ms |
| Codex without it (copy of the rollouts) | 216 to 358 ms | 393 to 409 ms |
| OpenCode | 25 to 28 ms | 213 to 345 ms |

## Subtasks, in order

| Bean | Blast radius | Workable now |
|---|---|---|
| claude-sessions-6e2d Move the cache layer out of the Claude source | file moves, comments and one path helper | yes |
| claude-sessions-qyfs Share the generated-history engine between sources | Claude's test generator | yes |
| claude-sessions-gk27 Share the cached discovery loop and file parsing between sources | Claude `list` | after claude-sessions-6e2d |
| claude-sessions-oi4q Share the index-or-scan file search between sources | Claude `search` | after claude-sessions-6e2d |
| claude-sessions-255e Make the omp source testable against generated session trees | tests, omp project directory | after claude-sessions-qyfs |
| claude-sessions-dq9u Make the Codex source testable against generated rollout trees | tests, a Codex constructor | after claude-sessions-qyfs |
| claude-sessions-f7tz Cache omp session summaries in SQLite | omp `list`, `show`, `resume` | after claude-sessions-6e2d, claude-sessions-gk27, claude-sessions-255e |
| claude-sessions-3zbg Search omp sessions through a trigram index in the cache | omp `search`, tool-call matching, the indexing notice | after claude-sessions-f7tz, claude-sessions-oi4q |
| claude-sessions-hh26 Cache Codex rollout summaries in SQLite | Codex `list` without a database | after claude-sessions-6e2d, claude-sessions-gk27, claude-sessions-dq9u |
| claude-sessions-50oq Search Codex sessions through a trigram index in the cache | Codex `search` | after claude-sessions-hh26, claude-sessions-oi4q |
| claude-sessions-mnf1 OpenCode sessions have no stamp that tells search an index row is stale | none: a question | yes |

## Shared hazards

- A summary row never holds the project directory; it is computed when a row is read.

## Acceptance for the whole arc

- `bun run check` → exit 0.
- `bun src/index.ts list` and `search functools` print the same sessions before and after the arc; the second `list` and `search` over omp are at least three times faster.
- `ls ~/.cache/ai-sessions` shows `sessions.sqlite`, `omp.sqlite` and `codex.sqlite`.
