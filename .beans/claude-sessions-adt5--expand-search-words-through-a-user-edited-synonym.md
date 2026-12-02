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
- The extra words come only from the list you keep; nothing guesses related words for you.
- One group per line, terms separated by commas; a group is symmetric, so any member finds every member.
- `--no-synonyms` skips the file; with no file nothing changes.

| Situation | What you'll see |
|---|---|
| `search taint`, with the line `taint, dataflow, data flow` in the file | Sessions with a message holding `taint`, `dataflow` or `data flow` (also written `data-flow` or `Data Flow`), previewed from the one that matched |
| `search taint --no-synonyms`, or no synonym file | Only `taint`, as today |
| `search "taint analysis"` with that line | Only the phrase: a group applies to a whole word or quoted phrase, not to part of one |
| A line with fewer than two terms | `Error: <path> line 3: a synonym group needs two or more terms separated by commas.`, exit 1 |

**Breaks or can't be undone:** nothing stored.

**Not in this bean:** spelling variants (Match a search word's spelling variants: data flow, data-flow, dataflow, the blocker); a command to edit or list the file; synonyms from the session text (not planned).

**My choices, unconfirmed:** exclusions (`-taint`) are not expanded, and each alternative of `a|b` is; the file is `$XDG_CONFIG_HOME/ai-sessions/synonyms`, else `~/.config/ai-sessions/synonyms`; `#` starts a comment and blank lines are ignored; a word in two groups gets both; groups are not chained (`a, b` and `b, c` do not make `a` find `c`); a malformed line stops the search instead of being skipped; `--no-synonyms` as the name; `help` names the path.

**Background**: after the query bean (claude-sessions-o0r9), `search` reads one query whose words have alternatives, parsed once in `parseSearchArgs`; the index narrows by the all-ASCII group with the fewest alternatives and otherwise scans, and the prefilters pass a text holding any alternative, so an expanded word needs no source or index change, though a non-ASCII synonym can push a search to a scan. `parseSearchArgs` today joins any unknown argument, `--` flags included, into the term, and only errors thrown while parsing arguments are printed and exit 1 [E2]. The cache file follows `XDG_CACHE_HOME` with a `~/.cache` fallback, as a constant computed at load [E1]; nothing reads a config directory [E3].

## The edit

### Commit 1: Read the synonym file

`readSynonyms(path)` returns the groups in the file, or none when it is absent, and throws the table's error, with its `Error: ` prefix, naming the file and line. A `SYNONYM_FILE` constant beside `SESSION_CACHE_FILE` in `src/shared/paths.ts` gives the path as the choices state it; nothing else reads the environment.

### Commit 2: Expand query words through the groups

`parseSearchArgs` gets a `--no-synonyms` branch before the fallback that joins words into the term, lists it in its usage string, and carries it in `SearchOpts`. Unless it is given, `parseSearchArgs` reads the file, so a malformed line is a parse error that prints and exits 1, and each positive word, alternative or quoted phrase of the query whose lowercase text equals a member of a group gets every member of that group as alternatives, then the spelling bean's variants of each. `help.ts` and the search usage in `claude-skill/SKILL.md` name the option and the path.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/domain src/shared src/cli` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) `readSynonyms` over a temp file with comments, blank lines and spaces around commas gives the groups; a missing file gives none; a one-term line throws the message with its line number.
- [ ] (commit 2) With the group `taint, dataflow, data flow`, a Claude fixture holding `dataflow` in one message and `Data Flow` in another is found by `search taint` through the index and through a scan; `search "taint analysis"` and `--no-synonyms` find neither.
- [ ] (commit 2) A word in two groups finds both groups' members; `a, b` with `b, c` leaves `a` not finding `c`; `-taint` excludes only `taint`; a malformed file makes `search taint` print the error and exit 1.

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

**E1.** `src/shared/paths.ts` builds the one cache file path, `SESSION_CACHE_FILE`, as a module-level constant from `XDG_CACHE_HOME` with a `~/.cache` fallback.

**E2.** `src/cli/args.ts` `parseSearchArgs` appends any argument it does not recognise to the term, including ones starting with `--`; `src/cli/main.ts` prints and exits 1 only for errors from argument parsing, and `runCli` rethrows command errors other than an ambiguous id.

### Lists

**E3.** No source file reads `XDG_CONFIG_HOME`: `rg -c 'XDG_CONFIG_HOME' src` → exit 1
