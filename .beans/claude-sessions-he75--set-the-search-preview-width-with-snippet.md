---
# claude-sessions-he75
title: Set the search preview width with --snippet
status: draft
type: feature
created_at: 2026-12-02T00:12:10Z
updated_at: 2026-12-02T00:12:10Z
parent: claude-sessions-nrli
blocked_by:
    - claude-sessions-qgv7
---

## Review

**Decision: `search` takes `--snippet <n>` to set how many characters of each hit's preview it prints.**

- An output budget per hit: an agent that wants many sessions in little context narrows previews, and `--snippet 0` drops them.
- Works for every source, since it acts on the rendered preview.
- The default stays 100 characters; nothing else changes.

| Situation | What you'll see |
|---|---|
| `search <term> --snippet 40` | Each preview at most 40 characters around the match, as the 100 today. |
| `search <term> --snippet 0` | The hit lines without previews. |
| `--snippet` not a non-negative integer | `Error: --snippet must be a non-negative integer.`, exit 1 |

**Breaks or can't be undone:** nothing; the default is unchanged.

**Not in this bean:** byte budgets for `show` and `search` (claude-sessions-e6uv); a per-session line (claude-sessions-wz08).

**My choices, unconfirmed:** `--snippet 0` allowed and meaning no preview; the error wording.

**Background**: `renderSearchResults` fixes the preview width at `MAX_SEARCH_PREVIEW` (100) [E1]. The library bean (claude-sessions-qgv7) moves the preview into its records as `match.preview`, so the width becomes a library search option. `args.ts` has a positive-integer parser, not a non-negative one [E2].

## The edit

### Commit 1: `--snippet` on search

The preview width becomes a library search option, 100 by default, passed through to the snippet the record carries; `0` gives an empty preview and the renderer omits the preview line. `args.ts` reads `--snippet` as a non-negative integer with the table's error. `help.ts` documents it.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/output src/cli src/services` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) Previews are at most `n` characters for `n` 20 and 100, around the match; `0` prints no preview lines.
- [ ] (commit 1) `args.test.ts`: the `--snippet` error row, and `--snippet 0` accepted.

---

## Evidence

### Code

**E1.** `src/output/human.ts` `renderSearchResults` previews each hit through `snippetAround` with the constant `MAX_SEARCH_PREVIEW`.

### Lists

**E2.** `src/cli/args.ts` parses integer options only through `parsePositiveInt`: `grep -c parsePositiveInt src/cli/args.ts` → prints `4`
