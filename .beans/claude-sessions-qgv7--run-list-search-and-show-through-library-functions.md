---
# claude-sessions-qgv7
title: Run list, search and show through library functions that return records
status: draft
type: task
priority: normal
tags:
    - refactor
created_at: 2026-12-01T21:32:52Z
updated_at: 2026-12-01T21:56:28Z
parent: claude-sessions-j6a0
---

## Review

**Refactor: `list`, `search` and `show` get their sessions from `createLibrary(sources)`, three source-neutral async functions returning plain records, instead of each command filtering `discoverSessions` and `searchSessions` output.**

**For:** `Print list, search and show as JSON or JSONL`, which prints these records; `Export the library from the ai-sessions package`, which publishes them; every bean that adds a `list`, `search` or `show` option or a session field (limit, sort, project scope, query syntax, role filter, ranking, record addresses, digest, budgets, the long-session folders), which is blocked by this one so each lands once, in the library.

**Not in this bean:** `projects` and the package `exports` (the package bean); `resume`, which stays as it is (not planned for the library); the omp global.

**Background**: each command calls `getSessionSources()` and filters evals, scope and `--days` itself; `list` also applies a positional filter and caps each project group [E1]. `groupByProject` and the renderers take domain summaries: `~` folders, `""` for a missing time [E2]. `show` searches every session, evals included, and prints not-found itself [E3]. Services take `sources` as an argument [E4].

## The edit

### Commit 1: Pin the CLI's output

`src/cli/output.test.ts` runs `bun src/index.ts` as a subprocess in `TZ=UTC` with `HOME`, `XDG_CACHE_HOME`, `CODEX_HOME` and `PI_CODING_AGENT_DIR` in a temp directory [E5], seeded with Claude sessions in two real project folders, one a skill eval. It compares exact stdout for `list`, `list --limit 1`, `list --days`, `list --cwd` (spawned in a project folder), `list ~/`, `search`, `search --days`, `search --cwd`, `search --include-evals`, `show`, `show --short`, `show` of the eval session, and stderr and exit code for `show` of an unknown id and of an ambiguous prefix. Green on the current code.

### Commit 2: Add the library

`createLibrary(sources)` in `src/services/library.ts` returns `sessions(options)`, `search(query, options)` and `session(id)`; `library` binds it to `getSessionSources()`. Each filter `list` and `search` have today (`--cwd` scope as a folder, `days`, `includeEvals`) is an option here with the order the CLI gives; `list`'s per-group cap and positional filter are not. A source that fails is dropped, as today. A doc comment says the library never reads `process.cwd()` and that omitted scope means every project.

```ts
type Session = { id; source; project; folders; cwd; title; firstMessage; startedAt; lastActiveAt }
type SessionHit = Session & { match: { role; text; preview } }
type SessionDetail = Session & { entries: { at; role; text; toolName?; command?; fileRefs? }[] }
```

- `project` and `folders` are absolute paths (`untildify` of the summary's; `folders` is `[project]` until the long-session bug adds every folder); a time is ISO-8601 or `null`, entries' `at` included.
- `match.text` is the hit's one-line text; `match.preview` is the 100-character snippet `renderSearchResults` cuts today.
- `session` finds sessions among all of them, evals included, and throws `SessionNotFoundError` (`Session not found: <id>`) or `AmbiguousSessionIdError`.

### Commit 3: Run the commands through it

`cmdList`, `cmdSearch` and `cmdShow` call `library` and render its records; `--cwd` passes `process.cwd()`. `cmdList` keeps its positional filter (case-insensitive substring of the `~` folder, `--cwd` first) and per-group `--limit`. `groupByProject` and the renderers take records and print the `~` form and `null` as `""`; the search renderer prints `match.preview`. `cmdShow` prints `SessionNotFoundError` to stderr, exit 1. Output is unchanged.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/cli/output.test.ts` | exit 0 after each commit, unedited |
| `bun run check` | exit 0 |

New tests in `src/services/library.test.ts`, with fake `SessionSource`s:

- [ ] (commit 2) filters: eval sessions are dropped unless `includeEvals`; `days` keeps `lastActiveAt || startedAt` inside the window; a folder scope keeps a session whose project is that folder.
- [ ] (commit 2) records: times are ISO or `null` (also entries' `at`); `project` and `folders` are absolute; `match.preview` is at most 100 characters around the match.
- [ ] (commit 2) `session`: an exact id beats a longer prefix match; a unique prefix gives its entries; an eval session is found; two matches throw the ambiguity error; none throws `Session not found: nope`.
- [ ] (commit 2) a source that throws leaves the other sources' records.
- [ ] (commit 3) `groupByProject` over records orders groups and sessions as over summaries.

### Manual

- [ ] (commit 3) Drop `includeEvals` from the library locally → `output.test.ts` fails; restore it.

### Code review

The commands no longer filter sessions.
```sh
grep -cE 'skillEval|sessionCutoff' src/commands/list.ts src/commands/search.ts
```
```expect
src/commands/list.ts:0
src/commands/search.ts:0
```

## Do not

- Do not let a record carry a `~` path or `""` for a missing time: the renderers still print the same text, so `output.test.ts` stays green while `--json` prints the wrong value.
- Do not edit `output.test.ts` in commit 2 or 3 to make it pass; the output is the contract.

---

## Evidence

### Code

**E1.** `src/commands/list.ts` and `src/commands/search.ts` each call `getSessionSources()`, drop `skillEval` sessions, compare `--days` against `lastActiveAt || startedAt` and `--cwd` against `tildify(process.cwd())`; `list` also filters groups by a substring of `projectDir` unless `--cwd` is given, and `renderSessionGroups` caps each group at `--limit`.

**E2.** `src/services/grouping.ts` `groupByProject` and `src/output/human.ts` take `SessionSummary`, `SearchResult` and `ProjectGroup`; every source `tildify`s `projectDir`; `startedAt` and `lastActiveAt` can be `""` (Claude and Codex with no timestamps, omp with a header lacking one).

**E3.** `src/commands/show.ts` searches the unfiltered discovery output, prints `Session not found: <id>` to stderr and exits 1; `findSessionById` in `src/domain/session.ts` prefers an exact id and throws `AmbiguousSessionIdError`, which `src/cli/main.ts` prints and exits on.

**E4.** `src/services/discovery.ts`, `src/services/search.ts` and `src/services/transcript.ts` take `sources` as an argument and drop a failing source with `Promise.allSettled`; only `source-registry.ts` names the four real ones.

### Lists

**E5.** The sources read under `HOME`, `CODEX_HOME` or `PI_CODING_AGENT_DIR`, so a subprocess with those set to a temp directory sees only a seeded folder: `grep -c 'CLAUDE_DIR = join(HOME' src/sources/claude/index.ts` → prints `1`
