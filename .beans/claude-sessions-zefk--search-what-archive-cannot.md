---
# claude-sessions-zefk
title: Search what archive cannot
status: draft
type: epic
priority: normal
created_at: 2026-12-01T21:28:49Z
updated_at: 2026-12-02T00:47:43Z
---

## Review

**Decision: search covers subagents, splits long sessions, ranks hits and links sessions to commits and files.**

- Recall and precision work: what is searched, how hits are matched, ranked and grouped
- An agent finds the session that did something even when the words differ, the work ran in a subagent, or the session spans weeks and projects
- Existing commands keep their names; new behaviour sits behind options unless a subtask says otherwise

**Breaks or can't be undone:** nothing.

**Not in this epic:** the long-session folder and date bug (its own bug bean); output size and context controls (context epic); indexing more sources (claude-sessions-rcbm).

**My choices, unconfirmed:** none at the epic level; each subtask lists its own.

## Subtasks, in order

| Bean | Blocked by | Workable now |
|---|---|---|
| claude-sessions-nbwl Search per-session file groups in searchFileTree | oi4q | no |
| claude-sessions-1rs3 Search Claude subagent transcripts and link hits to the session that launched them | nbwl | no |
| claude-sessions-3uqb Collapse resumed and forked sessions into one family in list and search | qgv7 | no |
| claude-sessions-62i8 Share the stamped-file refresh and the list row between stores | 6e2d | no |
| claude-sessions-7mg3 Match a search word's spelling variants: data flow, data-flow, dataflow | o0r9 | no |
| claude-sessions-9ccm Filter search by role | qgv7 | no |
| claude-sessions-lbln Group search hits per session and rank sessions by hits | ui54, 9ccm, qgv7, lzrl | no |
| claude-sessions-8370 Split long sessions into episodes and name each hit's | ui54, lbln | no |
| claude-sessions-adt5 Expand search words through a user-edited synonym file | 7mg3, o0r9 | no |
| claude-sessions-nmlj Link Claude sessions to the git commits they made | 1rs3, 6e2d, 62i8 | no |
| claude-sessions-l8mo Query the files that Claude sessions edited with files | nmlj, 62i8 | no |
| claude-sessions-o4ox Search omp subagent runs and link hits to the session that launched them | 1rs3, 3zbg, nbwl | no |
| claude-sessions-kuzt Record commits and edited files of omp and Codex sessions | nmlj, l8mo, o4ox, 62i8 | no |
| claude-sessions-w4hs Make search --help print usage instead of searching for it | none | yes |
| claude-sessions-ywtf Search spilled Claude tool outputs and link hits to the session | 1rs3 | no |
