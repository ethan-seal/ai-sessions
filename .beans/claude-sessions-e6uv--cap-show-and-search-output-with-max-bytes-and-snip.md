---
# claude-sessions-e6uv
title: Cap show and search output with --max-bytes
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:37:22Z
updated_at: 2026-12-01T21:56:29Z
parent: claude-sessions-nrli
blocked_by:
    - claude-sessions-uegy
    - claude-sessions-s5wo
    - claude-sessions-bb6w
    - claude-sessions-kmjd
    - claude-sessions-qgv7
---

## Review

**Decision: `show` and `search` take `--max-bytes <n>` to cap the text they print.**

- Output budgets: an agent that sets them knows the most a call can put in its context, and the cut names where to continue.
- Cuts fall between whole units (entries for `show`, sessions for `search`); an oversize first entry is the one exception.
- The flag works for every source, since it acts on the rendered text.

| Situation | What you'll see |
|---|---|
| `show <id> --max-bytes 4000` on a longer session | The header and whole entries up to 4000 bytes, then `[... cut at 4000 bytes; 31 more entries: show <id> --records 4290012-4503310]`. A first entry over the budget is cut at it and followed by `[... entry cut; full text: show <id>#4182913]`. |
| `search <term> --max-bytes 2000` | Whole session blocks up to 2000 bytes (the `Found` line included), then `  ... and 37 more`. A first block over the budget prints no sessions. |
| `--max-bytes` not a positive integer | `Error: --max-bytes must be a positive integer.`, exit 1 |

**Breaks or can't be undone:** nothing; defaults are unchanged.

**Not in this bean:** the preview width (claude-sessions-he75); a per-session line (the compact search bean); how budgets apply to JSON output (the JSON bean); `--limit` (the search limit bean, whose `  ... and N more` line this reuses); which hit survives per session (the ranking beans).

**My choices, unconfirmed:** bytes counted in UTF-8 and the notice line not counted; cuts between whole units; the trailing wording.

**Background**: `renderSearchResults` prints every result it is given [E1]. `cmdShow` builds the whole transcript text and pages it [E2]. The positive-integer parser the options need exists in `args.ts` [E3].

## The edit

### Commit 1: `--max-bytes` on search

`renderSearchResults` takes a byte budget: it adds a session block while the text so far fits, then the trailing line of the table, counting the sessions left. It applies after `--limit`, `--cwd` and `--days`, so the trailing count is of what those left.

### Commit 2: `--max-bytes` on show

`renderTranscript` takes the same budget and cuts at entry boundaries with the notice of the table, naming the first unprinted entry's address and the session's last address (`--records`). Applies to the plain, `--short`, `--digest` and `--around` views alike.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/output src/cli` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) Over generated result lists (seeded): the printed text, notice aside, is at most `n` bytes for every `n`, shows a prefix of the results, and the count in the trailing line equals the results left.
- [ ] (commit 2) Over generated entries with multi-byte text: output at most `n` bytes plus the notice, no split character; the notice's first address is that of the first unprinted entry; `--records <that>-<last>` then prints the rest, so the two runs together hold every entry once.
- [ ] (commits 1, 2) `args.test.ts`: the `--max-bytes` error row for search and for show.

### Manual

- A real session of several MB: `show <id> --max-bytes 20000 | wc -c` is about 20000.
- Negative: count characters instead of bytes locally; the multi-byte test fails. Restore it.

## Do not

- Do not cut a UTF-8 sequence: measure with `Buffer.byteLength` and cut on characters.
- Do not apply the budget before `--limit`, `--cwd` or `--days`: the trailing count must name what a caller would still see.

---

## Evidence

### Code

**E1.** `src/output/human.ts` `renderSearchResults` prints every result it is given.

**E2.** `src/commands/show.ts` `cmdShow` passes the whole `renderTranscript` string to `outputViaPager`.

### Lists

**E3.** `src/cli/args.ts` has the positive-integer parser, used by `--days` and `--limit`: `grep -c parsePositiveInt src/cli/args.ts` → prints `4`
