---
# claude-sessions-ui54
title: Long sessions get their first folder and start date
status: draft
type: bug
priority: normal
created_at: 2026-12-01T21:34:58Z
updated_at: 2026-12-01T21:56:29Z
blocked_by:
    - claude-sessions-qgv7
---

## Review

**Symptom**: A Claude session that ran two weeks in three folders shows in search as `2026-11-01 12:07 … ~`, its first folder and start date. From `~/Programming/mechanic`, where it ran, `ai-sessions search wrap-open --cwd` finds nothing from it.

**Decision: Search shows each session's folders and date span and the matching message's time and folder; `--cwd` keeps a session that ever ran in the current folder.**

- One folder and one date stand for a session that moved and ran for days.
- A Claude session's folders are every folder it ran in or was moved to, in the order it reached them.
- omp, Codex and OpenCode sessions show their one folder.

| Situation | What you'll see |
|---|---|
| A session spans days and folders | `2026-11-01 12:07 → 2026-11-14 17:40  <id>  [claude] ~, ~/Programming/mechanic`; one day: its start only, as today |
| A matching message | `[assistant 2026-11-12 09:03 ~/Programming/mechanic] "…"`; the folder only for a multi-folder session |
| `--cwd` from any folder the session ran in | the session is listed |

**Breaks or can't be undone:** nothing; the first run parses every session file again.

**Not in this bean:** `list` and `list --cwd`, which stay on the first folder (not planned); a hit's time and folder in omp, Codex and OpenCode (not planned); episodes ("Split long sessions into episodes").

**My choices, unconfirmed:** a subfolder does not satisfy `--cwd`; a hit whose record has no `cwd` shows no folder.

**Root cause**:

1. `parseClaudeRecords` keeps the first user record's `cwd`; `relocatedCwd` is never read [E1][E8].
2. `cmdSearch --cwd` keeps a match only when that folder equals the current one [E2].
3. `renderSearchResults` prints it and `startedAt` [E3]; a hit has neither of its own [E4][E5].

**Reproduction**: generate a session in `/srv/a` on day 1 and `/srv/b` on day 9, a `relocated` record naming `/srv/c` between, a word planted in the `/srv/b` record. Discovery lists `/srv/a` only and the result carries `/srv/a` and day 1.

**Expected**: folders `/srv/a`, `/srv/c`, `/srv/b`; the result carries the planted record's time and `/srv/b`.

## The edit

### Commit 1: A session knows every folder it ran in, and `--cwd` uses them

The Claude summary gains `folders`: every record's `cwd`, and every `relocated` record's `relocatedCwd` (the record type is added to `JsonlRecord`), in order of first appearance, without duplicates or empty values; none gives `[projectDir]`, as for other sources. Stored raw and tildified when read, as `projectDir` is, so the cache holds nothing that depends on `HOME`. `cwd` and `projectDir` keep their values [E6]. The summary version is bumped [E7]. `search --cwd` keeps a match whose session lists the current folder, through one predicate beside `SessionSummary`; `list --cwd` is untouched.

The generator writes both roles' records with the `cwd` they ran in [E9], with timestamps rising in file order over days, writes `relocated` records, and its oracle computes `folders` from the records it wrote.

### Commit 2: A hit carries its message's time and folder; the line shows the span and folders

`SearchResult` gains the matched record's timestamp and `cwd`, empty when the record or source gives none, as `startedAt` is for a session without timestamps. Claude's result builder reads both from the hit record [E5]. `renderSearchResults` prints the table's lines, each time through `formatDate`; the span shows when end and start fall on different local days, never when the end is empty.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/claude src/domain src/output` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) The Reproduction's file: `folders` is `/srv/a`, `/srv/c`, `/srv/b`, `projectDir` is still `/srv/a`, and the `--cwd` predicate keeps it for each folder and drops it for `/srv/b/sub` and `/srv`.
- [ ] (commit 1) Discovery equals the generated history after every step, `folders` included (a session with no `cwd` lists its `projectDir`), for every seed (`SEED=<n>` replays one).
- [ ] (commit 1) The cached row holds `folders` as written, not tildified: the same row read under another `HOME` lists them tildified there.
- [ ] (commit 2) Over every seed, a planted word's search result carries the time and `cwd` of its record, empty when it has none.
- [ ] (commit 2) `renderSearchResults` prints the table's rows exactly: a three-folder two-week result, a one-folder multi-day result, a one-day result.

### Manual

- [ ] (commit 2) From `~/Programming/mechanic`, `bun src/index.ts search wrap-open --cwd` lists session `f2634a97-a55d-48d9-9194-751f3a667085` with its span and three folders. It needs the real file.
- [ ] (commit 1) Negative: make the predicate compare `projectDir` again; the first predicate check fails. Restore it.

## Other steps

- [ ] (commit 1) The option lists in the repo's README and in `claude-skill/SKILL.md` say `--cwd` matches a session that ran in the folder at any point.

## Do not

- Do not read folders from the file's directory name: it decodes through the filesystem and `HOME`.

---

## Evidence

### Code

**E1.** `src/sources/claude/index.ts` `parseClaudeRecords` sets `cwd` from the first user record that has one and `startedAt` and `lastActiveAt` from the smallest and largest timestamp; it reads no other record's `cwd`.

**E2.** `src/commands/search.ts` `cmdSearch` keeps a match when its session's `projectDir` equals `tildify(process.cwd())`.

**E3.** `src/output/human.ts` `renderSearchResults` prints `result.session.startedAt` and `result.session.projectDir` for each result.

**E4.** `src/domain/search.ts` `SearchResult` has `session`, `matchRole`, `preview` and `matchedText`.

**E5.** `src/sources/claude/index.ts` `searchResult` builds its result from the session summary and the hit's role and the hit record's text, and nothing else of the record.

**E6.** `src/sources/claude/index.ts` `getClaudeResumeTarget` runs `claude --resume` in `session.cwd`; `src/services/grouping.ts` `groupByProject` groups by `projectDir`.

**E7.** `src/sources/claude/index.ts` has `const SUMMARY_VERSION = 1`; a stored row of another version is parsed again.

### Lists

**E8.** No file under `src` mentions `relocated`: `grep -rq relocated src` → exit 1, after exit 0

### Outside

**E9.** Claude Code writes `cwd` on every user and assistant record, and `relocatedCwd` with no timestamp on `relocated` records. Checked 2026-12-01 in `~/.claude/projects/-home-ethans-Programming-server-nix-anthropic-feeds/f2634a97-a55d-48d9-9194-751f3a667085.jsonl`: all 660 user and 1200 assistant records carry `cwd`; 288 `relocated` records name `/home/ethans/Programming/server_nix/anthropic-feeds`.
