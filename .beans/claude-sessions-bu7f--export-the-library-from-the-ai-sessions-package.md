---
# claude-sessions-bu7f
title: Export the library from the ai-sessions package
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:33:27Z
updated_at: 2026-12-01T21:45:36Z
parent: claude-sessions-j6a0
blocked_by:
    - claude-sessions-qgv7
---

## Review

**Decision: the `ai-sessions` package exports `projects`, `sessions`, `search` and `session` from its root, so another Bun program can `import { search } from "ai-sessions"`.**
- A library API: async functions that read Claude, Codex, omp and OpenCode sessions together (you cannot pick one) and return plain objects with ISO-8601 times
- `projects` is new: the projects with sessions, newest activity first, each with its session count and newest session
- The CLI, its output and its options do not change

| Situation | What you'll see |
|---|---|
| `await projects({ limit: 5 })` | Five objects `{ project, sessions, lastActiveAt, latest }`, newest activity first |
| `await sessions({ project: "/home/me/app" })` | One object per session in that folder, newest first; without `project`, every project |
| `await session("nope")` | Rejects with `Session not found: nope` |
| `limit: 0` or a non-integer on `projects`, `sessions` or `search` | Rejects with `limit must be a positive integer` |

**Breaks or can't be undone:** nothing; `package.json` gains an `exports` map exposing only the root, so a deep import such as `ai-sessions/src/...` stops resolving.

**Not in this bean:** `--json` output (`Print list, search and show as JSON or JSONL`); the omp `sessions` global (`Expose ai-sessions as a sessions global in omp eval cells`); the archive's `prompts` and `recaps` (not planned).

**My choices, unconfirmed:** `project` names a folder, as in archive; times are `startedAt` and `lastActiveAt`, not archive's `created` and `modified`; no `limit` means everything, where the omp global defaults to 20.

**Background**: `package.json` has a `bin` and no `exports` [E1]. The blocker (`Run list, search and show through library functions that return records`) leaves `sessions`, `search` and `session` in `src/services/library.ts` with absolute `project` paths, and `groupByProject` taking those records. `groupByProject` already groups sessions by folder and orders groups and sessions by newest activity [E2].

## The edit

### Commit 1: Add `projects` to the library

`projects(options)` takes `sessions`' filters, groups the result with `groupByProject` and cuts to `limit`. A record carries the absolute `project`, its session count, `lastActiveAt` and `latest`, the newest session's record. `projects`, `sessions` and `search` share one `limit` check that rejects anything but a positive integer with `limit must be a positive integer`. `list` keeps rendering grouped sessions and does not call `projects`.

### Commit 2: Publish the entry

`src/library.ts` is the package entry. It exports `projects`, `sessions`, `search` and `session` bound to the real sources, the record and option types, and the two error classes; no `cmd*`, renderer or `createLibrary`. `package.json` gets `"exports": { ".": "./src/library.ts" }`. The README gains a "Library" section with an example per function.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/services/library.test.ts src/library.entry.test.ts` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) `projects` over sessions in three folders, one only evals: folders newest first with counts and `latest` the newest session; the eval folder appears only with `includeEvals`; `limit: 2` keeps two.
- [ ] (commit 1) `limit: 0` and `limit: 1.5` reject with `limit must be a positive integer`, on all three functions.
- [ ] (commit 2) `src/library.entry.test.ts` links the repo as `node_modules/ai-sessions` in a temp project and runs `bun` there on `import * as lib from "ai-sessions"` → its runtime keys are exactly the four functions and the two error classes.

### Manual

- [ ] (commit 2) In that temp project, `bun -e 'import {projects} from "ai-sessions"; console.log((await projects({limit:3})).map(p => p.project))'` → the first three folders `bun src/index.ts list` prints, in the same order, in absolute form.

---

## Evidence

### Code

**E2.** `src/services/grouping.ts` `groupByProject` groups sessions by folder, sorts each group newest first and the groups by their newest activity.

### Lists

**E1.** `package.json` has no `exports` today: `jq 'has("exports")' package.json` → prints `false`, after prints `true`
