---
# claude-sessions-lbln
title: Group search hits per session and rank sessions by hits
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:36:05Z
updated_at: 2026-12-01T21:56:29Z
parent: claude-sessions-zefk
blocked_by:
    - claude-sessions-ui54
    - claude-sessions-9ccm
    - claude-sessions-qgv7
    - claude-sessions-lzrl
---

## Review

**Decision: `search` shows each session with its hit count and first and last match times, ranked by hit count, then role, then latest match.**

- Role ranks your own messages above assistant replies above tool output, and sets the preview: a session is previewed by its first match in your own messages, else in an assistant reply, else in tool output.

| Situation | What you'll see |
|---|---|
| A term in 14 messages of one session | one entry reading `14 hits, first 2026-11-02 10:12, last 2026-11-13 18:30`, previewed from that match |
| Two sessions with equal hit counts | the one matching in your own messages before one matching only in replies or tool output, then the later last match |
| A Claude session with one match | `1 hit` and its time |
| A session from omp, Codex or OpenCode | one entry without a count, ranked as one hit |

**Breaks or can't be undone:** nothing stored; a search for a common term may be slower, since it reads every matching message of a session instead of stopping at the first.

**Not in this bean:** `--limit` and sort options (the parity epic's search limit and sort bean); the episode each hit names ("Split long sessions into episodes"); counting hits in omp, Codex and OpenCode sessions (the indexing beans of claude-sessions-rcbm); terms that match only text a writer escaped, such as `a\/b`, which the prefilter rejects today and so still undercounts.

**My choices, unconfirmed:** count first, then role weight (user 3, assistant 2, tool 1), then latest match, as the epic asked; a tool result with hundreds of matches can outrank a conversation; a hit without a timestamp counts but sets no first or last time.

**Background**: Claude search stops at a session's first matching record: `firstMatch` ends in `.find(() => true)` and `hitFromIndex` reads candidate lines lazily up to it [E1][E2]. A result is the session summary with that hit's role and text [E3]. `searchSessions` returns sources' results in the order they come, and the renderer prints them in that order, one block each [E4][E5].

## The edit

### Commit 1: Claude search finds every hit of a session

A session's answer becomes its hits, in file order: a record is one hit, with the role of its first matching string. `SearchResult` keeps `matchRole`, `preview`, `matchedText` and the time and folder of claude-sessions-ui54 for the best hit (first in the heaviest role), and gains `hitCount`, `firstMatchAt` and `lastMatchAt` (extremes of the hits' times, empty when none has one). `hitCount` is absent when a source does not count; omp and Codex fill the times from their one hit. One exported weight function beside `SearchMatchRole` (user 3, assistant 2, tool 1, metadata and unknown 0) picks the best hit and ranks in commit 2. Both paths read every candidate line, and the index path still compares the stamp after. The role filter of claude-sessions-9ccm admits only its hits.

The generator plants one word in several records of a session; `PlantedWord` carries each record's role and time.

### Commit 2: Rank sessions and print their hits

The search service orders all sources' results by `hitCount` descending (absent counts as 1), then the weight of `matchRole`, then `lastMatchAt` descending, then claude-sessions-lzrl's `compareSessions`, so equal ranks print in the same order on every run. This is the default order. `renderSearchResults` prints the table's entry and the header counts sessions.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/claude src/services src/output` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) Claude, over every seed: a word planted in `k` records of one session gives `hitCount` `k`, the earliest and latest of their times, and the best hit's role from the roles planted (`SEED=<n>` replays one).
- [ ] (commit 1) The index path and the scan path give equal counts and times for the same term.
- [ ] (commit 1) With the role filter of the filter bean, only admitted records count.
- [ ] (commit 2) Results are ordered by count, then role weight (with the weights pinned), then last match, with a session of each kind; a result without `hitCount` ranks as one hit.
- [ ] (commit 2) `renderSearchResults` prints the table's rows exactly.

### Manual

- [ ] (commit 2) `bun src/index.ts search <a common term>`: sessions come in descending hit counts. Compare `time bun src/index.ts search <that term>` before and after on the real history, and report both; the cost of reading every candidate line cannot be a test.
- [ ] (commit 2) Negative: order by recency only; the ordering test fails. Restore it.

## Other steps

- [ ] (commit 2) The search section of the repo's README and `claude-skill/SKILL.md` describe the order and the hit count.

## Do not

- Do not count from the index alone: with `detail=none` it names lines, not matches, and the parsed record decides (rule 2 of `message-index.ts`'s header).

---

## Evidence

### Code

**E1.** `src/sources/claude/index.ts` `firstMatch` returns the first record whose role is not null (`.find(() => true)`).

**E2.** `src/sources/claude/index.ts` `hitFromIndex` reads the candidate lines lazily up to the first hit and compares the file's stamp to the index's after reading.

**E3.** `src/sources/claude/index.ts` `searchResult` builds one `SearchResult` from the summary and the hit.

**E4.** `src/services/search.ts` `searchSessions` returns each source's results in source order without sorting.

**E5.** `src/output/human.ts` `renderSearchResults` prints one block per result in the given order under `Found N sessions`.
