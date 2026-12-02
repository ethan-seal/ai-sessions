---
# claude-sessions-lzrl
title: Print sessions in the same order on every run
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:34:45Z
updated_at: 2026-12-01T21:56:28Z
parent: claude-sessions-pbwe
blocked_by:
    - claude-sessions-qgv7
---

## Review

**Symptom**: `ai-sessions search <term>` lists most sessions in the order their directories are listed, not by date [E5]; in `list`, sessions with equal times follow the order they were found in, and a missing time can misorder dated ones [E2].

**Decision: `search` and `list` always print sessions in the same order.**
- Search results, which now print in no fixed order, are sorted; `list` keeps its order, and sessions or projects with the same time print in the same order on every run.
- Text, dates and the stderr progress notice are unchanged [E3][E4].

| Situation | What you'll see |
|---|---|
| `search` over any history | Sessions most recently active first; equal times ordered by id, then source, then the file the session is saved in |
| `list` with two sessions or projects of equal activity | Ordered by id (sessions) or project folder (projects), the same on every run |
| A session, or a project whose newest session, has no timestamp | After every dated one |

**Breaks or can't be undone:** the order of `search` results changes once; nothing is stored.

**Not in this bean:** ranking search by hits, which claude-sessions-lbln makes the default order, with this order as its tie-break; `--limit` and `--sort` on search (claude-sessions-s5wo, claude-sessions-amk0); a count line that stays put while sessions are added (the "Found N sessions" line comes first and changes with any new match; not planned).

**My choices, unconfirmed:** most recently active first for search, as `list` does, though the printed date is the start; local-zone times kept, so a run under another `TZ` prints other hours.

**Background**: the Claude, omp and Codex file walks give files in `readdir` order, no source's search sorts its results, and `searchSessions` joins them in the registry's order; `cmdSearch` filters and `renderSearchResults` prints in the order given [E1]. OpenCode results already sort by `time_updated`, with no tie-break. `groupByProject` sorts sessions and groups by differences of `getTime()`: the sort is stable, so equal times keep discovery order, and a missing time gives `NaN`, which the sort reads as 0, an inconsistent comparator whose result is implementation-defined [E2]. A Claude session's id is its first user record's `sessionId`, so two Claude files can share one.

## The edit

### Commit 1: Read a session's activity time in one place

Behaviour-preserving. `sessionActivity(session)` (`lastActiveAt`, else `startedAt`, else `""`) moves from `grouping.ts` to `session.ts` and is exported. `groupByProject` and the `--days` filters in `cmdList` and `cmdSearch` call it in place of their own copies.

### Commit 2: Order list sessions and groups by one comparator

`compareSessions(a, b)` in `session.ts` is the total order on `SessionSummary`: newest `sessionActivity` first, an empty or unparsable time after every parsed one, then `id`, `source` and `backingRef` ascending by code-unit comparison, not `localeCompare`. `groupByProject` sorts a group's sessions by it, and groups by their newest session's activity on the same terms (undated groups last), then `projectDir` ascending.

### Commit 3: Sort search results by the comparator

`searchSessions` returns its merged results sorted by `compareSessions` on `result.session`. `cmdSearch` and `cmdList` stay as they are.

## Why it holds

**Property:** the order of `searchSessions` and `groupByProject` output depends only on the sessions, not on the order they arrive in.

1. **Total order:** session and group comparators never return equal for entries that differ in the compared fields, and never return `NaN`; a missing time is a key, not an exception.
2. **Code-unit comparison:** no step depends on the locale or on the time zone, assuming every timestamp carries an offset.

Not covered: two sessions equal in all four fields (no source produces two such results; OpenCode's `backingRef` is empty and its ids are unique in its database); a timestamp with no offset, which Claude, omp and Codex rollouts pass through raw and which parses in the local zone.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/services src/domain` | exit 0 |
| `bun run check` | exit 0 |

Unchanged: the existing grouping tests pass unedited after each commit.

- [ ] (commit 2) permutation property: for seeded lists with repeated times, sessions with neither time, groups whose sessions all lack times, equal ids across sources and within Claude, and ids whose locale and code-unit orders differ (`B` and `a`, `a-b` and `ab`), every shuffle gives the same `groupByProject` output, equal to a sort the test works out from the key tuple, with undated sessions and groups last.
- [ ] (commit 3) permutation property over `searchSessions` with fake sources whose results are shuffled → the same output, equal to the test's own sort.

### Manual

- Before and after, against a fixed copy of the session folders (`HOME` pointed at it), `bun src/index.ts search functools` and `bun src/index.ts list`, each piped through `sort` → the sorted output is identical; only line order differs.
- Negative: change the comparator locally to `localeCompare` on `id` → the property test fails; restore it.

### Code review

- Rules 1 and 2 hold in the finished comparators.

## Other steps

- (commit 2) State the property and rules in the comment on `compareSessions`.

## Do not

- Do not use `Date` local-time fields in a comparator: rule 2; local times repeat in the hour the clocks go back.

---

## Evidence

### Code

**E1.** `src/sources/claude/index.ts` `getClaudeJsonlPaths` and `searchClaudeSessions`, `src/sources/omp/index.ts` `ompSessionPaths` and its `search`, `src/sources/codex/index.ts` its rollout walk and `searchCodexSessions`, `src/services/search.ts` `searchSessions` and `src/commands/search.ts` `cmdSearch` apply no sort to results; `mapConcurrent` keeps input order; `src/services/source-registry.ts` lists Claude, OpenCode, Codex, omp.

**E2.** `grouping.ts` `groupByProject` orders with stable `toSorted`/`sort` by differences of `getTime()`; `new Date("")` is invalid, so its `getTime()` is `NaN`, which ECMAScript's sort treats as +0.

### Lists

**E3.** `message-index.ts` writes its progress notice with `console.error`.
```sh
grep -c "console.error" src/sources/claude/message-index.ts
```
→ prints `1`

**E4.** `human.ts` `formatDate` and `formatDateShort` print local-time fields, one `getHours` call in all.
```sh
grep -c "getHours" src/output/human.ts
```
→ prints `1`

### Outside

**E5.** On 2026-12-01 on this machine, `bun src/index.ts search functools` printed a result of 2026-03-25 before one of 2026-11-09, and `readdir` of `~/.claude/projects` (2,288 entries) is not in sorted order; two runs printed identical bytes, and one under `TZ=Asia/Tokyo` printed other hours.
