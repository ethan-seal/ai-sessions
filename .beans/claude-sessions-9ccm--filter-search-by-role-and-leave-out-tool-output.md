---
# claude-sessions-9ccm
title: Filter search by role
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:35:31Z
updated_at: 2026-12-01T21:56:28Z
parent: claude-sessions-zefk
blocked_by:
    - claude-sessions-qgv7
---

## Review

**Decision: `search --role user,assistant,tool` counts a match only in the named roles.**

- Precision filter: a word buried in a 40 KB tool result stops hiding the session where a person or the model said it.
- Every source honours it; without the option nothing changes.
- The roles are the ones a hit already shows: `[user]`, `[assistant]`, `[tool]`.

| Situation | What you'll see |
|---|---|
| `--role user,assistant` | only sessions with a match in a user or assistant message, each previewed from such a message, even when an earlier match sat in a tool result |
| `--role` names something other than `user`, `assistant`, `tool` | `Error: --role must be a comma-separated list of user, assistant, tool.`, exit 1 |
| No `--role` | as today |

**Breaks or can't be undone:** nothing.

**Not in this bean:** `--no-tool-output`, which ignores tool results but keeps tool names and inputs (planned as a separate bean, not yet filed); hit counts and ranking ("Group search hits per session and rank sessions by hits"); searching subagent transcripts and spilled tool results (the subagent search bean); a JSON field for the role (the JSON output bean).

**My choices, unconfirmed:** OpenCode has only user and assistant text, so `--role tool` finds none of its sessions; roles are lowercase, and `--role ""` gives the error above.

**Background**: Claude search tests each record's "searched strings", each with the role a match in it gives: text gives the record's role; tool names, inputs and results give `tool` [E1]. The message index only names candidate lines; the parsed record decides, so the choice of hit can change without touching the index [E2]. omp, Codex and OpenCode each pick one matching entry or row, with a role [E3][E4][E5]. A source's `search` takes only the term [E6].

## The edit

### Commit 1: Every source picks its hit among the roles a filter admits

A search filter is the set of admitted roles; none admits everything. `SessionSource.search` takes it as a second argument, the search service passes it on, and each source picks its hit only among matches it admits, so a session whose only admitted match follows an excluded one is still found. Claude's index text and `MESSAGE_INDEX_VERSION` stay as they are. OpenCode's text parts are user and assistant only; a set with neither finds nothing.

### Commit 2: Add `--role`

`search` parses `--role <list>` into the filter; the usage line, `helpText()` and the error row come with it.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources src/cli` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) Claude, over every seed: for each planted word and each role set, the search finds its session exactly when the word's role is in the set (`SEED=<n>` replays one).
- [ ] (commit 1) Claude, fixed file: a tool result matches first and a user record later; with `user` the session is found with the user record as hit. omp, the same case through its entries.
- [ ] (commit 1) Claude index and scan paths give the same results under a filter, as `search.test.ts` checks without one.
- [ ] (commit 2) `parseCliArgs` gives the filter for `--role user,tool`; another name or an empty list throws the error row's message.

### Manual

- [ ] (commit 2) `bun src/index.ts search <a term only in a past tool result> --role user` drops that session. Codex and OpenCode read fixed home paths, so they have no test yet (claude-sessions-dq9u is the Codex seam); check each with a term only in one of its tool results.
- [ ] (commit 1) Negative: make Claude apply the filter to the chosen hit instead of while choosing; the fixed-file check fails. Restore it.

## Other steps

- [ ] (commit 2) The option lists in the repo's README and in `claude-skill/SKILL.md` name `--role`.

## Do not

- Do not drop a session by filtering its already chosen first hit: a later admitted match would be lost silently.
- Do not change the index text or `MESSAGE_INDEX_VERSION`: the index must keep nominating every line any filter could admit.

---

## Evidence

### Code

**E1.** `src/sources/claude/index.ts` `searchedStrings` yields text with the record's role and tool names, tool inputs and tool result texts with role `tool`; `matchRoleInRecord` returns the role of the first matching string.

**E2.** `src/sources/claude/index.ts` `hitFromIndex` reads the candidate lines the index offered and `firstMatch` parses each and keeps the first record whose `matchRoleInRecord` is not null; the index text is the strings `searchedStrings` yields.

**E3.** `src/sources/omp/index.ts` `searchOmpRecords` takes the first entry of `ompEntries` that matches, and `searchRole` maps `tool_call` and `tool_result` to `tool`.

**E4.** `src/sources/codex/index.ts` `findCodexMatch` takes the first entry that matches; entries have role `user`, `assistant` or `tool`.

**E5.** `src/sources/opencode/index.ts` `searchOpencodeSessions` queries text parts of messages and labels a hit `user` or `assistant`.

**E6.** `src/sources/session-source.ts` `SessionSource.search` takes `term` only; `src/services/search.ts` `searchSessions` passes the parsed term to each source.
