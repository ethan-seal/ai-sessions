---
# claude-sessions-8370
title: Split long sessions into episodes and name each hit's
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:36:40Z
updated_at: 2026-12-01T21:48:45Z
parent: claude-sessions-zefk
blocked_by:
    - claude-sessions-ui54
    - claude-sessions-lbln
---

## Review

**Decision: A session is split into episodes at folder changes and gaps of 3 hours; each search hit names its episode.**

- Long sessions mix weeks of unrelated work; the episode says which stretch matched.
- The hit line adds `episode 4 of 14, 2026-11-09 14:02 → 18:30, ~/Programming/mechanic`.
- Claude sessions only; a session of one episode shows nothing. `show` and `list` are unchanged.

| Situation | What you'll see |
|---|---|
| A hit in the fourth of 14 episodes | `[assistant 2026-11-12 09:03] episode 4 of 14, 2026-11-12 08:50 → 11:10, ~/Programming/mechanic` on the hit line |
| A hit in a one-episode session, or on a message with no timestamp | no episode shown |
| Messages alternating with 288 `relocated` records that keep naming one folder | no extra episodes: a `relocated` record is not a boundary [E3] |

**Breaks or can't be undone:** nothing; the first run parses every session file again.

**Not in this bean:** the hit's own time and folder, and the span (claude-sessions-ui54); hit counts and the session line (claude-sessions-lbln); episodes in `show` or `list` (not planned); omp, Codex and OpenCode sessions have one episode.

**My choices, unconfirmed:** the 3-hour threshold; a `relocated` record starts no episode, because in the example session its 288 records keep naming one folder while the messages move on [E3]; a hit without a timestamp names no episode; an episode's folder is its first message's `cwd`.

**Background**: A summary holds one start and end time per session and no breakdown [E1]. A `relocated` record has no timestamp and no message [E3]. claude-sessions-ui54 gives each hit its time and folder, and claude-sessions-lbln gives a result its best hit.

## The edit

### Commit 1: A summary holds its session's episodes

A session summary gains `episodes`: each has first and last message time and a folder. Records that carry a timestamp, sorted by it as `startedAt` is, are walked in order; an episode ends before a record whose `cwd` differs from the last non-empty `cwd` seen, or that is at least 3 hours after the previous record. Records without a `cwd` keep the folder in effect, and `relocated` records are not walked. The summary version is bumped. The generator writes sessions with these breaks, and its oracle computes the episodes from the records it wrote.

### Commit 2: A hit names its episode

A search result gains its best hit's episode [E2]: the last episode starting at or before the hit's time, none when the hit has no time. The hit line prints it per the table; its span is built from `formatDate`'s date and time parts, shared through one small helper.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/sources/claude src/output` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) A fixed file in the example's shape: messages in `/srv/a`, then 288 `relocated` records naming `/srv/a` interleaved with messages in `/srv/b`: two episodes, split where the messages change folder, however many `relocated` records follow.
- [ ] (commit 1) Gaps of 2 h 59 min and 3 h between messages: the first is no boundary, the second is.
- [ ] (commit 1) Discovery equals the generated history after every step, `episodes` included, over every seed (`SEED=<n>` replays one).
- [ ] (commit 2) Over every seed, a planted word's search result names the episode of the record it was planted in; a record without a time names none.
- [ ] (commit 2) `renderSearchResults` prints the table's rows exactly.

### Manual

- [ ] (commit 2) `bun src/index.ts search wrap-open` lists `f2634a97-a55d-48d9-9194-751f3a667085` with a hit line naming an episode in `~/Programming/mechanic`. It needs the real file.
- [ ] (commit 1) Negative: count every `relocated` record as a boundary; the first check fails. Restore it.

## Other steps

- [ ] (commit 2) The search section of the repo's README and `claude-skill/SKILL.md` describe episodes.

---

## Evidence

### Code

**E1.** `src/sources/claude/index.ts` `parseClaudeRecords` gives `startedAt` and `lastActiveAt` from the sorted timestamps and no division of the session into parts.

**E2.** `src/sources/claude/index.ts` `searchResult` builds a result from the session summary and the hit record, and `matchedText` is its preview.

### Outside

**E3.** A `relocated` record has no timestamp or message and names `relocatedCwd`. Checked 2026-12-01 in `~/.claude/projects/-home-ethans-Programming-server-nix-anthropic-feeds/f2634a97-a55d-48d9-9194-751f3a667085.jsonl`: all 288 name `/home/ethans/Programming/server_nix/anthropic-feeds`, and keep appearing while messages run in `/home/ethans/Programming/mechanic`; its user and assistant records change folder 8 times and pause 3 hours or more 12 times.
