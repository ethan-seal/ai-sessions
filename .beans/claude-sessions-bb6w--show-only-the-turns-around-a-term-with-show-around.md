---
# claude-sessions-bb6w
title: Show only the turns around a term with show --around
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:33:50Z
updated_at: 2026-12-01T21:56:29Z
parent: claude-sessions-nrli
blocked_by:
    - claude-sessions-uegy
    - claude-sessions-qgv7
---

## Review

**Decision: `show <id> --around <term> -C <turns>` prints only the turns that contain the term, plus that many turns on each side.**

- Shows just the part of the session around each hit, so an agent that found a hit reads the discussion near it, not the whole session.
- Matching is `search`'s substring rule, applied to the messages `show` prints: your prompts, replies, tool calls and their output. A term that `search` finds only in text `show` does not print (a Claude tool name, a slash-command wrapper) gives no match here.
- Works for sessions from Claude, OpenCode, Codex and omp.

| Situation | What you'll see |
|---|---|
| `show <id> --around deploy -C 2` | The session header, then each matching turn with 2 turns either side, in order. Windows that touch or overlap merge; a gap prints `[... 4 turns omitted; --records 4182913-4290011]`. |
| `-C` omitted | As `-C 1`. |
| No entry matches | `No turns of <id> match "deploy"`, exit 1. |
| `-C` without `--around`, `--around` with `--records`, or `-C` not a non-negative integer | `Error: -C needs --around.`, `Error: --around and --records cannot be combined.` or `Error: -C must be a non-negative integer.`, exit 1. |

**Breaks or can't be undone:** nothing.

**Not in this bean:** query syntax beyond one substring (the parity query-syntax bean; it changes the matcher this calls); addresses (Address each transcript record and show a slice of one with `--records`); digest.

**My choices, unconfirmed:** default `-C 1`; the turn as the unit; a gap line naming the omitted records; exit 1 on no match.

**Terms:** a turn: a user entry and the entries after it up to the next user entry; entries before the first user entry form a turn of their own. A Claude prompt with several text blocks gives one user entry per block, so counts of turns follow entries, not prompts.

**Background**: `show` takes one session id and `--short`, and prints every entry [E1]. `matchesTerm`, built on a `parseTerm` term, is what `search` applies to text in two sources; the other two match differently [E2]. `parseShowArgs` takes the first argument without `--` as the session id, so an option or its value would be read as the id [E3]. The gap line's addresses come from the previous bean's `record`.

## The edit

### Commit 1: Two behaviour-preserving extractions

`parsePositiveInt` becomes `parseIntAtLeast(value, flag, min)`: with min 1 it gives `Error: <flag> must be a positive integer.` as today, with min 0 `Error: <flag> must be a non-negative integer.`; `--days` and `--limit` use min 1. In `human.ts` the session header moves into an exported `renderSessionHeader` and `renderTranscriptEntries` is exported; `renderTranscript` calls both and prints the same bytes.

### Commit 2: Pick the turns around matches

An exported `transcriptTurns(entries)` splits `TranscriptEntry[]` into turns (the digest bean, claude-sessions-kmjd, reuses it). A pure function over the entries calls it, finds turns with an entry whose `text` `matchesTerm`, widens each by `-C` turns, merges overlapping windows, and returns the kept runs with, for each gap, the number of turns and the address range (the `record` of the previous bean) omitted. Nothing calls it yet.

### Commit 3: `show --around` and `-C`

`parseShowArgs` reads `--around <term>` and `-C <n>` (single dash, min 0) as options with values, so neither is taken for the session id; it raises the table's errors, each with the `Error: ` prefix. `show` prints the session header, then the kept runs through the exported entry renderer (full and `--short`) with the gap lines between them. `help.ts` and the usage string document both.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/domain src/cli src/output` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) Unchanged: the existing tests pass; `--days 0` and `--limit 0` give the same error; `renderTranscript` output is byte-identical on a fixed transcript.
- [ ] (commit 2) Over a generated list of turns with random match positions and `-C`: the kept turns equal an oracle that marks each turn within `-C` of a match; omitted counts plus kept turns equal the total; seed variable replays.
- [ ] (commit 2) Entries before the first user entry form their own turn; a term in a tool result keeps its turn.
- [ ] (commit 3) `args.test.ts`: `show --around deploy -C 2 abc` and `show abc --around deploy` both resolve session `abc`; each error row is raised, `-C 0` is accepted.
- [ ] (commit 3) Rendering a fixed transcript prints the gap line with the addresses of the first and last omitted records.

### Manual

- `show <real id> --around <term> -C 1` on a Claude session and on a Codex or omp one: the output is a fraction of `show <id>`.
- Negative: make the window one turn too narrow locally; the oracle test fails. Restore it.

## Do not

- Do not match with a second matcher: use `parseTerm` and `matchesTerm`, so a term finds the same text here as in `search`.

---

## Evidence

### Code

**E1.** `src/commands/show.ts` `cmdShow` takes a session id and `short`, loads the transcript and prints it through `renderTranscript`, which writes the session header inline and keeps `renderTranscriptEntries` private; the entry renderer skips entries whose trimmed text is empty.

**E2.** `src/domain/search.ts` `matchesTerm` applies `findTermIndex` (case-insensitive substring, optional word ends) to a string, and `parseTerm` builds the term it takes; `search` applies it to entry text in the Codex and omp sources. Claude search matches raw record strings (tool names, compact input JSON, command-wrapper text) and OpenCode matches text parts only, so a term `search` finds may match no entry text.

### Lists

**E3.** `src/cli/args.ts` finds the session id by its lack of a `--` prefix and takes `--short` by `includes`; two lines test that prefix today.
```sh
grep -c 'startsWith("--")' src/cli/args.ts
```
→ prints `2`
