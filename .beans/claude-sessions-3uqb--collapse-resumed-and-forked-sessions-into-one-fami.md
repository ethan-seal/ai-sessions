---
# claude-sessions-3uqb
title: Collapse resumed and forked sessions into one family in list and search
status: draft
type: feature
created_at: 2026-12-01T21:44:15Z
updated_at: 2026-12-01T21:44:15Z
parent: claude-sessions-zefk
---

## Review

**Decision: `list` and `search` show a resumed or forked session and its related sessions as one entry, the newest; `--no-collapse` shows each.**
- Duplicate collapse: sessions that repeat the same leading turns, or that name another as their parent, are one family.
- Claude Code families share a message record; omp families follow the fork's parent link. Codex and OpenCode forks are subagent threads that repeat nothing [E3], so they are not collapsed.
- `show` and `resume` still take the id of any member.

| Situation | What you'll see |
|---|---|
| `list`, a family of three sessions | One row, the most recently active member, ending ` · 2 related sessions` |
| `search`, a term in two members | One result, for the newest member that matches, then `    also in 1 related session: 6d9a7f04` |
| `list --no-collapse`, `search --no-collapse` | Every session, as today |
| `show` or `resume` with a hidden member's id | That session, as today |

**Breaks or can't be undone:** nothing stored beyond one more field in each cached summary; `list` and `search` print fewer rows, and counts change. The first run parses every session file again.

**Not in this bean:** a continuation of a Claude session, whose first message names the earlier id and which repeats nothing (Resumed Claude sessions are listed under the id of the session they continue); the order and cap of results, where collapsing comes first (Limit search results with --limit and list them newest first).

**My choices, unconfirmed:** collapsed by default; the newest member is the one with the latest activity; related sessions are named by their first 8 characters; a Claude family is the files that share a record, and an omp family chains `parentSession` links through sessions present.

**Terms:**
- Family: sessions that share a leading record or whose parent link names another of them. Code: `familyOf`.

**Background**: Resuming a Claude Code session can write a new file that holds the earlier records again, with the same `uuid`s; 5 pairs of the 6442 files do, and omp's `parentSession` names the parent of 3 of 102 sessions, whose first 221, 311 and 17 messages equal the parent's [E3]. `SessionSummary` holds neither a record id nor a parent [E1][E2], so `list` and `search` print each file as a session of its own.

## The edit

### Commit 1: Give the summary a family key

A Claude summary holds the `uuid` of the file's first user or assistant record; an omp summary holds the `parentSession` id when it has one. The summary versions are bumped.

### Commit 2: Collapse families in `list` and `search`

`familyOf(sessions)` returns each session's family as the sessions that share a Claude key or are chained by omp parents, newest member first; a session with neither is a family of one. `list` and `search` replace a family's rows with the newest one, matching members for `search`, and print the suffix and the `also in` line of the table. `--no-collapse` is parsed into both commands. `help.ts` and the user docs list it.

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
- Do not drop a hidden member from `show` or `resume` lookup.

---
## Evidence

### Lists

**E1.** No Claude source code reads record `uuid`s: `rg -c "uuid" src/sources/claude/index.ts` → exit 1

**E2.** No omp source code reads `parentSession`: `rg -c "parentSession" src/sources/omp/index.ts` → exit 1

### Outside

**E3.** Measured on this machine 2026-12-01: 5 pairs among 6442 Claude session files share `uuid`s (up to 207 records, all their first 3); 3 of 102 omp sessions have a `parentSession` that is a session id, with 221 of 221, 311 of 318 and 17 of 55 leading messages equal to the parent's; Codex `forked_from_id` sessions (5 of 93, 4 with `source.subagent.thread_spawn`) repeat none of the parent's records.
