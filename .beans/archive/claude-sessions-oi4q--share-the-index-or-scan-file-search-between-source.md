---
# claude-sessions-oi4q
title: Share the index-or-scan file search between sources
status: completed
type: task
priority: normal
tags:
    - refactor
created_at: 2026-12-01T20:50:09Z
updated_at: 2026-12-02T21:45:41Z
parent: claude-sessions-rcbm
blocked_by:
    - claude-sessions-6e2d
---

## Review

**Refactor: the index-or-scan search over a tree of session files moves out of the Claude source into `searchFileTree` in `src/shared/cache/`, generic over the hit type, which takes the source's pick over lines and its result builder; the Claude source calls it.**

**For:** claude-sessions-3zbg (omp) and claude-sessions-50oq (Codex), which search their files through the message index the way Claude does. Without it each copies the listing check, the refresh, the per-file choice between index and scan, and the stamp check.

**Not in this bean:** omp or Codex calling it (the beans above); the index and its notice, unchanged.

**Background**: `searchClaudeSessions` checks that the directory lists, refreshes the index, asks it for each file's candidate offsets, and per file either reads only those lines, then compares the file's stamp, or scans the whole file after a latin1 prefilter [E1]. A file whose index version differs, or whose candidate lines cannot be read or picked from, falls back to the scan [E1]. The five functions doing this are named on 8 lines of that file [E3]. Only `firstMatch` (which record is the hit, with its per-line prefilter), `searchResult` (the summary and preview) and the `Hit` type know Claude's records [E2]. The index, the store and `isListable` will be shared by claude-sessions-6e2d.

## The edit

### Commit 1: Move the index-or-scan search to `src/shared/cache/`

`searchFileTree<Hit>` answers each file from the index when it vouches for it and scans otherwise. It takes the directory, its paths, the term, the index (or none), the index version, and the source's `pick(lines, term, mayMatch)` and `toResult(path, hit)`. It builds `mayMatch`, uses it for the scan's whole-file latin1 check, and passes it to `pick`, which applies it per line. Its steps and fallbacks are those of the five functions of [E1], moved unchanged. `searchClaudeSessions` calls it with `firstMatch` and `searchResult`; `Hit` stays in the Claude source.

Its doc comment states the contract: the index text holds every string `pick` tests, or a match is dropped silently; `pick` keeps its per-line prefilter, which rejects a term written escaped (`a\/b`) that decoded text accepts; a file is answered from rows only when the version matches and size and mtime match a stat taken after the lines were read.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/claude src/shared` | exit 0 |
| `bun run check` | exit 0 |

Unchanged: the seeded index-versus-scan tests in `src/sources/claude/search.test.ts` pass without edits.

- [ ] (commit 1) `searchFileTree` over a temp directory of files that pass the prefilter for the term, with a pick that records its calls: a file with index candidates gets one call with only those lines; a file appended after the refresh gets that call, then one with every line; with no index every file gets one call with every line; each result is built by `toResult`, in path order.

### Manual

- `bun src/index.ts search functools` output is identical before and after (`diff` prints nothing).
- Negative: make `searchFileTree` skip the stamp comparison locally; the seeded appended-file test fails. Restore it.

## Do not

- Do not move the per-line prefilter out of the source's pick, or split lines another way than `bufferLines`: the index's rule 2 depends on both (header of `message-index.ts`).
- Do not answer a file from its rows without the stamp comparison after the lines are read: rule 3 of the same header.

---

## Evidence

### Code

**E1.** `src/sources/claude/index.ts` `searchClaudeSessions`, `indexedCandidates`, `searchClaudeFile`, `hitFromIndex` and `scanForHit` hold the listing check, the refresh, the candidate lookup, the choice per file, the lazy read of candidate lines, the version check and the stamp comparison after them, the fallback to the scan when reading or picking throws, and the whole-file scan behind a latin1 prefilter; none reads a Claude record's fields.

**E2.** `src/sources/claude/index.ts` `firstMatch` parses lines into Claude records and returns the first with a match role, `searchResult` builds the result from the summary store and `extractSearchableText`, and `Hit` holds a `JsonlRecord`; they are the only code on that path that reads Claude records.

### Lists

**E3.** `src/sources/claude/index.ts` names four of the five functions of E1, which are the ones that move, on 8 lines.
```sh
grep -cE "hitFromIndex|scanForHit|indexedCandidates|searchClaudeFile" src/sources/claude/index.ts
```
→ prints `8`, after prints `0`
