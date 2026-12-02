---
# claude-sessions-3uqb
title: Collapse resumed and forked sessions into one family in list and search
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:44:15Z
updated_at: 2026-12-02T00:40:32Z
parent: claude-sessions-zefk
blocked_by:
    - claude-sessions-qgv7
---

## Review

**Decision: `list` and `search` show a resumed or forked session and its related sessions as one entry, the newest; `--no-collapse` shows each.**
- A resumed Claude Code session that starts by repeating an earlier session's messages joins that session's family. An omp fork joins the session it was forked from. Codex and OpenCode forks are helper sessions that start fresh, so they stay separate [E3].

| Situation | What you'll see |
|---|---|
| `list`, a family of three sessions | One row, the most recently active member, ending ` · 2 related sessions` |
| `search`, a term in two members | One result, for the newest member that matches, then `    also in 1 related session: 6d9a7f04` |
| `list --no-collapse`, `search --no-collapse` | Every session, as today |
| `show` or `resume` with a hidden member's id | That session, as today |

**Breaks or can't be undone:** nothing stored beyond one more field in each cached summary; `list` and `search` print fewer rows, and counts change. The first run parses every session file again.

**Not in this bean:** a continuation of a Claude session, whose first message names the earlier id and which repeats nothing (Resumed Claude sessions are listed under the id of the session they continue); the order and cap of results, where collapsing comes first (claude-sessions-s5wo, claude-sessions-lbln).

**My choices, unconfirmed:** collapsed by default; the newest member is the one with the latest activity; related sessions are named by their first 8 characters; an omp family chains `parentSession` links only through sessions present.

**Terms:**
- Family: sessions that share a leading record or whose parent link names another of them. Code: `familyOf`.

**Background**: Resuming a Claude Code session can write a new file that holds the earlier records again, with the same `uuid`s; 5 pairs of the 6442 files do, and omp's `parentSession` names the parent of 3 of 102 sessions, whose first 221, 311 and 17 messages equal the parent's [E3]. `SessionSummary` holds neither a record id nor a parent [E1][E2], so `list` and `search` print each file as a session of its own. After the library bean (claude-sessions-qgv7), the filters both commands share live in one library function, and `show` and `resume` read discovery, not that function.

## The edit

### Commit 1: Give the summary a family key

A Claude summary holds the `uuid` of the file's first user or assistant record; an omp summary holds the `parentSession` id when it has one. The summary versions are bumped.

### Commit 2: Collapse families in `list` and `search`

`familyOf(sessions)` returns each session's family as the sessions that share a Claude key or are chained by omp parents, newest member first; a session with neither is a family of one. Collapsing is a library option, on by default, applied straight after the shared filters and before any order or cap; it replaces a family's records with the newest one, matching members for `search`, and the commands print the suffix and the `also in` line of the table. `--no-collapse` is parsed once, in the flag branch `list` and `search` share. `help.ts` and `claude-skill/SKILL.md` list it. This needs no separate filter-sharing commit: the library already holds the shared filters.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/services src/sources src/cli` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) Two Claude fixture files that open with the same record share a key; two that differ do not; an omp fixture with `parentSession` gives it.
- [ ] (commit 2) `familyOf` over a chain a, b (parent a), c (parent b) gives one family of three; a parent not among the sessions leaves a family of one.
- [ ] (commit 2) `list` and `search` over such a history print one row and the table's lines; with `--no-collapse` every session.

### Manual

- `bun src/index.ts list` against real history shows 5 fewer Claude rows than `--no-collapse` [E3]; `show` a hidden member's id.
- Negative: change the key to the file name; collapsing stops and the test fails.

### Code review

- Both commands collapse before anything caps or orders their output.

## Do not

- Do not collapse by first message text: skill evals and `Warmup` sessions repeat it across thousands of files.
- Do not collapse inside `discoverSessions`: `show` and `resume` read it, so a hidden member's id would fail as `Session not found`, and a prefix shared with a hidden member would resolve to the visible one instead of raising the ambiguity error.

---
## Evidence

### Lists

**E1.** No Claude source code reads record `uuid`s: `rg -c "uuid" src/sources/claude/index.ts` → exit 1

**E2.** No omp source code reads `parentSession`: `rg -c "parentSession" src/sources/omp/index.ts` → exit 1

### Outside

**E3.** Measured on this machine 2026-12-01: 5 pairs among 6442 Claude session files share `uuid`s (up to 207 records, all their first 3); 3 of 102 omp sessions have a `parentSession` that is a session id, with 221 of 221, 311 of 318 and 17 of 55 leading messages equal to the parent's; Codex `forked_from_id` sessions (5 of 93, 4 with `source.subagent.thread_spawn`) repeat none of the parent's records.
