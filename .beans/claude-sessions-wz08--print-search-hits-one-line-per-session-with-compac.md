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

- A compact listing: an agent scanning 40 sessions for a term reads about 100 bytes each, then fetches one by its address.
- Each line: date span, `<id>#<record>` of the best hit, source, hit count, folders.
- Works for every source; the hit count appears where the source counts (Claude), and is left off for omp, Codex and OpenCode.

| Situation | What you'll see |
|---|---|
| `search <term> --compact` | The `Found N sessions` line, then per session `2026-11-01 → 2026-11-14  <id>#4182913  [claude]  14 hits  ~, ~/Programming/mechanic`; no preview lines or blank lines. |
| A session from omp, Codex or OpenCode | The same line without the hit count. |
| `--compact` with `--limit`, `--max-bytes`, `--cwd`, `--days`, `--sort` | Those apply as without `--compact`. |
| `--compact` with `--snippet` | `Error: --compact prints no previews; drop --snippet.`, exit 1 |

**Breaks or can't be undone:** nothing; without the flag output is unchanged.

**Not in this bean:** the hit counts, spans and folders themselves (Group search hits per session and rank sessions by hits; Long sessions get their first folder and start date); a compact `list`; JSON output (Print list, search and show as JSON or JSONL).

**My choices, unconfirmed:** the column order; two spaces between columns; `hits` and `hit` wording as in the grouping bean; `--compact` with `--snippet` an error.

**Background**: Written against the tree after the blockers. `renderSearchResults` prints, per session, a header line with date, id, source and folder, a preview line and a blank line [E1]. The grouping bean gives each result a hit count and the matches' times, the folders bean a session's folders and date span, the address bean the record address, and the budgets bean a byte budget in that renderer.

## The edit

### Commit 1: `--compact`

`--compact` is a search option. With it `renderSearchResults` prints, in place of a block per session, the one line of the table, built from the fields the blockers add, and the byte budget and trailing `... and N more` line apply to those lines. `help.ts`, `./README.md` and `claude-skill/SKILL.md` list the flag.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/output src/cli` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) Renderer over fixed results: a Claude session with count, span and two folders; one-day session; a session without a count: lines as in the table, no blank lines.
- [ ] (commit 1) Every line is a single line, and a result's id, record and folders appear on it.
- [ ] (commit 1) `args.test.ts`: `--compact` with `--snippet` raises the error; with the other options it parses.

### Manual

- `search <common term> --compact | wc -c` against the same without it, over real history; the id on a line, passed to `show`, finds the session.
- Negative: print the preview locally; the no-preview test fails. Restore it.

## Do not

- Do not compute hit counts here: read them from the result, so a source without counts shows none.

---

## Evidence

### Code

**E1.** `src/output/human.ts` `renderSearchResults` pushes, for each result, a line with date, id, source tag and `projectDir`, a line with `[role] "preview"`, and an empty string.
