---
# claude-sessions-nbwl
title: Search per-session file groups in searchFileTree
status: draft
type: task
tags:
    - refactor
created_at: 2026-12-02T00:23:33Z
updated_at: 2026-12-02T00:23:33Z
parent: claude-sessions-zefk
blocked_by:
    - claude-sessions-oi4q
---

## Review

**Refactor: `searchFileTree` searches per-session groups of files (`{ sessionPath, paths }`) and reports each group's first hit under its session path; Claude and omp pass one-file groups, so results do not change.**

**For:** claude-sessions-1rs3 (Claude subagent transcripts) and claude-sessions-o4ox (omp subagent runs), which each add files that belong to a session but must be reported under it. Without it each source groups files its own way around the shared search.

**Not in this bean:** adding any subagent or saved-output file to a group (the beans above).

**Background**: after claude-sessions-oi4q, `searchFileTree` in `src/shared/cache/` takes a flat list of paths and calls `toResult(path, hit)` with the hit's own path, one result per file; the message index drops the rows of every path a refresh is not given. Today the Claude and omp sources each build a result from the summary of the file that matched [E1].

## The edit

### Commit 1: Search per-session file groups

`searchFileTree` takes groups `{ sessionPath, paths }` in place of a flat list. It refreshes the index with every path of every group in one call, answers each file as today, keeps the first hit per group in path order, and calls `toResult(sessionPath, hit, hitPath)`. A group whose session file is missing gives no result. Claude and omp pass one group per session file holding only that file.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/shared src/sources` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) Search results over the Claude and omp generators' histories are unchanged, through the index and by scan.
- [ ] (commit 1) `searchFileTree` over a temp tree with two-file groups: the first file's hit wins over the second's; a hit only in the second is reported under `sessionPath` with its own `hitPath`; the index holds rows of both files after a refresh.

### Manual

- `bun src/index.ts search functools` output is identical before and after.

## Other steps

- [ ] (commit 1) Comments on `getClaudeJsonlPaths`, `ompSessionPaths` and `SummaryStore.summary`: session files only; files under a session directory are searched in its group, never listed or given to the summary store.

## Do not

- Do not refresh the index per group: each refresh deletes the rows of every path it is not given.

---

## Evidence

### Code

**E1.** `src/sources/claude/index.ts` `searchResult` reads `store.summary(filePath)` of the file the hit was found in; `src/sources/omp/index.ts` `searchOmpRecords` builds the result with `summarizeOmpSession(filePath, records)` of the matched file.
