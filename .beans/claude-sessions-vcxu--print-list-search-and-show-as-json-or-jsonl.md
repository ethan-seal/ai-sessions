---
# claude-sessions-vcxu
title: Print list, search and show as JSON or JSONL
status: draft
type: feature
priority: normal
created_at: 2026-12-01T21:35:10Z
updated_at: 2026-12-01T21:49:29Z
parent: claude-sessions-dmt8
blocked_by:
    - claude-sessions-qgv7
    - claude-sessions-lbln
    - claude-sessions-uegy
    - claude-sessions-6y69
---

## Review

**Decision: `list`, `search` and `show` take `--json` and `--jsonl` and print each session as a JSON object with its details, with ISO-8601 times, instead of the human text.**
- Machine-readable output for scripts and agents; every command uses the same field names for the same detail
- stdout holds only the data; notices such as `Indexing session history…` stay on stderr
- Without either flag every command prints what it prints today

| Situation | What you'll see |
|---|---|
| `list --json` or `search <query> --json` | One JSON array with one object per session, not grouped by project, in the order the text output prints them; `--jsonl` prints one session per line. No match prints `[]` (`--jsonl`: nothing), exit 0 |
| `show <id> --json` | One object: the session's details, with its messages in an `entries` list; `--jsonl` prints one message per line, without the session details. Never paged |
| `show <unknown id> --json` | `Session not found: <id>` on stderr, nothing on stdout, exit 1, as without the flag |
| `--json` with `--jsonl` | `Error: use only one of --json and --jsonl.`, exit 1 |

**Breaks or can't be undone:** nothing.

**Not in this bean:** the records and their fields (`Run list, search and show through library functions that return records`, the blocker); a record address on each hit and `--digest` (the context epic).

**My choices, unconfirmed:** `--json` prints compact JSON on one line, not indented, to cost an agent fewer tokens; `list --limit` caps each project's sessions as in the text output, before the sessions are flattened.

**Background**: written against the tree after the blocker, where each command gets records from the library and renders them. On a match each command prints through a `human.ts` renderer, and `show` sends its text through a pager; the no-match lines and `Session not found` are printed by the commands themselves [E1]. `--limit` is applied by `renderSessionGroups`, not by the command [E3]. The parsers know no JSON flag, and `search` would take `--json` as a term word [E4]. The Claude index prints its notice with `console.error` once more than 100 files need indexing [E2].

## The edit

### Commit 1: Print list and search as JSON

`outputFormatOf(args)` in `args.ts` reads `--json` or `--jsonl` and throws the error above, whose message starts with `Error: `, for both. `parseListArgs` and `parseSearchArgs` call it (and `search` stops reading the flag as a term word). `emitRecords(records, format)` writes a list to stdout as one array or one record per line. `cmdList` and `cmdSearch` print through it when the format is set, after every filter and, for `list`, after the per-project `--limit`; the no-match line is not printed. `help.ts`, `./README.md`, `claude-skill/SKILL.md` and the search usage error list the flags under `list` and `search` only.

### Commit 2: Print a session as JSON

`parseShowArgs` calls `outputFormatOf`; the `show` command and its call in `main.ts` carry the format to `cmdShow`, which with it prints the session with its entries, or the entries one per line, to stdout without the pager; `--short` has no effect then. The flags are added under `show` in `help.ts`, `./README.md`, `claude-skill/SKILL.md` and the show usage string.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/cli` | exit 0 |
| `bun run check` | exit 0 |

- [ ] (commit 1) over the seeded output test of the blocker: `list --json` and `search --json` parse as arrays whose records equal the library's, every time an ISO string or `null`; `--jsonl` lines parse to the same records; `search foo --json` searches for `foo`; `list --limit 1 --json` has one session per project; no match gives `[]` and nothing; both flags give the error.
- [ ] (commit 1) with an empty cache directory and more than 100 Claude session files, `Indexing session history…` is on stderr and stdout still parses.
- [ ] (commit 2) `show <id> --json` parses to the session with its entries and `--jsonl` to the entries; an unknown id exits 1 with stdout empty.
- [ ] (commit 2) without either flag the seeded text output tests pass unchanged.

### Manual

- `bun src/index.ts search functools --jsonl | head -3 | jq -r .id` prints three session ids; `bun src/index.ts show <id> --json | head -c 200` in a terminal does not open the pager.
- Negative: print the human `Found N sessions` line before the JSON locally; the parse test fails. Restore it.

## Do not

- Do not write anything but data to stdout under either flag: a script's `jq` stops at the first stray line.

---

## Evidence

### Code

**E1.** `src/commands/list.ts`, `src/commands/search.ts` and `src/commands/show.ts` print matches through `src/output/human.ts` renderers and `cmdShow` sends its output to `outputViaPager`; `No sessions found.`, `No sessions found matching "<term>"` and the `show` not-found message are printed by the commands.

**E2.** `message-index.ts` `refreshIndex` prints `Indexing session history…` with `console.error` when more than `NOTICE_THRESHOLD` (100) files are stale.

**E3.** `src/output/human.ts` `renderSessionGroups` cuts each group to `limit`; `cmdList` only passes the option on.

### Lists

**E4.** `src/cli/args.ts` has no mention of JSON: `grep -ci json src/cli/args.ts` → prints `0`
