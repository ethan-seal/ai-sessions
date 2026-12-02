---
# claude-sessions-wz08
title: Print search hits one line per session with --compact
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:38:20Z
updated_at: 2026-12-02T00:12:10Z
parent: claude-sessions-nrli
blocked_by:
    - claude-sessions-6y69
    - claude-sessions-lbln
    - claude-sessions-ui54
    - claude-sessions-e6uv
    - claude-sessions-qgv7
    - claude-sessions-he75
---

## Review

**Decision: `search --compact` prints one line per session, with its hit count, date span and folders, and no preview.**

- A compact listing: an agent scanning 40 sessions for a term reads about 100 bytes each, then passes the `<id>#<record>` from that line to `show`.

| Situation | What you'll see |
|---|---|
| `search <term> --compact` | The `Found N sessions` header as today, then per session `2026-11-01 → 2026-11-14  <id>#4182913  [claude]  14 hits  ~, ~/Programming/mechanic`, a one-day session showing one date; no preview lines and no blank lines between sessions. |
| A session from omp, Codex or OpenCode | The same line without the hit count. |
| `--compact` with `--limit`, `--max-bytes`, `--cwd`, `--days`, `--sort` | Those apply as without `--compact`. |
| `--compact` with `--snippet` | `Error: --compact prints no previews; drop --snippet.`, exit 1 |

**Breaks or can't be undone:** nothing; without the flag output is unchanged.

**Not in this bean:** the hit counts, spans and folders themselves (claude-sessions-lbln, claude-sessions-ui54); a compact `list`; JSON output (claude-sessions-vcxu).

**My choices, unconfirmed:** the column order; two spaces between columns; dates without times; `hits` and `hit` wording as in the grouping bean; `--compact` with `--snippet` an error.

**Background**: Written against the tree after the blockers. `renderSearchResults` prints a three-line block per session [E1]. `parseSearchArgs` adds every argument it does not recognise, `--` flags included, to the search term [E2], and `renderSearchResults` takes no options today [E1].

## The edit

### Commit 1: Extract search result field formatters

Behaviour-preserving. The block loop of `renderSearchResults` builds the date span, `<id>#<record>`, the hit count and the folders inline; each moves into its own helper in `human.ts` (`formatSpan(result, withTime)`, `formatAddress`, `formatHitCount`, empty when `hitCount` is absent, and `formatFolders`). The block calls them and prints the same bytes.

### Commit 2: `--compact`

`parseSearchArgs` gets a `--compact` branch before the fallback that joins words into the term, and its usage string lists the flag; `SearchOpts` carries it to `renderSearchResults`. With it the renderer prints, in place of a block per session, the table's line built from the commit 1 helpers (date only), and the byte budget and trailing `... and N more` line apply to those lines. `help.ts`, `./README.md` and `claude-skill/SKILL.md` list the flag.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/output src/cli` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) The existing search renderer tests pass unchanged.
- [ ] (commit 2) Renderer over fixed results: a Claude session with count, span and two folders; a one-day session; a session without a count: lines as in the table, each a single line holding `id#record` and folders, no blank lines between sessions.
- [ ] (commit 2) `args.test.ts`: `search foo --compact` sets the option and searches `foo`; `--compact` with `--snippet` raises the error; with the other options it parses.

### Manual

- `search <common term> --compact | wc -c` against the same without it, over real history; the `id#record` on a line, passed to `show`, finds the session.
- Negative: print the preview locally; the no-preview test fails. Restore it.

---

## Evidence

### Code

**E1.** `src/output/human.ts` `renderSearchResults(term, results)` takes no options and pushes, for each result, a line with date, id, source tag and `projectDir`, a line with `[role] "preview"`, and an empty string.

**E2.** `src/cli/args.ts` `parseSearchArgs` appends any argument it does not recognise to the search term, including ones starting with `--`.
