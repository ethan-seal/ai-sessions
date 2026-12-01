---
# claude-sessions-o26z
title: Expose ai-sessions as a sessions global in omp eval cells
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:34:22Z
updated_at: 2026-12-01T21:46:02Z
parent: claude-sessions-j6a0
blocked_by:
    - claude-sessions-bu7f
---

## Review

**Decision: a startup script gives omp's JavaScript cells a `sessions` global that prints listings and hands back the results as objects.**
- `sessions.sessions`, `sessions.search` and `sessions.session` do what `ai-sessions list`, `search` and `show` do; `sessions.projects` lists the projects that have sessions
- The options are those of omp's archive tool: `silent: true` skips the listing; `project` omitted is the cell's directory, `"*"` is every project, anything else a path (`~` expanded, relative to the cell's directory); `limit` is 1 to 500, default 20
- `await sessions.search("dataflow", { project: "*" })` searches Claude Code, OpenCode, Codex and omp together; nothing in omp changes, and Python cells do not get it

| Situation | What you'll see |
|---|---|
| `await sessions.search("dataflow")` in a cell whose directory is `~/app` | `Sessions in ~/app matching "dataflow", newest first:`, then per hit `- <13-char id> · <age> · <title>` and `  [<role>] "<snippet>"`; the cell gets the hits back as objects |
| `project: "*"` | `across all projects` in place of `in ~/app`, and each hit line also names its project |
| `silent: true` | Nothing printed; the objects are returned |
| `limit: 0`, `501`, `1.5`, or an empty `project` | Throws `sessions.search() limit must be an integer from 1 to 500` or `sessions.search() project must be a non-empty string` |

**Breaks or can't be undone:** nothing; a cell that declares its own `sessions` variable shadows the global.

**Not in this bean:** loading the script in every cell (`Load the sessions global from omp's config`); the archive's `prompts` and `recaps` (not planned); options that later search and show beans add.

**My choices, unconfirmed:** 13-character ids, as `archive` prints; ages `5m ago`, `3h ago`, `4d ago`, then the date from 30 days on; `session` prints the last `limit` entries, each cut to 300 characters, and returns all of them; options other than `silent`, `project` and `limit` go to the library unchanged; the library is found beside the `ai-sessions` on `PATH` (the Nix layout), else at `AI_SESSIONS_LIBRARY`.

**Background**: omp runs each `eval.startupScripts` file in every new JavaScript worker as `%load` would [E1]. The package exports `projects`, `sessions`, `search` and `session` (`Export the library from the ai-sessions package`): `project` is an absolute path or omitted for every project, `search` lists newest first and takes `limit`, each hit carries a `match.preview` snippet, and nothing prints. The cell's directory is `sh("pwd")`; `process.cwd()` follows it only in omp's subprocess worker and not while another cell runs [E1].

## The edit

### Commit 1: Add the global with `projects` and `sessions`

`src/omp/sessions.js`, a plain script like omp's `workflow.js`, sets `globalThis.sessions` to a frozen object. It does nothing at load: the library is imported on the first call, from `AI_SESSIONS_LIBRARY` or else `../lib/ai-sessions/src/library.ts` beside the real path of `Bun.which("ai-sessions")`; with neither it throws `sessions: ai-sessions library not found; put ai-sessions on PATH or set AI_SESSIONS_LIBRARY`.

A method validates its options, resolves `project` at call time against `sh("pwd")`, calls the library, prints through `log` unless `silent`, and returns the library's results. Listings follow `archive`'s shapes: `- <id> · <age> · [<project> ·] <title>` per session; `No sessions in ~/app.` and `No projects with sessions yet.` for empty results, which return `[]`.

### Commit 2: Add `sessions.search`

`search(query, options)` prints the table's listing, with the hit's `match.preview` under its line, and forwards its other options to the library. An empty result prints `No sessions in ~/app matching "dataflow".`.

### Commit 3: Add `sessions.session`

`session(id, options)` prints the header (id, project, title, start) and the last `limit` entries, each cut to 300 characters, and returns the session with all entries. Other options go to the library.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/omp/sessions.test.ts` | exit 0 |
| `bun run check` | exit 0 |

`src/omp/sessions.test.ts` evaluates the script's text with captured `log` and `sh`, and `AI_SESSIONS_LIBRARY` set to a stub module:

- [ ] (commit 1) a missing library path: loading defines `sessions` and throws nothing; the first call throws the not-found message.
- [ ] (commit 1) `project` omitted gives the library the directory `sh("pwd")` returns; `"*"` gives none; `"~/x"` and a relative path give absolute ones.
- [ ] (commit 1) `projects` and `sessions` print the listing shapes for a fixed result set, with and without `"*"`; `silent: true` prints nothing and returns the same results; empty results print the messages above.
- [ ] (commit 1) `limit` defaults to 20; `0`, `501`, `1.5` and an empty `project` throw the messages above.
- [ ] (commit 2) `search` prints the table's lines for a fixed result set and forwards an extra option to the stub.
- [ ] (commit 3) `session` prints the last `limit` entries cut at 300 characters, returns all of them, and forwards an extra option.

### Manual

It needs a real omp worker, which shows how `import()` of an absolute path and `sh("pwd")` behave there.

- [ ] (commit 2) In an omp JavaScript cell, set `process.env.AI_SESSIONS_LIBRARY = "<repo>/src/library.ts"`, `%load <repo>/src/omp/sessions.js`, then `await sessions.search("functools", { project: "*", limit: 3 })` → three hits, newest first, the first three `bun src/index.ts search functools --limit 3` lists.
- [ ] (commit 1) `await sessions.sessions({ silent: true })` in two cells with different directories → the first cell's project's sessions, then the second's.

### Code review

The script touches no global but `sessions`, and reads no session data itself.

## Do not

- Do not import the library at load: every JavaScript worker runs the script, and the import opens the cache databases.
- Do not resolve the directory when the script loads: it is the worker's directory then, not the cell's.

---

## Evidence

### Outside

**E1.** omp `packages/coding-agent/src/eval/js/context-manager.ts` `loadStartupScripts` runs each file as `%load` would in every new worker. `worker-core.ts` `#syncProcessCwd` calls `process.chdir` to the session cwd before a cell only when the evaluator runs as a subprocess with a `chdir` option and no other cell is mid-run; `sh` starts in the session cwd (`prompts/tools/eval.md`). Local clone `~/Reading/oh-my-pi-disable-builtins`, read 2026-12-01.
