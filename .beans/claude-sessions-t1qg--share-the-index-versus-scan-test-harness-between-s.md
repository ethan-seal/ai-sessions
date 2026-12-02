---
# claude-sessions-t1qg
title: Share the index-versus-scan test harness between sources
status: draft
type: task
tags:
    - refactor
created_at: 2026-12-02T23:04:12Z
updated_at: 2026-12-02T23:04:12Z
---

## Review

**Refactor: the index-versus-scan test harness (`withScratch`, `withoutRefresh`, the seeded term generator and the seeded loop) moves from the Claude, omp and Codex search test files into one shared test module; the hand-rolled `randoms` PRNG becomes `Rng`.**

**For:** the copy-paste smell the reviews of claude-sessions-3zbg and claude-sessions-50oq confirmed: the omp and Codex harnesses copy Claude's, so a fourth source would make a fourth copy.

**Not in this bean:** the per-source fixtures (`writeProject`, `sessionFile`, the pinned indexed-text tests), `scanStore`, `viaIndex` and `viaScan`, which name each source's functions; the extra fixed terms, which stay per source.

**Background**: Each source's search test file (`src/sources/<source>/search.test.ts`) declares `withScratch`, `withoutRefresh`, `FIXED_TERMS`, `randoms` and `substringTerms`, and a seeded loop that compares the search over the index with the scan after every generated step [E3]. The copies differ in the source's search and text functions, the scratch prefix, the cache file name, the entries after the common fixed terms, and how a line's text is split into strings [E1]. `randoms` is a second PRNG beside the exported `Rng` [E2].

## The edit

### Commit 1: Share the index-versus-scan harness, starting with Claude's

A shared module, `src/shared/cache/search-test-kit.ts`, imported by tests only. It exports `withScratch(prefix, body)`, `withoutRefresh(index)`, `COMMON_FIXED_TERMS`, `substringTerms(dir, rng, count, textOf)` and `searchParity(options)`, the seeded loop: for each of the first six `historySeeds()` it applies every step, then searches each fixed term, each planted word upper-cased and eight substring terms, and expects the index answer to equal the scan answer, with at least one hit overall. `options` carries the history factory, the two search functions, the index and the source's extra fixed terms.

The Claude test file calls these and drops its copies. The substring terms draw from `Rng`, so they differ from today's; the check is a property over any terms.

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

- [ ] (commit 1) `searchParity` over a stub history fails when the index answer differs from the scan answer, and fails when no term hits.

### Manual

- Negative: make the omp index drop one row (skip a file in its text function); the omp seeded loop fails. Restore it.

## Do not

- Do not lower the seeded loop's history count or timeout to make it fit: it is the property test of each index.

---

## Evidence

### Code

**E1.** The three harnesses differ in the search function and its arguments, the scratch prefix, the cache file name, the fixed terms after the common ones, and `substringTerms`' text: Claude's `searchedText` and Codex's `codexSearchedText` give one string a line, omp's `ompSearchedText` may give several, joined by newlines.

**E2.** `Rng` in `src/shared/generated-history.ts` has `next()` and `int(bound)`; the three `randoms` bodies are the same linear congruential generator.

### Lists

**E3.** Each source's search test file defines five harness names today, and none does afterwards: `rg -c -g 'search.test.ts' '^(function|const) (withoutRefresh|withScratch|FIXED_TERMS|randoms|substringTerms)\b' src/sources | wc -l` → prints `3`, after prints `0`
