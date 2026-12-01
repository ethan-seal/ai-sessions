---
# claude-sessions-amk0
title: Choose the search order with --sort time or hits
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:35:54Z
updated_at: 2026-12-01T21:56:28Z
parent: claude-sessions-dmt8
blocked_by:
    - claude-sessions-lzrl
    - claude-sessions-lbln
    - claude-sessions-s5wo
    - claude-sessions-qgv7
---

## Review

**Decision: `search --sort time|hits` chooses the order of sessions: `time` newest first, `hits` most matching messages first.**
- Like the sort option of omp's archive search
- `hits` is the order the ranking bean makes the default; `time` ignores the counts and shows the same text
- Nothing else about the output changes

| Situation | What you'll see |
|---|---|
| `search foo --sort time` | Sessions most recently active first; sessions active at the same moment come in a fixed order, the same on every run |
| `search foo --sort hits`, or no `--sort` | Sessions with the most matching messages first |
| `--sort` with another value or no value | `Error: --sort must be time or hits.`, exit 1 |
| `--sort time --limit 5` | The 5 most recently active sessions, then the line saying how many more matched |

**Breaks or can't be undone:** nothing.

**Not in this bean:** the two orders and the hit count (`Print sessions in one total order` and `Group search hits per session and rank sessions by hits`, blockers); the cap (`Limit search results with --limit`, a blocker); the `sort` option of the library (`Run list, search and show through library functions that return records`).

**My choices, unconfirmed:** no `--sort` means `hits`, the order the ranking bean makes the default, so `--sort hits` exists to name it; the dates printed on a `time` listing are start dates, so they need not look sorted.

**Background**: `searchSessions` returns each source's results concatenated, unordered, and takes only the sources and the term [E1]. The blockers order them: by `compareSessions`, newest activity first with ties by id, and by `hitCount`, best role and last match before that comparator breaks ties. `cmdSearch` filters the results after `searchSessions`, takes its options from `SearchOpts`, which has no order option, and prints them in the order it gets [E2].

## The edit

### Commit 1: Choose the order with --sort

`--sort time|hits` is read by `parseSearchArgs` into `SearchOpts`; a `--sort` with no value, or any other value, throws the error above with its `Error: ` prefix in the message, since `main.ts` prints it as is [E3]. `cmdSearch` passes the choice to `searchSessions`: `hits` leaves the ranking as it is, `time` orders by `compareSessions` alone. `--limit` applies after the filters and the order. The usage error, `help.ts`, `./README.md` and `claude-skill/SKILL.md` list the option.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/cli src/services` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) `parseCliArgs` gives `sort: "time"` and `sort: "hits"`; `--sort x` and a trailing `--sort` throw `Error: --sort must be time or hits.`; no flag gives no choice.
- [ ] (commit 1) in a new `src/services/search.test.ts` with fake sources, results where the most hits are in the oldest session come back oldest-first for `hits` and newest-first for `time`; with no flag the order equals `hits`.
- [ ] (commit 1) `time` with `--limit 2` keeps the two newest.

### Manual

- `bun src/index.ts search functools --sort time` and `--sort hits` list the same sessions in two orders.
- Negative: make `time` ignore the choice locally; the order test fails. Restore it.

## Do not

- Do not give `time` a second comparator: ties break by `compareSessions`, or two runs print different orders.

---

## Evidence

### Code

**E1.** `src/services/search.ts` `searchSessions` takes `(sources, term)` and returns the results of each source one source after another, with no order of its own.

**E2.** `src/commands/search.ts` `cmdSearch` filters evals, folder and days after `searchSessions`, takes its options from `SearchOpts`, which has `cwd`, `days` and `includeEvals`, and orders nothing itself.

**E3.** `src/cli/args.ts` `parseSearchArgs` reads `--cwd`, `--days` and `--include-evals`, its usage error lists exactly those, and `src/cli/main.ts` prints a parser error's message as it is, then exits 1.
