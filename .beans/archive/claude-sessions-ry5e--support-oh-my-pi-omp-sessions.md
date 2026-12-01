---
# claude-sessions-ry5e
title: Support oh-my-pi (omp) sessions
status: completed
type: feature
priority: normal
created_at: 2026-11-22T22:49:02Z
updated_at: 2026-12-01T19:44:52Z
---

## Review

**Decision: `ai-sessions` lists, searches, shows and resumes oh-my-pi (`omp`) sessions alongside Claude, OpenCode and Codex.**
- omp sessions appear in the same lists and searches as Claude, OpenCode and Codex sessions
- `list` and `search` show omp sessions tagged `[omp]`; `show` prints their user, assistant and tool turns; `resume` reopens them with `omp`
- subagent sessions omp writes beside a session are not listed; Claude, OpenCode and Codex output is unchanged

| Situation | What you'll see |
|---|---|
| `ai-sessions list` with omp sessions on disk | each top-level omp session under its project, tagged `[omp]`, with omp's session title |
| `ai-sessions search <term>` matching an omp user, assistant or tool turn | the session listed with the matching line as preview |
| `ai-sessions show <omp-id>` | user and assistant text, tool calls and tool results; thinking, system reminders and extension messages hidden |
| `ai-sessions resume <omp-id>` | `omp --resume <session file>` started in the session's working directory |

**Breaks or can't be undone:** nothing.

**Not in this bean:** omp profiles (`OMP_PROFILE`, `--profile`) other than the default; reading omp's `history.db` or `transcripts.db` indexes (not planned); backup (no source has a backup step today).

**My choices, unconfirmed:**
- source name and tag `omp` / `[omp]`
- sessions read from `$PI_CODING_AGENT_DIR/sessions`, default `~/.omp/agent/sessions`
- subagent sessions are neither listed nor searched
- a branched session is shown in file order, every branch included
- a `!command` you ran in omp shows as a `bash` tool call and its output as the tool result
- resume passes the session file path rather than the id

**Background**: each source is a `SessionSource` exported from `src/sources/<name>/index.ts` and registered in `getSessionSources` [E2]; `SOURCES` names them [E4]. Existing sources read their paths from module constants [E2]; omp's takes its directory as an argument so tests can point it at a temporary folder. The omp layout and record shapes are in Outside [E5][E6].

## The edit

### Commit 1: Add oh-my-pi session source

An omp source for one sessions directory: `createOmpSource(sessionsDir)` returns the `SessionSource`; exported `ompSource` uses `$PI_CODING_AGENT_DIR/sessions`, default `~/.omp/agent/sessions` [E7]. Add `"omp"` to `SOURCES` [E4], register it last in `getSessionSources`, tag it `[omp]` in `sourceTag` [E1], list its directory in `src/cli/help.ts`.

- Discovery reads only `<sessionsDir>/<project>/*.jsonl` [E5].
- Summary: id, cwd, start from the `session` record; title from the leading `title` record; first `user` message; last record's timestamp [E5][E6]. Skip files lacking a `session` record or user message [E3].
- Entries: `user` and `assistant` text, `toolCall` blocks, `toolResult` messages, `bashExecution` as a `bash` call plus output [E6]. Never `thinking`, `developer`, `custom`, `custom_message`.
- Search prefilters raw bytes like `findCodexMatch` [E3].
- Resume: `omp --resume <backingRef>` in the session's cwd [E7].

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/omp` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) discovery over a temporary sessions directory holding one session file and one nested subagent file returns exactly the top-level session, with its title, cwd and first user message.
- [ ] (commit 1) the transcript of a fixture with every record kind holds user, assistant, tool call, tool result and `bash` entries, and no thinking, developer or custom text.
- [ ] (commit 1) search for a word only in a `developer` message returns nothing; a word in a tool result returns the session.

### Manual

- `bun src/index.ts list` shows this repo's omp sessions tagged `[omp]` with their titles; `show <id> --short` reads as the conversation; `resume <id>` opens it in omp. Needs your real omp history.
- Negative: drop the `[omp]` branch in `sourceTag`; omp sessions show as `[codex]`.

## Other steps

- [ ] (commit 1) README and `claude-skill/SKILL.md`, `claude-skill/README.md`: add omp wherever Codex is listed (sources, paths, resume command).

## Do not

- Recurse into session directories: every subagent run would appear as a session [E5].
- Read `HOME` or `PI_CODING_AGENT_DIR` inside `createOmpSource`: a test's directory would be ignored.

---

## Evidence

### Code

**E1.** `src/output/human.ts` `sourceTag` returns `[claude]` and `[opencode]` by name and `[codex]` for every other source.

**E2.** `src/sources/session-source.ts` `SessionSource` has `discoverSessions`, `search`, `loadTranscript` and `getResumeTarget`; `src/services/source-registry.ts` `getSessionSources` returns `claudeSource`, `opencodeSource` and `codexSource`, each exported from `src/sources/<name>/index.ts` as a `SessionSource` whose paths are module constants set when the module loads (`CLAUDE_DIR`, `OPENCODE_DB`, `CODEX_HOME`).

**E3.** `src/sources/codex/index.ts`:
1. `findCodexMatch` checks the whole file's bytes against the prefilter, then parses only lines that pass it;
2. when reading rollout files (the fallback when the SQLite index is empty, and search), `parseCodexSession` returns null without a session id or a first user message.

### Lists

**E4.** `src/domain/source.ts` `SOURCES` lists three sources.
```sh
rg -o '"(claude|opencode|codex)"' src/domain/source.ts
```
→ 3 lines

### Outside

**E5.** omp 19.1.0 writes each session to `~/.omp/agent/sessions/<cwd with / as ->/<timestamp>_<id>.jsonl`. Line 1 is a `title` record holding the current title, rewritten in place; line 2 is `{"type":"session","id","timestamp","cwd"}`. Subagent sessions sit in `<timestamp>_<id>/`, their `session` record carrying `parentSession`. Observed locally 2026-11-22: 22 top-level and 235 nested files.

**E6.** In the same files, records are `{"type":"message","timestamp","message":{"role",...}}`, roles `user`, `assistant`, `toolResult`, `developer` (system reminders) and `bashExecution` (`command`, `output`). Assistant content blocks are `text`, `thinking` and `toolCall` (`name`, `arguments`); `toolResult` has `toolName` and `text` blocks. Other record types include `custom`, `custom_message`, `model_change` and `title_change`. Observed locally 2026-11-22.

**E7.** `omp --help` (19.1.0, 2026-11-22): `-r, --resume=<value>` resumes "by ID prefix, path, or picker"; `PI_CODING_AGENT_DIR` is the session storage directory, default `~/.omp/agent`.
