---
# claude-sessions-3zbg
title: Search omp sessions through a trigram index in the cache
status: completed
type: task
priority: normal
created_at: 2026-12-01T20:48:26Z
updated_at: 2026-12-02T22:37:18Z
parent: claude-sessions-rcbm
blocked_by:
    - claude-sessions-f7tz
    - claude-sessions-oi4q
    - claude-sessions-n6z6
---

## Review

**Decision: Store the text of every omp message in omp's cache file, so `search` looks messages up there instead of reading every omp session file.**
- Works the way Claude Code search already does: `search` first finds, in the cache file, the messages that could contain the term, then checks only those, so results do not change
- Tool-call arguments are searched as compact JSON (`"path":"a"`), as for Claude Code sessions, instead of the indented text `show` prints
- The omp part of `search` takes about 1.0 s today [E5]; from the second search on it takes a third of that or less

| Situation | What you'll see |
|---|---|
| First `search` after upgrading, or after deleting the cache directory | `Indexing session history…` on stderr, then the usual results |
| Later searches, including over sessions added or grown since | The same results, at least three times faster |
| A term with non-ASCII letters or a NUL, or an unusable cache file | The same results at today's speed, no error |
| A term that spans the spacing of a tool call's arguments (`"path": "a"`) | Not found; written compactly (`"path":"a"`) it is, and the preview shows the compact text |

**Breaks or can't be undone:** the last row changes which tool-call terms match. The cache file grows by about the size of the omp message text; deleting it is safe.

**Not in this bean:** the session list cache (claude-sessions-f7tz, the blocker); Codex (claude-sessions-50oq); OpenCode (claude-sessions-mnf1).

**My choices, unconfirmed:** compact tool-call arguments, so a line's raw text holds the searched string and the per-line prefilter stays sound (an indented string is not in the raw line); the indexing message also shows when the files to index total more than 100 MB, since omp has 96 files holding 972 MB and a count of 100 never fires [E5], while for Claude it still shows past 100 files; "at least three times faster" as the bar.

**Background**: omp `search` skips a file when a latin1 prefilter rejects its bytes, parses every record of the rest, and takes the first entry of `ompEntries` that `matchesTerm` accepts [E3], with the role `searchRole` gives it [E1]. `ompEntries` shows a tool call's arguments indented, so their text is not in the raw line [E2]. The message index (claude-sessions-6e2d) stores per line a byte offset and a text from a function the source gives; `searchFileTree` (claude-sessions-oi4q) answers each file from its candidate lines or scans it; the summary store of claude-sessions-f7tz gives a hit's session, and a file whose summary is `no-session` or `unreadable` gives no result, as today.

## The edit

### Commit 1: Search omp tool calls by their compact arguments

`ompSearchedStrings(record)` gives each string search tests with its role: the texts and roles `ompEntries` gives, except a tool call's arguments, which are `JSON.stringify(arguments)` when present and no string when absent. `show` is untouched. Search uses it in place of `ompEntries`.

### Commit 2: Search omp files through the shared file search

`firstOmpHit(lines, term, mayMatch)` is the pick: the prefilter on a line, parse, the first string of `ompSearchedStrings` that matches. `ompSearchResult(path, hit)` builds the result from the summary store and the hit's preview. `search` calls `searchFileTree` with no index. Results equal commit 1's.

### Commit 3: Answer omp search from an index

An index in `sourceCacheFile("omp")` whose text for a line is the strings of `ompSearchedStrings` joined by `\n`, none when the line has none, with its own version constant. `search` passes it to `searchFileTree`. The indexing notice shows when more than 100 files, or files totalling more than 100 MB, need indexing. README's "Search Implementation" and configuration paragraphs say omp is indexed.

## Why it holds

**Property:** for a term of ASCII characters, each omp file's hit, role and preview through the index equal those of a scan of that file.

1. **Same text**: a line's indexed text and the pick's tested strings both come from `ompSearchedStrings`, so every line the pick could choose is a candidate; the index stores NUL as U+FFFD and `LIKE` folds ASCII case.
2. **Same pick**: candidate lines go through `firstOmpHit` in file order, as the scan's lines do. The per-line prefilter is sound because each searched string appears verbatim in its raw line, or the term is one the prefilter always passes [E4].
3. **Checked stamp**: a file is answered from rows only when their version is current and their size and mtime equal a stat taken after the lines were read; anything else is scanned.

**Not covered:** the gaps the header of `message-index.ts` (in `src/shared/cache/` once claude-sessions-6e2d lands) lists (Kelvin sign, byte-order mark inside a file, a change keeping size and mtime); a byte-order mark at a file's start.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/omp src/shared` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) a tool call is found by its compact arguments and not by their indentation; every other omp search test passes unchanged.
- [ ] (commit 2) omp's generated search tests pass unchanged.
- [ ] (commit 3) index equals scan after every step of claude-sessions-255e's generated histories, over terms taken from planted text in mixed case, with `\b`, `%`, `_`, quotes, backslashes, NUL and absent terms: same results, same order. `SEED=<n>` replays one.
- [ ] (commit 3) a file appended or rewritten after the refresh, and rows of another version, give the scan's result; a non-ASCII term gives the scan's results.
- [ ] (commit 3) the indexed text of a fixture holding every record kind is pinned; a change to `ompSearchedStrings` fails it until the version is bumped.
- [ ] (commit 3) the notice prints for two 60 MB files and not for three small ones.

### Manual

- Baseline [E5]: after the change the second omp `search functools` is at least three times faster and finds the same 54 sessions. Note the first index's time and the cache file's growth in the commit message.
- Negative: drop the NUL replacement locally; the generated test fails. Restore it.

### Code review

- Each rule in Why it holds holds in the finished code.

## Other steps

- [ ] (commit 3) A comment by `ompSearchedStrings` says the index version is bumped when it changes, and that the strings must be those `firstOmpHit` tests.

---

## Evidence

### Code

**E1.** `src/sources/omp/index.ts` `search` for each file:
1. reads its bytes and skips it when the prefilter rejects them read as latin1;
2. parses every record;
3. takes the first entry of `ompEntries` that `matchesTerm` accepts, with `searchRole` as its role;
4. builds the summary from the same records, and gives no result when there is none.

**E2.** `src/sources/omp/index.ts` `ompEntries` reads only its record's fields, and gives a `toolCall`'s text as `JSON.stringify(block.arguments ?? {}, null, 2)`.

**E3.** `src/domain/search.ts` `findTermIndex` lowercases the haystack with `toLowerCase` and compares it to the term that `parseTerm` lowercased; `parseTerm` turns a leading and a trailing `\b` into two flags checked afterwards against ASCII `\w`.

**E4.** `src/domain/search.ts` `buildPrefilter` builds a case-insensitive regex without the `u` flag only for terms JSON writes as they are, else a filter that always passes.

### Outside

**E5.** Measured 2026-12-01 on this machine: omp `search functools` 1,090 and 1,032 ms, 54 hits; 96 omp session files holding 972 MB including nested subagent runs.
