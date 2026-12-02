---
# claude-sessions-o0r9
title: Search with AND words, quoted phrases, OR and exclusions
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:32:58Z
updated_at: 2026-12-02T00:26:54Z
parent: claude-sessions-dmt8
blocked_by:
    - claude-sessions-oi4q
    - claude-sessions-3zbg
    - claude-sessions-50oq
    - claude-sessions-9ccm
    - claude-sessions-qgv7
---

## Review

**Decision: a `search` query is words that must all appear, with `"quoted phrases"`, `a|b` alternatives and `-word` exclusions, tested against one message at a time.**
- The query syntax of web and code search, applied to every source; omp's archive takes several words the same way
- Each word keeps today's matching: case-insensitive substring, with `\b` at either end for a word boundary
- A session matches when one message, tool call or tool result satisfies the whole query, not when its messages together do

| Situation | What you'll see |
|---|---|
| `search dataflow taint`, `search '"data flow"'`, `search 'codemod\|gritql'` | Sessions with a message holding both words, the exact text `data flow`, or either word |
| `search dataflow -codeql` | Sessions with a message holding `dataflow` and none holding `codeql` |
| A query with no word left to find (`-a`, `""`), an unclosed quote (`"a`) or an empty alternative (`a\|`) | `Error: invalid search query "<query>": <no word that is not excluded, unclosed quote, or empty alternative>`, exit 1 |
| Any hit | The preview is centred on the first word of the query it holds, else it starts at the beginning of the message |

**Breaks or can't be undone:** `search import React` and `search "import React"` used to find the text `import React`; they now find messages holding both words, and `'"import React"'` finds the text. A word that held `|`, started with `-` or held `"` is now syntax; quote it. For OpenCode, a `\b` or exclusion now tests every matching part of a session, where it tested one arbitrary part. Nothing stored changes.

**Not in this bean:** several independent queries in one call (`Search several queries in one call and merge their hits by session`); a role filter and fuzzy matching (the Search-what-archive-cannot epic).

**My choices, unconfirmed:** the command's arguments are joined with spaces and parsed as one query; `|` joins alternatives without spaces around it, `"a b"|c` allowed; exclusions use a single `-`, and a quoted `"-a"` is the text `-a`.

**Background**: `search` joins its non-flag arguments with a space into one term [E1]. `parseTerm` reads it as one lowercase substring with optional `\b` at either end [E2]. Each source tests it against the strings it treats as one message, and OpenCode narrows with a `LIKE` that returns one arbitrary part per session [E2][E6]. Claude's index asks one `LIKE` over rows of such strings joined by `\n` [E4], and the prefilters reject a line or file that cannot hold the term [E5].

## The edit

### Commit 1: Search every source with a query of one word

`Query` is what a source tests a message against: positive word groups, each a list of alternatives, plus excluded words, each a `ParsedSearchTerm`. `parseQuery(text)` gives, for now, one group of one word; `matchesQuery(text, query)` tests it. `SessionSource.search`, every source's picks, `buildPrefilter`, `candidates` and the preview take a `Query` where they take a term, and call `matchesQuery`. `parseTerm`, `matchesTerm` and `findTermIndex` stay as the word-level primitives. The query is parsed once: `parseSearchArgs` returns it, and `cmdSearch` passes it to `searchSessions` and `renderSearchResults`, which no longer parse text. Tests switch from `parseTerm` to `parseQuery` at their call sites. Behaviour unchanged.

### Commit 2: Parse AND, phrase, OR and exclusion, and read them from the command line

`parseQuery` reads whitespace-separated words, `"…"` phrases, `|` alternatives and leading `-` exclusions, and throws `InvalidQueryError` with the reasons above. `matchesQuery` holds when every group has an alternative in the string and no excluded word is. Prefilters pass a text only when every group has an alternative they pass, an alternative JSON may escape passing always. The index reads, in one statement in the stamps' transaction, the rows holding any alternative of one all-ASCII group, the one with fewest alternatives, and never narrows by an exclusion; no such group means a scan. OpenCode's statement returns every part holding any alternative of one group, and the first that `matchesQuery` accepts is the hit. `parseSearchArgs` calls `parseQuery` and throws the table's error message, so `dispatch` prints it and exits 1. `snippetAround` centres on the first word of the query the text holds [E3].

