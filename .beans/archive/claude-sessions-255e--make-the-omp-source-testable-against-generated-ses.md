---
# claude-sessions-255e
title: Make the omp source testable against generated session trees
status: completed
type: task
priority: normal
tags:
    - refactor
created_at: 2026-12-01T20:48:26Z
updated_at: 2026-12-02T21:11:39Z
parent: claude-sessions-rcbm
blocked_by:
    - claude-sessions-qyfs
---

## Review

**Refactor: a seeded generator of omp session directories for tests, on the shared engine of claude-sessions-qyfs; an omp session's project directory is added after parsing and is no longer part of the parse.**

**For:** claude-sessions-f7tz and claude-sessions-3zbg, whose property tests compare a cached or indexed answer with a fresh scan over generated directories (`SEED=<n>` replays one).

**Not in this bean:** the cache and the index (the beans above); a Codex generator (claude-sessions-dq9u).

**Background**: Claude's tests drive its source over directories that `claudeHistory` writes: a seeded sequence of changes, each returning the sessions discovery and the words search should now give, computed from what the generator wrote and never from the source [E1]. omp's tests write their files by hand [E3]. `summarizeOmpSession` builds `projectDir` from `cwd` or the file's directory through `tildify`, which reads `HOME` [E2], so an omp summary holds a value a cache row cannot keep (claude-sessions-xm7f, rule 1). `SessionFacts` and `withProjectDir` (claude-sessions-gk27) already give the Claude source this shape.

## The edit

### Commit 1: Generate omp session directories for tests

`ompHistory(seed, stepCount)` in `src/sources/omp/generated-history.ts` gives the shared driver omp's runners, record builders and `expectedSession`, and returns a temporary sessions directory, steps and `dispose()`. A step adds a session, appends records, deletes or rewrites a file at the same size, or adds a file with no session record or no user text, or a nested subagent file, which stays unlisted. Records cover `title`, `session`, user, assistant text, `toolCall`, `toolResult`, `bashExecution`, and ones that show nothing: `title` and `session` fields, `thinking` blocks, developer, custom and `model_change` records. Strings sometimes hold a NUL, quote, backslash, `%`, `_` or non-ASCII text; a `cwd` is sometimes under the imported `HOME`. Planted words are unique ignoring case. Expectations follow omp's rules: `lastActiveAt` is the last timestamped record in file order, `startedAt` and the id come from the `session` record; `projectDir` comes from `tildify`.

Tests in `src/sources/omp/index.test.ts` use `createOmpSource(history.sessionsDir)` and check discovery and search after every step over `historySeeds()`.

### Commit 2: Add an omp session's project directory after parsing

`ompProjectDir(cwd, filePath)` holds today's `tildify(cwd || dirname(filePath))`. `summarizeOmpSession` returns `SessionFacts`; discovery and `searchOmpRecords` set `projectDir` through `ompProjectDir`. Output is unchanged.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/omp src/sources/claude` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) generated discovery: after every step of every seed, `discoverSessions` equals the generator's sessions sorted by `backingRef`; this test passes before and after commit 2.
- [ ] (commit 1) generated search: after every step, each planted word finds exactly its session, and `result.session` equals the expected session, `projectDir` included, with its role and a preview holding the word; a word planted in a hidden record finds nothing. This test passes before and after commit 2.

### Manual

- Save `bun -e` output of `ompSource.discoverSessions()` and `ompSource.search(parseTerm("the"))` as JSON before commit 1 and after each commit: `diff` prints nothing.
- Negative: make the generator's expected first message skip the first prompt; the discovery test fails. Restore it.

### Code review

- The generator never calls the omp source to compute an expectation; shared helpers such as `tildify` are allowed.

## Do not

- Do not test through `ompSource`: it reads `~/.omp`. Use `createOmpSource(history.sessionsDir)`.

---

## Evidence

### Code

**E1.** `src/sources/claude/generated-history.ts` `claudeHistory` builds each step's expected sessions and words from its own file specs, never from the Claude source.

**E2.** `src/sources/omp/index.ts` `summarizeOmpSession` sets `projectDir` to `tildify(cwd || dirname(filePath))`, and `tildify` in `paths.ts` compares against `HOME`.

### Lists

**E3.** `src/sources/omp/index.test.ts` imports no generator.
```sh
grep -c generated-history src/sources/omp/index.test.ts
```
→ prints `0`
