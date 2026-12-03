---
# claude-sessions-t1qg
title: Share the index-versus-scan test harness between sources
status: completed
type: task
priority: normal
tags:
    - refactor
created_at: 2026-12-02T23:04:12Z
updated_at: 2026-12-03T18:54:05Z
---

## Review

**Refactor: the index-versus-scan test harness (`withScratch`, `withoutRefresh`, the seeded term generator and the seeded loop) moves from the Claude, omp and Codex search test files into one shared test module; the hand-rolled `randoms` PRNG becomes `Rng`.**

**For:** the copy-paste smell the reviews of claude-sessions-3zbg and claude-sessions-50oq confirmed: the omp and Codex harnesses copy Claude's, so a fourth source would make a fourth copy.

**Not in this bean:** the per-source fixtures (`writeProject`, `sessionFile`, the pinned indexed-text tests), `scanStore`, `viaIndex` and `viaScan`, which name each source's functions; the extra fixed terms, which stay per source.

**Background**: Each source's search test file (`src/sources/<source>/search.test.ts`) declares `withScratch`, `withoutRefresh`, `FIXED_TERMS`, `randoms` and `substringTerms` [E3], and a seeded loop of the same shape that compares the search over the index with the scan after every generated step. The copies differ in the source's search function and arguments, the scratch prefix, the cache file name, the name of the history's directory field, the fixed terms, and whether `substringTerms` splits a line's text on newlines [E1]. `randoms` is a second PRNG beside the exported `Rng` [E2].

## The edit

### Commit 1: Share the index-versus-scan harness, starting with Claude's

A shared test module, `src/shared/cache/search-test-kit.ts`, exports `withScratch(prefix, body)`, `withoutRefresh(index)`, `COMMON_FIXED_TERMS` (the overlap of the three sources' lists), `substringTerms(dir, rng, count, textOf)`, `checkParity(options, seed)` and `searchParity(options)`.

`checkParity` is callable on its own: it applies each step of the history, searches every fixed term, each planted word upper-cased and eight substring terms, and throws unless the index answer equals the scan answer at every step and some term hits. `searchParity` registers a 60 s test for each of the first six `historySeeds()` that calls it. `options` carries the scratch prefix, a history factory giving `{ dir, steps, dispose }`, `openIndex(scratch)`, the two search functions, the text function and the source's other fixed terms.

The Claude test file uses these and drops its copies. Substring terms draw from `Rng`, so they differ from today's.

### Commit 2: Use it in the omp tests

Same replacement in `src/sources/omp/search.test.ts`.

### Commit 3: Use it in the Codex tests

Same replacement in `src/sources/codex/search.test.ts`.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources src/shared` | exit 0 |
| `bun run check` | exit 0 |

Unchanged: every test of the three search test files other than the seeded loop passes with its assertions untouched after each commit.

- [ ] (commit 1) `checkParity` over a stub history throws when the index answer differs from the scan answer, and throws when no term hits.

### Manual

- Negative: make the omp index drop one row (skip a file in its text function); the omp seeded loop fails. Restore it.

## Do not

- Do not lower the seeded loop's history count or timeout to make it fit: it is the property test of each index.

---

## Evidence

### Code

**E1.** The three harnesses differ in the search function and its arguments (`searchClaudeSessions`, `searchOmpSessions`, and Codex's `searchWith`, which takes a state database path), the scratch prefix, the cache file name, the history's directory field (`projectsDir` for Claude, `sessionsDir` for omp and Codex), and the fixed terms: the three lists share only some terms, each has its own among them, and the Claude and omp text functions join a record's strings with newlines and their `substringTerms` split on them, where Codex's gives one string.

**E2.** `Rng` in `src/shared/generated-history.ts` has `next()` and `int(bound)`; the three `randoms` bodies are the same linear congruential generator.

### Lists

**E3.** Each source's search test file defines five harness names today, and none does afterwards: `rg -c -g 'search.test.ts' '^(function|const) (withoutRefresh|withScratch|FIXED_TERMS|randoms|substringTerms)\b' src/sources | wc -l` → prints `3`, after prints `0`
