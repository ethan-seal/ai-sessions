---
# claude-sessions-50oq
title: Search Codex sessions through a trigram index in the cache
status: completed
type: task
priority: normal
created_at: 2026-12-01T20:48:26Z
updated_at: 2026-12-02T22:45:12Z
parent: claude-sessions-rcbm
blocked_by:
    - claude-sessions-hh26
    - claude-sessions-oi4q
    - claude-sessions-n6z6
---

## Review

**Decision: Store the text of every Codex message in Codex's cache file, so `search` looks messages up there instead of reading every rollout file.**
- Works the way Claude Code search already does: `search` first finds, in the cache file, the messages that could contain the term, then checks only those, so results do not change
- The Codex part of `search` takes about 0.14 s today with `~/.codex/state_5.sqlite` present [E5]; from the second search on it takes a third of that or less
- The cache file grows by about the size of the Codex message text; `list` is unaffected

| Situation | What you'll see |
|---|---|
| First `search` after upgrading, or after deleting the cache directory | The usual results, a few seconds slower; no indexing message, since 93 files holding 55 MB are too few to print one |
| Later searches, including over rollouts added or grown since | The same results, at least three times faster |
| A term with non-ASCII letters or a NUL, or an unusable cache file | The same results at today's speed, no error |

**Breaks or can't be undone:** nothing. The cache file grows; deleting it is safe.

**Not in this bean:** faster `list` without `~/.codex/state_5.sqlite` (claude-sessions-hh26, which must land first); OpenCode (claude-sessions-mnf1); how `list` reads the state database, unchanged.

**My choices, unconfirmed:** no indexing message for this many files; "at least three times faster" as the bar, measured with the database present.

**Background**: Codex `search` lists sessions, then for each rollout file skips it when a latin1 prefilter rejects its bytes, and otherwise takes the first record whose `codexSearchEntry` text `matchesTerm` accepts [E3], with that entry's role [E1]. A hit counts only when its session is in the listing (unarchived database threads, by `rollout_path`) or the file parses to one; results come in the order of the rollout walk, and the preview is the whole entry text on one line [E1]. `codexSearchEntry` reads one record only [E2], and makes up text the raw line does not hold: `[tool_call: <name>]`, `[tool_result]`, and decoded JSON escapes [E4]. The message index (claude-sessions-6e2d) stores per line a byte offset and a text from a function the source gives; `searchFileTree` (claude-sessions-oi4q) answers each file from its candidate lines or scans it.

## The edit

### Commit 1: Search Codex rollouts through the shared file search

`firstCodexHit(lines, term, mayMatch)` is today's pick: the prefilter on a line, parse, the first `codexSearchEntry` that matches [E1]. `codexSearchResult(path, hit)` builds the result from the listed session, or the store's when the listing lacks the file (claude-sessions-hh26), and the hit's preview. `search` calls `searchFileTree` with no index. Results are unchanged.

### Commit 2: Answer Codex search from an index

An index in `sourceCacheFile("codex")` whose text for a line is `codexSearchEntry(record).text`, none when the line has no entry, with its own version constant. `search` passes it to `searchFileTree`. README's "Search Implementation" and configuration paragraphs say Codex is indexed.

## Why it holds

**Property:** for a term of ASCII characters, each rollout's hit, role and preview through the index equal those of a scan of that file.

1. **Same text**: a line's indexed text and the pick's tested text both come from `codexSearchEntry`, so every line the pick could choose is a candidate; the index stores NUL as U+FFFD and `LIKE` folds ASCII case.
2. **Same pick**: candidate lines go through `firstCodexHit` in file order, as the scan's lines do. Its per-line prefilter drops a candidate whose text the raw line does not hold, such as `[tool_call: shell]`, exactly as the scan does [E4].
3. **Checked stamp**: a file is answered from rows only when their version is current and their size and mtime equal a stat taken after the lines were read; anything else is scanned.

**Not covered:** the gaps the header of `message-index.ts` (in `src/shared/cache/` once claude-sessions-6e2d lands) lists (Kelvin sign, byte-order mark inside a file, a change keeping size and mtime).

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/codex src/shared` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) Codex's generated discovery and search tests pass unchanged.
- [ ] (commit 2) index equals scan after every step of claude-sessions-dq9u's generated histories, over terms taken from planted text in mixed case, with `\b`, `%`, `_`, quotes, backslashes, NUL, absent terms, and the made-up text (`tool_call: shell`, `tool_result`): same results, same order. `SEED=<n>` replays one.
- [ ] (commit 2) a rollout appended or rewritten after the refresh, and rows of another version, give the scan's result; a non-ASCII term gives the scan's results.
- [ ] (commit 2) the indexed text of a fixture holding every record kind is pinned; a change to `codexSearchEntry`, `isMetaOrCommand` or `parseJsonLine` fails it until the version is bumped.

### Manual

- Baseline, measured 2026-12-01 [E5]: with the database present the second `search functools` is at least three times faster and finds the same 2 sessions.
- Negative: drop the NUL replacement locally; the generated test fails. Restore it.

### Code review

- Each rule in Why it holds holds in the finished code.

## Other steps

- [ ] (commit 2) A comment by the Codex index's text function says it must return `codexSearchEntry(record).text`, the text `firstCodexHit` tests, and that its version is bumped when `codexSearchEntry`, `isMetaOrCommand` or `parseJsonLine` change.

---

## Evidence

### Code

**E1.** `src/sources/codex/index.ts` `searchCodexSessions` and `findCodexMatch`, per rollout file in the walk order of `getCodexRolloutPaths`:
1. read its bytes and skip it when the prefilter rejects them read as latin1;
2. parse the lines the prefilter accepts;
3. take the first record whose `codexSearchEntry` is not null and whose text `matchesTerm` accepts, with that entry's role;
4. take the session from the listing, else from `parseCodexSession`, and drop the hit when there is none;
5. use `singleLine` of the entry text as the preview.

**E2.** `src/sources/codex/index.ts` `codexSearchEntry(record)` is `codexResponseItemEntry(record) || codexEventMessageEntry(record)` and reads only its record's fields.

**E3.** `src/domain/search.ts` `findTermIndex` lowercases the haystack with `toLowerCase` and compares it to the term that `parseTerm` lowercased; `parseTerm` turns a leading and a trailing `\b` into two flags checked afterwards against ASCII `\w`.

**E4.** `src/domain/search.ts` `buildPrefilter` builds a case-insensitive regex without the `u` flag only for terms JSON writes as they are, else a filter that always passes; `codexResponseItemEntry` builds `[tool_call: <name>]` and `[tool_result]` text that no raw line holds.

### Outside

**E5.** Measured 2026-12-01 on this machine: Codex `search functools` 149 and 126 ms with `~/.codex/state_5.sqlite`, 409 and 393 ms over a copy of `~/.codex/sessions` without it; 2 hits; 93 rollout files, 55 MB.
