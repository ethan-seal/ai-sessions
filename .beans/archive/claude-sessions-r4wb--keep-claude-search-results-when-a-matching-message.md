---
# claude-sessions-r4wb
title: Keep Claude search results when a matching message has a tool result without content
status: completed
type: bug
priority: normal
created_at: 2026-11-22T16:40:09Z
updated_at: 2026-12-01T19:40:30Z
blocked_by:
    - claude-sessions-jkd0
---

## Review

**Symptom**: one session file whose matching message holds a tool result without content silently hides all Claude Code results from `search` and breaks its own `show`.

**Decision: Read a tool result without text content as having no text in search previews and transcripts.**
- search and `show` assume every tool result has output; Claude Code may write none
- that session shows in `search` and `show`
- nothing else changes

| Situation | What you'll see |
|---|---|
| A search hits a message holding a tool result without content | That session listed, previewed by the message's other text; other sessions as today |
| `show` of that session | Its transcript, the tool result empty |

**Breaks or can't be undone:** nothing.

**Not in this bean:** no local session file holds this shape; a null element in a tool result's array still throws.

**My choices, unconfirmed:** none.

**Background**: Claude search, `searchClaudeFile`, runs in three steps [E2]. A substring check on raw bytes first skips files, then lines, that cannot hold the term; it can pass on a JSON key, and passes everything when the term holds non-ASCII text or a character JSON escapes. Then the first parsed record whose fields hold the term wins: `matchRoleInRecord` reads a text block's text, a tool call's name and its input as JSON, and a tool result's string or sub-block texts, skipping a tool result without content [E1]. Once the text-only session summary builds, `extractSearchableText` makes the preview from every block of that record [E8], so a record matched by its text still reaches a content-less tool result beside it. Claude Code writes text beside a tool result in one record; parallel results get one record each [E6]. A refactor dropped the preview's array check, trusting an unchecked type [E7].

**Root cause**: `extractSearchableText` throws on missing `tool_result` content [E1]. It runs on a file's matching record after the text-only session summary builds [E2, E8]; the throw rejects the pipeline over all files, which search drops, reporting no results, exit 0 [E3, E9]. `show` finds the session, then `toolResultText` throws [E4, E8].

**Reproduction**:
1. `H=$(mktemp -d)`; in `$H/.claude/projects/-x/` write `s1.jsonl`: one `user` record (`type` and `message.role`), `sessionId` `s1`, a `timestamp`, content `[{"type":"text","text":"zebra"},{"type":"tool_result"}]`; and `s2.jsonl`: the same with `sessionId` `s2`, content `"zebra"`.
2. `HOME=$H bun src/index.ts search zebra` prints `No sessions found matching "zebra"`, exit 0 [E5].
3. `HOME=$H bun src/index.ts show s1` exits 1 with a `TypeError` on `content.map` [E5].
4. Without `s1.jsonl`, step 2 lists `s2`.

**Expected**: step 2 lists `s1` and `s2`; step 3 prints a transcript.

## The edit

### Commit 1: Read a Claude tool result's text through one helper

One reader of a tool result's texts, so matching, previews and transcripts agree on what a tool result says; no behaviour change.
- `toolResultTexts(content)` in `src/sources/claude/index.ts`: `[content]` for a string, each sub-block's `text` for an array.
- `extractSearchableText` pushes its non-empty texts, `matchRoleInRecord` matches when any non-empty text matches the term, and `toolResultText` joins them with `"\n"`.

### Commit 2: Treat a Claude tool result without text content as empty

- `ToolResultBlock.content` becomes optional, since records are cast unchecked [E7].
- `toolResultTexts` returns `[]` for content that is neither a string nor an array; no call site changes.
- Allow the shape in the generator's matching records (claude-sessions-jkd0).

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/claude` | exit 0 |

- [ ] (commit 2) search over the reproduction's two files lists `s1`, with preview `zebra`, and `s2`.
- [ ] (commit 2) the transcript of `s1` holds `zebra` and an empty tool result.

### Manual

- Run the reproduction; step 2 lists both sessions and step 3 prints the transcript.
- Negative: revert commit 2; the tests fail.

---

## Evidence

### Code

**E1.** `src/sources/claude/index.ts` `extractSearchableText` calls `block.content.map` for any `tool_result` whose content is not a string, while `matchRoleInRecord` checks `Array.isArray` first.

**E2.** In order:
1. `src/sources/claude/index.ts` `searchClaudeFile` skips files and lines failing `buildPrefilter`, parses the rest, and previews with `extractSearchableText` the first record `matchRoleInRecord` accepts;
2. `src/domain/search.ts` `buildPrefilter` passes every line when the term holds a character JSON escapes or non-ASCII text.

**E3.** Searching, in order:
1. `src/sources/claude/index.ts` `searchClaudeSessions` runs `searchClaudeFile` over every file in one `mapConcurrent` pipeline, with no catch per file;
2. `node_modules/functools/src/seq.ts` `mapConcurrent` yields `await` of each call, so one rejected call rejects `toArray`;
3. `src/services/search.ts` `searchSessions` collects sources with `Promise.allSettled` and keeps only fulfilled results.

**E4.** `src/sources/claude/index.ts` `toolResultText` calls `content.map` on non-string content; `loadClaudeTranscript` reaches it via `transcriptEntriesForRecord` for non-meta user or assistant records with a `timestamp`.

**E7.** History, `src/index.ts` then `src/sources/claude/index.ts`:
1. `c836e73` added `extractSearchableText` with `else if (Array.isArray(block.content))`;
2. `e43ee0e` made it `block.content.map(...)` and added `toolResultText` with `content.map`;
3. `ToolResultBlock.content` is typed `string | TextBlock[]`; `asClaudeRecord` is an unchecked `as JsonlRecord`.

**E8.** `src/sources/claude/index.ts` `parseClaudeRecords` summarises text blocks only (`cleanMessageContent`); `searchClaudeFile` previews only after `parseClaudeSession` succeeds; `src/commands/show.ts` `cmdShow` finds the session among summaries, then loads the transcript.

**E9.** `src/commands/search.ts` `cmdSearch` prints `No sessions found matching "…"` for an empty list and returns, so the command exits 0.

### Outside

**E5.** Reproduced on this machine with Bun 1.4.4, 2026-11-22: step 2 printed `No sessions found matching "zebra"`, exit 0; step 3 exited 1 with that `TypeError` from `toolResultText`; with `s1.jsonl` removed, `s2` was listed.

**E6.** Counted on this machine, 2026-11-22, over user records in `~/.claude/projects` holding a `tool_result`: 123,524 hold only that, 14 hold it plus a text block (10 fork boilerplate, 3 "Tool loaded.", 1 a typed answer), none hold two; those 14 all had content.
