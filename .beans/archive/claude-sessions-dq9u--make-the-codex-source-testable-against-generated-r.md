---
# claude-sessions-dq9u
title: Make the Codex source testable against generated rollout trees
status: completed
type: task
priority: normal
tags:
    - refactor
created_at: 2026-12-01T20:48:26Z
updated_at: 2026-12-02T21:21:20Z
parent: claude-sessions-rcbm
blocked_by:
    - claude-sessions-qyfs
---

## Review

**Refactor: the Codex source is built by `createCodexSource(sessionsDir, stateDb)` so tests can point it at temporary paths; a seeded generator of Codex rollout directories for tests, on claude-sessions-qyfs's shared engine (seeds, random numbers, result types, step driver); a Codex session's project directory is added after parsing.**

**For:** claude-sessions-hh26 and claude-sessions-50oq, whose property tests compare a cached or indexed answer with a fresh scan over generated directories (`SEED=<n>` replays one). Codex has no tests today [E4].

**Not in this bean:** the cache and the index (the beans above); a generated state database, which is read-only SQL that nothing here changes.

**Background**: the Codex source reads its sessions directory and state database from constants fixed when the module loads [E1], so a test could point it elsewhere only once per process. Discovery lists from the state database when it has rows, and parses rollout files when it has none or cannot be opened; search parses rollout files and takes a hit's session from that listing, or parses the file when the listing lacks it [E2]. `parseCodexSession` builds `projectDir` from `cwd` or the file's directory through `tildify`, which reads `HOME` [E3], so a rollout summary holds a value a cache row cannot keep (claude-sessions-xm7f, rule 1).

## The edit

### Commit 1: Build the Codex source from its paths

`createCodexSource(sessionsDir, stateDb)` returns the source; `codexSource` is `createCodexSource` over today's constants. Every function that reads either path takes it from the call; no code outside the file calls them. Nothing else changes.

### Commit 2: Generate Codex rollout directories for tests

`codexHistory(seed, stepCount)` in `src/sources/codex/generated-history.ts` gives the shared driver Codex's step runners, record builders and `expectedSession`, and returns a temporary sessions directory, a state-database path that does not exist, steps and `dispose()`. A step adds a rollout under `YYYY/MM/DD/`, appends records, deletes or rewrites a file at the same size, adds a rollout with no `session_meta` id or no user text, or a file not named `rollout-*.jsonl`, which stays unlisted. Records cover `session_meta`, `response_item` messages, `function_call`, `function_call_output`, `event_msg` messages, and records that show nothing: reasoning, developer messages, `turn_context`, and meta or command user text in `response_item`. Meta text in an `event_msg` user message is found with role `user` and skipped only as a first message. Strings sometimes hold a NUL, quote, backslash, `%`, `_` or non-ASCII text; a `cwd` is sometimes under `HOME`. Expectations come from the records written, with `projectDir` from `tildify`.

Tests in `src/sources/codex/index.test.ts` check discovery and search after every step over `historySeeds()`.

### Commit 3: Add a Codex rollout's project directory after parsing

`parseCodexSession` returns the summary without `projectDir`; discovery and search add it afterwards from the same `cwd` or file directory. The state database's listing keeps building its own. Output is unchanged.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/codex src/sources/omp src/sources/claude` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 2) generated discovery: after every step of every seed, `discoverSessions` equals the generator's sessions sorted by `backingRef`; the test passes before and after commit 3, which makes it the check on moving `projectDir`.
- [ ] (commit 2) generated search: after every step, each planted word finds exactly its session, with its role and a preview holding the word; a word planted in a hidden record finds nothing.

### Manual

- With `CODEX_HOME` set to a copy of `~/.codex` without `state_5.sqlite*`, so rollouts are parsed and live writes stay out: save `codexSource.discoverSessions()` and `codexSource.search(parseTerm("functools"))` as JSON before commit 1, after commit 1 and after commit 3: each `diff` prints nothing. Repeat with the real `~/.codex`.
- Negative: make the generator's expected first message skip the first prompt; the discovery test fails. Restore it.

### Code review

- The generator never calls the Codex source to compute an expectation; shared helpers such as `tildify` are allowed.

## Do not

- Do not leave a path constant read inside a function: a test that builds a source over a temporary directory would read `~/.codex`.

---

## Evidence

### Code

**E1.** `src/sources/codex/index.ts` `CODEX_SESSIONS_DIR` and `CODEX_STATE_DB` are module constants from `CODEX_HOME`, read by `getCodexSessionsFromDb` and `getCodexRolloutPaths`.

**E2.** `src/sources/codex/index.ts` `discoverCodexSessions` returns the state database's sessions when `getCodexSessionsFromDb` gives any, and parses rollout files otherwise, which includes a missing or unopenable database; `searchCodexSessions` maps those sessions by `backingRef` and calls `parseCodexSession` for a hit whose file is not in the map.

**E3.** `src/sources/codex/index.ts` `parseCodexSession` sets `projectDir` to `tildify(cwd)` or `tildify(dirname(filePath))`, and `tildify` in `paths.ts` compares against `HOME`.

### Lists

**E4.** `src/sources/codex` holds no test file.
```sh
find src/sources/codex -name '*.test.ts'
```
→ 0 lines
