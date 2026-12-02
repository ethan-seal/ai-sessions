---
# claude-sessions-7mg3
title: 'Match a search word''s spelling variants: data flow, data-flow, dataflow'
status: draft
type: feature
created_at: 2026-12-01T21:37:35Z
updated_at: 2026-12-01T21:37:35Z
parent: claude-sessions-zefk
blocked_by:
    - claude-sessions-o0r9
---

## Review

**Decision: a search word written with a separator also matches its other spellings: `data-flow` finds `data flow`, `data_flow` and `dataflow`.**
- Spelling-variant matching for every source; case is already ignored, so `dataFlow` is found too.
- The preview shows the spelling that matched.
- `--exact` turns it off; nothing else about matching changes.

| Situation | What you'll see |
|---|---|
| `search data-flow`, `search '"data flow"'` | Sessions with a message holding `data flow`, `data-flow`, `data_flow` or `dataflow` |
| `search 'data-flow\b'` | The same four spellings; a `\b` end still anchors every spelling |
| `search dataflow`, or `search data flow` (two words) | As with the query syntax alone: a word with no separator has no spelling variants |
| `search data-flow --exact` | Only the text `data-flow` |

**Breaks or can't be undone:** nothing stored; searches for words with a separator return more sessions.

**Not in this bean:** matching `dataflow` to `data flow` (claude-sessions-adt5); AND, phrase, OR and exclusion syntax (claude-sessions-o0r9, the blocker); embeddings, which are not planned.

**My choices, unconfirmed:** the separators are space, `-` and `_`; a word's spelling variants are the word itself and its uniform spellings (every separator replaced by the same one, or removed); `--exact` as the name; on by default.

**Terms:**
- Spelling variants: the word itself plus its uniform spellings, the strings it is searched as. Code: `spellingVariants`.

**Background**: `search` reads its term as one case-insensitive substring with optional `\b` at either end [E1]; OpenCode instead narrows with an SQL `LIKE`, where `_` is a wildcard. The query bean (the blocker) parses the query once, gives each source, prefilter and the index a query of word groups whose words have alternatives, and has every source, OpenCode included, check each candidate with `matchesQuery`. Spelling variants are alternatives, so no source or index changes. A bare space splits words in that syntax, so only a quoted phrase or a joined word carries a space or other separator.

## The edit

### Commit 1: Add spelling variants to each word

`spellingVariants(word)` returns the word and, when it holds a space, `-` or `_`, its uniform spellings. The query parser gives each word, and each quoted phrase, its spelling variants as alternatives, keeping the word's `\b` ends on each. A spelling variant is never expanded again.

### Commit 2: Add `--exact`

`parseSearchArgs` reads `--exact` and parses the query without spelling variants; nothing else parses it. `help.ts` and the search usage in `claude-skill/SKILL.md` list it.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/domain src/cli` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) `spellingVariants("data flow")` gives the four spellings; `"dataflow"` and `"a"` give themselves; `"a-b_c d"` gives itself and its four uniform spellings.
- [ ] (commit 1) Over one Claude fixture with `data flow`, `Data-Flow`, `data_flow` and `dataflow` in four messages and `data and flow` in a fifth, `search data-flow` and `search '"data flow"'` find the four and not the fifth, through the index and through a scan; `'"data flow"\b'` does not match `data flowers`.
- [ ] (commit 2) `--exact` parses; `search data-flow --exact` finds only `data-flow`, and its preview shows `data-flow`.

### Manual

- `bun src/index.ts search data-flow` on real history lists sessions that `--exact` does not, each preview showing the spelling that matched.
- Negative: return only the word from `spellingVariants`; the first test fails. Restore it.

### Code review

- No source, prefilter or index file mentions spelling variants.

## Do not

- Do not widen a spelling variant beyond the three separators; a looser rule matches `data` and `flow` in unrelated text.

---
## Evidence

### Code

**E1.** `src/domain/search.ts` `parseTerm` reads the whole term as one string with optional `\b` at either end, and `findTermIndex` finds its lowercase form as a substring.
