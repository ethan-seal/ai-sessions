---
# claude-sessions-8i0q
title: Scope list and search to a project with --project and --all
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:35:10Z
updated_at: 2026-12-01T21:56:28Z
parent: claude-sessions-dmt8
blocked_by:
    - claude-sessions-ui54
    - claude-sessions-9ccm
    - claude-sessions-qgv7
---

## Review

**Decision: `search` and `list` take `--project <path or text>` and `--all`; a session matches when any folder it ran in does.**
- Works like omp's own project option: give a path, or cover every project; a substring form is added
- A session that started in one folder and moved to another shows up for either
- `list --cwd` tests every folder of a session, as `search --cwd` does after the blocker

| Situation | What you'll see |
|---|---|
| `--project ai-sessions` (not starting with `/`, `~`, `.`) | Sessions with a folder whose path contains `ai-sessions`, case-insensitive |
| `--project ~/Programming/ai-sessions`, `--project ./sub`, `--project ..` | Sessions with a folder equal to that path or inside it; relative paths resolve from the current directory |
| `--all`, or none of the three scope flags | Every project; with `--cwd`, as today, sessions with the current directory as a folder |
| `--project` with `--cwd` or `--all`, `list <filter> --cwd`, or `--project` with no value | `Error: use only one of --cwd, --project and --all.` or `Error: --project needs a path or some text.`, exit 1 |

**Breaks or can't be undone:** `list <filter>` reads a filter starting with `/`, `~` or `.` as a path, where it was a substring; `list <filter> --cwd`, where `--cwd` silently won, is an error; a session is listed under its first folder's heading, which may not match itself.

**Not in this bean:** the `folders` of a summary, and `search --cwd` using them (`Long sessions get their first folder and start date`, the blocker); a default of the current project, which archive has.

**My choices, unconfirmed:** the three forms of `--project`, a path matching its subfolders as a `list` substring did; `--cwd` stays an exact folder; `list <filter>` is `--project <filter>`; `--all` is the explicit default and errors beside the others; a session counts for its `projectDir` as well as its `folders`, so a Claude session with no recorded folder is still found.

**Background**: Today `cmdSearch` compares a session's one `projectDir` to the current directory, and `cmdList` filters whole project groups, by equality for `--cwd` or by lowercase substring of `projectDir` [E1][E2]. A summary has one `projectDir` and one `cwd`; Claude takes `cwd` from the first user record that has one, and falls back to the decoded folder name for `projectDir` [E3]. Folders are compared in the `~` form `tildify` gives, a string-prefix replace [E4].

## The edit

### Commit 1: Filter list sessions before grouping

`cmdList` applies its `--cwd` equality and substring filters to sessions, by `projectDir`, ahead of `groupByProject`, which groups by `projectDir`. Output unchanged.

### Commit 2: Match scope against every folder a session ran in

`sessionInScope(session, scope)` in `src/domain/session.ts` is true when `projectDir` or any of `folders` satisfies the scope: all, the current directory exactly, a path (equal or inside, compared by whole path components), or a substring. `cmdList` and `cmdSearch` filter sessions with it in place of their own code. List groups what is left by `projectDir`, so headings are unchanged.

### Commit 3: Accept --project and --all

`parseScope` turns `--cwd`, `--project <value>` and `--all` into a scope and throws the errors above. `parseSearchArgs` and `parseListArgs` give `--project` its own branch, so a missing value throws instead of joining the search term [E5]; `list`'s filter argument becomes the project value; the commands in `main.ts` take the scope. `src/cli/args.test.ts`'s list expectation changes with it. `help.ts`, `./README.md` and `claude-skill/SKILL.md` list the flags.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/cli src/services src/domain` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) a list group still appears for `--cwd` and a substring exactly as before, on sessions in two projects.
- [ ] (commit 2) `sessionInScope` over sessions with one and with several folders: substring hits any folder and ignores case; a path hits itself and its subfolders and not `~/ab` for `~/a`; `.` resolves from the current directory; a session with no folders is found by its `projectDir`.
- [ ] (commit 2) a list group appears when a later folder of one of its sessions matches, under its `projectDir` heading.
- [ ] (commit 3) `parseScope` throws both errors; none of the flags gives all; `search a --project` throws, where it used to search for `a --project`.
- [ ] (commit 3) `parseCliArgs` for `search a --project b`, `list --all` and `list b` gives the scope.

### Manual

- `bun src/index.ts list --project functools` and `list functools` print the same; a session that began elsewhere and ran in a folder named `functools` appears.
- Negative: compare only `projectDir` locally; the several-folder test fails. Restore it.

## Do not

- Do not test only `projectDir`: the session that moved is lost for its later folder.

---

## Evidence

### Code

**E1.** `src/commands/search.ts` `cmdSearch` keeps a result when `session.projectDir` equals `tildify(process.cwd())` under `--cwd`, and has no other scope.

**E2.** `src/commands/list.ts` `cmdList` filters whole groups after grouping: `--cwd` by equality to `tildify(process.cwd())`, else the positional `filter` by lowercase substring of `projectDir`.

**E3.** `src/domain/session.ts` `SessionSummary` has one `projectDir` and one `cwd` and no list of folders; `src/sources/claude/index.ts` takes `cwd` from the first user record that has one and, without one, decodes `projectDir` from the folder name.

**E4.** `src/shared/paths.ts` `tildify` replaces a leading home directory with `~` by string prefix, so `/home/me2/x` becomes `~2/x` when home is `/home/me`.

### Lists

**E5.** Neither `--project` nor `--all` is known to `src/cli/args.ts`: `grep -cE -e '--project|--all' src/cli/args.ts` → prints `0`
