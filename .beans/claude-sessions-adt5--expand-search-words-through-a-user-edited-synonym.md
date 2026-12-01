---
# claude-sessions-adt5
title: Expand search words through a user-edited synonym file
status: draft
type: feature
created_at: 2026-12-01T21:37:53Z
updated_at: 2026-12-01T21:37:53Z
parent: claude-sessions-zefk
blocked_by:
    - claude-sessions-7mg3
    - claude-sessions-o0r9
---

## Review

**Decision: a synonym file you edit makes a search word also search for the words you listed with it: `taint` finds `dataflow` and `data flow`.**
- Query expansion from a hand-kept list; no model, no embeddings.
- One group per line, terms separated by commas; a group is symmetric, so any member finds every member.
- `--no-synonyms` skips the file; with no file nothing changes.

| Situation | What you'll see |
|---|---|
| `search taint`, with the line `taint, dataflow, data flow` in the file | Sessions with a message holding `taint`, `dataflow` or `data flow` (and the spellings of the last two), previewed from the one that matched |
| `search taint --no-synonyms`, or no synonym file | Only `taint`, as today |
| `search "taint analysis"` with that line | Only the phrase: a group applies to a whole word or quoted phrase, not to part of one |
| A line with fewer than two terms | `Error: <path> line 3: a synonym group needs two or more terms separated by commas.`, exit 1 |

**Breaks or can't be undone:** nothing stored.

**Not in this bean:** spelling variants (Match a search word's spelling variants: data flow, data-flow, dataflow, the blocker); a command to edit or list the file; synonyms from the session text (not planned).

**My choices, unconfirmed:** the file is `$XDG_CONFIG_HOME/ai-sessions/synonyms`, else `~/.config/ai-sessions/synonyms`; `#` starts a comment and blank lines are ignored; a word in two groups gets both; groups are not chained (`a, b` and `b, c` do not make `a` find `c`); a malformed line stops the search instead of being skipped; `--no-synonyms` as the name; `help` names the path.

**Background**: `search` reads one query whose words have alternatives (the query bean, the blocker of the spelling bean); the index asks for rows holding any alternative and the prefilters pass a text holding one, so an expanded word needs no source or index change. The user data directories already follow `XDG_CACHE_HOME` with a `~/.cache` fallback [E1]; nothing reads a config directory [E2].

## The edit

### Commit 1: Read the synonym file

`readSynonyms(path)` returns the groups in the file, or none when it is absent, and throws the table's error naming the file and line. `synonymFile()` in `src/shared/paths.ts` gives the path as the choices state it; nothing else reads the environment.

### Commit 2: Expand query words through the groups

After parsing, each word or quoted phrase of the query whose lowercase text equals a member of a group gets every member of that group as alternatives, then the spelling bean's variants of each. `search` parses `--no-synonyms` and skips the file, including its read. `help.ts` and the user docs name the option and the path.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/domain src/shared src/cli` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) `readSynonyms` over a temp file with comments, blank lines and spaces around commas gives the groups; a missing file gives none; a one-term line throws the message with its line number.
- [ ] (commit 2) With the group `taint, dataflow, data flow`, a Claude fixture holding `dataflow` in one message and `Data Flow` in another is found by `search taint` through the index and through a scan; `search "taint analysis"` and `--no-synonyms` find neither.
- [ ] (commit 2) A word in two groups finds both groups' members; `a, b` with `b, c` leaves `a` not finding `c`.

### Manual

- Put `taint, dataflow, data flow` in the file and run `bun src/index.ts search taint`: sessions that only say `dataflow` appear, the preview showing that word.
- Negative: break a line to one term; the error names the file and line.

### Code review

- The file is read only when the query has a word and `--no-synonyms` is absent.

## Do not

- Do not expand an added alternative through the groups again: `a, b` and `b, c` would chain, and the result would depend on the order of the lines.

---
## Evidence

### Code

**E1.** `src/shared/paths.ts` builds the cache file path from `XDG_CACHE_HOME` with a `~/.cache` fallback.

### Lists

**E2.** No source file reads `XDG_CONFIG_HOME`: `rg -c 'XDG_CONFIG_HOME' src` → exit 1
