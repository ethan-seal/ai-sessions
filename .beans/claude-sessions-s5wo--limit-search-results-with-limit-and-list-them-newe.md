---
# claude-sessions-s5wo
title: Limit search results with --limit
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:31:46Z
updated_at: 2026-12-01T21:56:28Z
parent: claude-sessions-dmt8
blocked_by:
    - claude-sessions-lzrl
    - claude-sessions-lbln
    - claude-sessions-qgv7
---

## Review

**Decision: `search` gains `--limit <n>`, printing only the first n sessions of its order.**
- The cap omp's archive `search` has (`limit`); no limit is the default, as today
- The `Found N sessions` line keeps counting every match; a last line says how many were left out
- Nothing else about the output changes

| Situation | What you'll see |
|---|---|
| `search foo --limit 5` with 42 matching sessions | The first 5 sessions, then `  ... and 37 more` |
| `search foo` | Every match, as today |
| `--limit 0`, `--limit x` or `--limit` with no value | `Error: --limit must be a positive integer.`, exit 1 |

**Breaks or can't be undone:** nothing.

**Not in this bean:** the order of the sessions (`Print sessions in one total order`, the blocker, and `Choose the search order with --sort time or hits`); JSON output (`Print list, search and show as JSON or JSONL`); a lower cost per search: a limit still searches every file.

**My choices, unconfirmed:** the limit counts sessions across all projects, where `list --limit` counts per directory; the trailing line copies `list`'s wording; `search --limit` with no value is an error, where `list --limit` with no value is ignored.

**Background**: `renderSearchResults` prints every result it is given and counts them in the `Found` line [E1]; `renderSessionGroups` already caps a group and prints `  ... and N more` [E2]. `list` reads `--limit` through `parsePositiveInt` only when a value follows it [E3][E4]; `parseSearchArgs` does not know the flag.

## The edit

### Commit 1: Share the truncated-count line

`moreLine(hidden)` in `human.ts` is the `  ... and <n> more` line; `renderSessionGroups` uses it. Output unchanged.

### Commit 2: Cap search results with --limit

`--limit <n>` is read by `parseSearchArgs` through `parsePositiveInt`; unlike `list`, a `--limit` with no value throws the error above. `renderSearchResults(term, results, limit?)` prints the first n results, counts all of them in the `Found` line and ends with `moreLine` when some were left out; `cmdSearch` passes the option after every filter. The usage error in `parseSearchArgs`, `help.ts`, `./README.md` and `claude-skill/SKILL.md` list the option [E5].

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/cli src/services src/output` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) `renderSessionGroups` prints the same text for a capped group before and after.
- [ ] (commit 2) `parseCliArgs(["search","foo","--limit","3"])` gives limit 3 and the term `foo`; `--limit 0`, `--limit x` and a trailing `--limit` throw `Error: --limit must be a positive integer.`
- [ ] (commit 2) in `src/output/human.test.ts`, 7 results with limit 3 render 3 sessions, `Found 7` and `  ... and 4 more`; limit 7 and limit 20 render no `more` line.

### Manual

- `bun src/index.ts search functools --limit 3` prints three sessions and the `more` line; without `--limit` the first three are the same.

## Do not

- Do not cap before the evals, folder and days filters: the limit counts what would have been printed.

---

## Evidence

### Code

**E1.** `src/output/human.ts` `renderSearchResults` renders every result it is given and writes `results.length` in the `Found` line.

**E2.** `src/output/human.ts` `renderSessionGroups` prints `  ... and <n> more` after a capped group.

**E3.** `src/cli/args.ts` `parseListArgs` reads `--limit` only when an argument follows it, else the loop skips the flag.

**E4.** `src/cli/args.ts` `parsePositiveInt` throws `Error: <flag> must be a positive integer.` for NaN and anything below 1.

### Lists

**E5.** `src/cli/args.ts` reads `--limit` once, in the list parser: `rg -c 'arg === "--limit"' src/cli/args.ts` → prints `1`, after prints `2`
