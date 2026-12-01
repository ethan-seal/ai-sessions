---
# claude-sessions-14tv
title: Search several queries in one call and merge their hits by session
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:33:51Z
updated_at: 2026-12-01T21:56:28Z
parent: claude-sessions-dmt8
blocked_by:
    - claude-sessions-o0r9
    - claude-sessions-oi4q
    - claude-sessions-3zbg
    - claude-sessions-50oq
    - claude-sessions-lbln
    - claude-sessions-qgv7
---

## Review

**Decision: `search` takes several queries with repeated `-e <query>`, searches for all of them in one call and lists each matching session once with a hit per query.**
- Replaces the loop of one `search` call per term an agent runs today; one call with several `-e` queries finishes faster than one search per term
- A session found by any query is listed once, with one preview line per query that found it
- `-e` is the only new option; a query is as the query-syntax bean defines it

| Situation | What you'll see |
|---|---|
| `search -e dataflow -e "data flow" -e taint` | Each matching session once, then a line per query that hit it: `    "taint" [user] "…preview…"` |
| `search dataflow` or `search -e dataflow`; no session matches | Output as today, with no query on the preview lines; none found: `No sessions found matching "a", "b"` |
| `-e` together with plain words (`search -e a b`) | `Error: give the query as words or with -e, not both.`, exit 1 |
| One of several queries is invalid | `Error: invalid search query "<query>": <reason>`, exit 1, nothing searched |

**Breaks or can't be undone:** nothing; a lone `-e` as the last argument reads as the word `-e` excluded, an invalid query.

**Not in this bean:** the query syntax and the ranking of one query's hits (`Search with AND words, quoted phrases, OR and exclusions` and `Group search hits per session and rank sessions by hits`, the blockers); the order (`Choose the search order with --sort time or hits`); `--limit` (`Limit search results with --limit`); the `--json` record of these hits (`Print list, search and show as JSON or JSONL`).

**My choices, unconfirmed:** the flag is `-e`, as in `grep`; the multi-query header lists every query, `Found 3 sessions matching "a", "b":`; queries show in the order given.

**Background**: written against the tree after the two blockers, which turn the single term below into a query and make a session's answer its hits with a `hitCount`. `cmdSearch` takes one term and calls each source's `search` once per invocation [E1][E2]. A Claude call refreshes the index, reads the candidate rows of one term [E5] and builds a summary per hit file from the store; omp and Codex read every file their prefilter does not reject [E3]. A result holds one answer, and the renderer cuts the preview with the one term it parses itself [E4].

## The edit

### Commit 1: Return one answer per query from every source

`mergeBySession(perQuery)` joins each query's results, keyed by `(source, backingRef)`, into one entry per session holding, per query that found it, that query's answer in query order; the session's `hitCount` counts messages any query matches. `SessionSource.search` takes a list of queries; each source maps its single-query search over it and calls `mergeBySession`. With one query the results are today's. `cmdSearch` takes the list and prints the first answer.

### Commit 2: Answer all queries in one pass

`searchFileTree` takes the list and returns entries in `mergeBySession`'s shape: one refresh; one index read for the rows holding any alternative of any query's chosen group (the "any of these words" read of the query-syntax bean); each candidate line read once, then tested per query by that query's own prefilter, then its own match. A file scanned is read once, passing when any query's prefilter does. When any query has no all-ASCII group the call scans every file. A session's summary is built once. OpenCode keeps its per-query statement and `mergeBySession`.

### Commit 3: Take queries from the command line

`parseSearchArgs` reads repeated `-e <query>`, validates each with `parseQuery`, and throws the table's errors; plain words give one query as today. With several queries the renderer prefixes each preview with its query and cuts it with that query. `help.ts`, `./README.md` and `claude-skill/SKILL.md` show `-e`.

## Why it holds

**Property:** for any list of queries, a session's answer for a query is the answer a search for that query alone gives, and the sessions are those any query finds.

1. **Own test**: each line goes through each query's own prefilter, then its own match; the union of prefilters only decides whether a line is read.
2. **Union of candidates**: a line is read when it is a candidate of any query; a call with a query the index cannot answer scans every file, as that query alone would.

**Not covered:** the gaps the header of `message-index.ts` lists; a record on which a test throws stops the Claude source for every query of the call, where today it stops the queries whose prefilter passes the record.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/cli src/services src/sources` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) `mergeBySession`: a session found by two queries gives one entry with two answers in query order, one found by one query gives one answer; two files with one session id stay two entries.
- [ ] (commit 1) a list of one query gives the results the existing tests expect, for every source.
- [ ] (commit 2) over the generated Claude histories, the result for a list of queries equals the single-query results merged, with and without the index, after every step, over queries with `a\/b`, `CAFÉ` and a record that only another query lets through. `SEED=<n>` replays one.
- [ ] (commit 2) for three queries the index is refreshed once and read once, and a file with hits for all three is read once; counted with a spy index and a counting reader.
- [ ] (commit 3) `parseCliArgs(["search","-e","a b","-e","c"])` gives two queries; `["search","-e","a","b"]` throws the mixed error; two queries render each session once with a prefixed line per hit.

### Manual

- `bun src/index.ts search -e functools -e pytest` lists the sessions of `search functools` and of `search pytest` once each, in less wall time than the two commands together once the index is warm.
- Negative: stop merging by session locally; a session found by two queries is listed twice and the test fails. Restore it.

## Other steps

- [ ] (commit 2) `searchFileTree`'s doc comment says every candidate line is tested against every query and filter, and no criterion's hit or rejection ends the read for another.

---

## Evidence

### Code

**E1.** `src/commands/search.ts` `cmdSearch` takes one `term` string and filters one result list.

**E2.** `src/services/search.ts` `searchSessions` parses one term and calls `source.search` once per source.

**E3.** `src/sources/claude/index.ts` `searchClaudeSessions` refreshes the index, reads the candidates of one term and keeps the first hit per file, scanning every file when the term is not ASCII; `src/sources/omp/index.ts` and `src/sources/codex/index.ts` read every file whole and parse those their prefilter does not reject.

**E4.** `src/domain/search.ts` `SearchResult` holds one `matchRole`, `preview` and `matchedText`, and `src/output/human.ts` `renderSearchResults` parses the term itself and prints one preview per session.

**E5.** `message-index.ts` `MessageIndex.candidates` takes one term and reads the rows whose text `LIKE`-contains it, in the transaction that reads the stamps.
