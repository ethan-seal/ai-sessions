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

**Decision: a search word written with a separator also matches its other spellings: `data flow` finds `data-flow`, `data_flow` and `dataflow`.**
- Spelling-variant matching for every source; case is already ignored, so `dataFlow` is found too.
- The preview shows the spelling that matched.
- `--exact` turns it off; nothing else about matching changes.

| Situation | What you'll see |
|---|---|
| `search "data flow"` | Sessions with a message holding `data flow`, `data-flow`, `data_flow` or `dataflow` |
| `search 'data-flow\b'`, `search '"data flow"'` | The same four spellings; a `\b` end still anchors every spelling |
| `search dataflow` | As today: a word with no separator has no other spelling here |
| `search "data flow" --exact` | Only the text `data flow`, as today |

**Breaks or can't be undone:** nothing stored; searches for words with a separator return more sessions.

**Not in this bean:** matching `dataflow` to `data flow` (Expand search words through a synonym file); AND, phrase, OR and exclusion syntax (Search with AND words, quoted phrases, OR and exclusions, the blocker); embeddings, which are not planned.

**My choices, unconfirmed:** the separators are space, `-` and `_`, and a word's separators are all replaced by the same one, or by none (four spellings, however many separators); `--exact` as the name; on by default.

**Terms:**
- Spelling variants: the strings a word with separators is also searched as. Code: `spellingVariants`.

**Background**: `search` reads its term as one case-insensitive substring with optional `\b` at either end [E1]. The query bean (the blocker) gives each source, prefilter and the index a query of word groups whose words have alternatives; the index asks for rows holding any alternative and the prefilters pass a text holding one. Variants are alternatives, so no source or index changes.

## The edit

### Commit 1: Add spelling variants to each word

`spellingVariants(word)` returns the word and, when it holds a space, `-` or `_`, its other three spellings. The query parser gives each word, and each quoted phrase, those alternatives, keeping the word's `\b` ends on each. A word of the query is not expanded twice: a variant is never expanded again.

### Commit 2: Add `--exact`

`search` parses `--exact` and parses its words without variants. `help.ts` and the user docs list it.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/domain src/cli` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) `spellingVariants("data flow")` gives the four spellings; `"dataflow"` and `"a"` give themselves; `"a-b_c d"` gives its four uniform spellings.
- [ ] (commit 1) Over one Claude fixture with `data flow`, `Data-Flow`, `data_flow` and `dataflow` in four messages, `search "data flow"` finds all four through the index and through a scan; `\bdata flow\b` does not match `metadata flowers`.
- [ ] (commit 2) `--exact` parses and finds only the literal text.

### Manual

- `bun src/index.ts search "data flow"` on real history lists sessions that `--exact` does not, each preview showing a different spelling.
- Negative: return only the word from `spellingVariants`; the first test fails. Restore it.

### Code review

- No source, prefilter or index file mentions spelling variants.

## Do not

- Do not widen a variant beyond the three separators; a looser rule matches `data` and `flow` in unrelated text.

---
## Evidence

### Code

**E1.** `src/domain/search.ts` `parseTerm` reads the whole term as one string with optional `\b` at either end, and `findTermIndex` finds its lowercase form as a substring.