### Commit 3: Document the syntax

`help.ts`, `./README.md` (examples, the copied help block, the search implementation paragraph) and `claude-skill/SKILL.md` show the syntax and the phrase quoting [E7].

## Why it holds

**Property:** for an ASCII query over records of the declared shapes, each file's hit, role and preview through the index equal those of a scan.

1. **Superset**: candidates and prefilter passes use positive words only; a string holding every group holds an alternative of each, so one group's alternatives find its row and line, in the raw text unless JSON escapes it.
2. **Same test**: every source tests each candidate string with `matchesQuery`, after any narrowing; OpenCode returns every candidate part, not one per session.
3. **One ordered read**: candidate offsets come from one statement in rowid order, with no repeats, in the transaction that reads the stamps; the header of `message-index.ts` (its rules 1-3) still holds.

**Not covered:** the gaps that header lists (Kelvin sign, a rewrite keeping size and mtime, records off the declared shapes), and text a source adds that is not in its raw line (Codex's tool-call prefixes), as today.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/domain src/cli src/sources` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) every existing search and index test passes with its call sites switched to `parseQuery`.
- [ ] (commit 2) a table of queries gives the groups and exclusions expected, and each invalid query throws its reason: `a b`, `"a b"`, `a|b`, `-a b`, `"-a"`, `\bfoo\b`, `-a`, `""`, `"a`, `a|`.
- [ ] (commit 2) `matchesQuery` equals an oracle over a word list, over generated queries and texts.
- [ ] (commit 2) index equals scan after every step of the generated Claude histories, over generated queries with words in mixed case, `\b`, `%`, `_`, quotes, and two alternatives hitting different lines. `SEED=<n>` replays one.
- [ ] (commit 2) omp and Codex find a message with both words and miss two words in different messages or an excluded word; OpenCode finds a session whose second part satisfies `dataflow -codeql` when its first holds `codeql`.
- [ ] (commit 2) `parseCliArgs(["search","a","-b","c|d"])` gives the query `a -b c|d`; an invalid query exits 1 with the message.

### Manual

- `bun src/index.ts search functools -pytest` finds a subset of the sessions `search functools` finds.
- Negative: let the index narrow by an excluded word locally; the generated test fails. Restore it.

## Other steps

- [ ] (commit 2) A comment by `buildPrefilter` and `candidates` says they must pass whatever `matchesQuery` accepts and that candidates come in file order.

## Do not

- Do not test the words of a query against different messages of a session: the index and the prefilters are supersets only for one string.
- Do not narrow candidates by an exclusion or by a word JSON may escape: hits vanish with no error.

---

## Evidence

### Code

**E1.** `src/cli/args.ts` `parseSearchArgs` collects every argument that is not a known flag and gives `termParts.join(" ")` as the term.

**E2.** `src/domain/search.ts` `parseTerm` strips a leading and trailing `\b` into flags and lowercases the rest; `findTermIndex` finds the first lowercase substring match that satisfies the flags against ASCII `\w`. Claude tests each text block, a tool call's name and arguments, and each tool result text as one string; Codex and omp build one string per record or block.

**E3.** `src/domain/search.ts` `snippetAround` centres the preview on `findTermIndex` of one term, and `src/output/human.ts` `renderSearchResults` parses the query again from its text for it.

**E4.** `message-index.ts` `MessageIndex.candidates` takes one term and reads the rows whose text `LIKE`-contains it; a row's text is a line's searched strings joined by `\n`.

**E5.** `src/domain/search.ts` `buildPrefilter` builds one case-insensitive regex from one term, and a filter that always passes for a term JSON may escape.

**E6.** `src/sources/opencode/index.ts` `searchOpencodeSessions` searches text parts with `LIKE` and `GROUP BY s.id`, so one arbitrary matching part reaches JavaScript per session, and calls `matchesTerm` only when the term has `\b`.

### Lists

**E7.** `./README.md` shows three quoted search examples: `rg -c '^ai-sessions search "' README.md` → prints `3`
