# ai-sessions

A command-line tool for browsing, searching, and managing your [Claude Code](https://github.com/anthropics/claude-code), [OpenCode](https://github.com/opencode-ai/opencode), OpenAI Codex, and [oh-my-pi](https://github.com/can1357/oh-my-pi) session history.

## Features

- **Browse sessions** grouped by project directory
- **Full-text search** across all messages (user, assistant, and tool interactions)
- **View complete conversations** with formatted output and pager support
- **Resume sessions** directly from the CLI
- **Unified interface** for Claude Code, OpenCode, Codex, and oh-my-pi sessions
- **Claude Code skill** for searching sessions within Claude conversations

## Claude Code Skill

A Claude Code skill is included for searching sessions directly within Claude conversations.

### Quick Install

```bash
./claude-skill/install.sh
```

### Usage in Claude

Once installed, Claude will automatically search your session history when you ask:

```
"How did we implement authentication before?"
"What sessions did we have about Docker?"
"Find where we discussed database migrations"
```

Claude can search across all past sessions, show full conversations, and even resume previous work.

See [claude-skill/README.md](claude-skill/README.md) for complete skill documentation.

## Installation

### Using Nix Flakes

Add to your `flake.nix` inputs:

```nix
{
  inputs.ai-sessions.url = "github:yourusername/ai-sessions";  # Update with your repo
}
```

Then add to your system packages or home-manager configuration:

```nix
environment.systemPackages = [
  inputs.ai-sessions.packages.${system}.default
];
```

### Manual Installation with Bun

```bash
git clone <repository-url>
cd ai-sessions
bun install
bun link
```

Or run directly:

```bash
bun src/index.ts <command>
```

## Usage

### List Sessions

```bash
# List all sessions grouped by project
ai-sessions
ai-sessions list

# Filter sessions by project path
ai-sessions list dotfiles
```

Output example:
```
~/Programming/my-project (3 sessions, last active: 2024-01-15)
  2024-01-15 15:30  a1b2c3d4  [claude] "Add user authentication"
  2024-01-14 09:20  e5f6g7h8  [opencode] "Fix database migration"
  2024-01-13 14:45  i9j0k1l2  [codex] "Refactor API endpoints"
```

### Search Sessions

Full-text search across all message content, including:
- User messages
- Assistant responses
- Tool use parameters (file paths, commands, code)
- Tool results

```bash
ai-sessions search "authentication"
ai-sessions search "import React"
ai-sessions search "git commit"
```

Search results show:
- Session metadata (date, ID, project)
- Role where match was found (user/assistant/tool)
- Preview of matching text

### View Session Details

```bash
# Show full conversation with pager (less)
ai-sessions show a1b2c3d4

# Show truncated overview
ai-sessions show a1b2c3d4 --short
```

The viewer displays:
- Session metadata (ID, source, project, timestamps)
- Formatted conversation with message headers
- Tool use details with truncated parameters
- Automatic paging for long conversations

### Resume a Session

```bash
# Resume in original working directory
ai-sessions resume a1b2c3d4
```

Automatically detects whether to launch `claude --resume`, `opencode --session`, `codex resume`, or `omp --resume`.

## How It Works

### Data Sources

**Claude Code** stores sessions as JSONL (JSON Lines) files in `~/.claude/projects/`:
- Each project gets a directory named after its path
- Sessions are individual `.jsonl` files with timestamped records
- Records contain messages, metadata, and tool interactions

**OpenCode** uses a SQLite database at `~/.local/share/opencode/opencode.db`:
- Sessions table with metadata and titles
- Messages and parts tables for conversation content

**Codex** stores rollout transcripts in `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` and keeps a thread index at `~/.codex/state_5.sqlite`:
- The SQLite index is used for fast session listing when present
- Rollout JSONL files are used for full search and transcript display
- Internal metadata, developer/system instructions, and reasoning records are hidden from normal `show` output

**oh-my-pi (omp)** stores each session as `~/.omp/agent/sessions/<project>/<timestamp>_<id>.jsonl` (`$PI_CODING_AGENT_DIR` moves the `agent` directory):
- Only the top-level session files are listed; subagent runs in the nested `<timestamp>_<id>/` directories are not
- Thinking, system reminders and extension messages are hidden from `show` output
- Resume runs `omp --resume <session file>` in the session's directory

### Project Path Detection

For Claude sessions, the project directory is determined by:
1. The `cwd` field in session metadata (most reliable)
2. Parsing the project directory name (fallback)

The directory name parser handles:
- Leading dashes for root paths (`-home-user-project` → `/home/user/project`)
- Double dashes for dotfiles (`--config-nvim` → `/.config/nvim`)
- Multi-segment paths with filesystem validation

### Search Implementation

Search performs case-insensitive substring matching across:
- **Text blocks** in user and assistant messages
- **Tool use inputs** (JSON-stringified for deep search)
- **Tool results** (both string and structured content)

For OpenCode sessions, it uses SQL queries with the SQLite FTS (full-text search) pattern.

Claude Code sessions are searched through a trigram index kept in the cache file (`$XDG_CACHE_HOME/ai-sessions/sessions.sqlite`, or under `~/.cache`). The index holds the text of every user and assistant message, tool call and tool result, as an FTS5 table with `tokenize='trigram'` and `detail=none`. A search first asks the index which lines of which files could contain the term, then reads only those lines and checks them with the same matching as a full scan, so the results are the same. The first search after an upgrade, or after deleting the cache directory, prints `Indexing session history…` on stderr and takes from about 40 seconds to over a minute on a history of about 6,400 session files (59 and 72 s measured); later searches bring the index up to date for files that were added or grew (a file that only grew is read from its last indexed message on, not whole), then read only the candidate lines. On the same history, a later search of the Claude sessions took about 0.33 s for a rare term (`functools`, 40 sessions) and about 0.65 s for a term in almost every message (`e`, 5,038 sessions), against 1.6 s and 1.2–1.5 s for a full scan; a very common term is faster through the index but not instant. The index adds about 280 MB to the cache file; deleting the cache directory is always safe. A file whose index rows are not those of the file as it is now (it changed since they were written, or they were written by another version) is scanned instead, as is every file when the term has a non-ASCII character (`café`) or the cache file cannot be opened or written.

oh-my-pi sessions are searched through the same kind of index, kept in the omp cache file (`omp.sqlite` in the cache directory). It holds the text of every user and assistant message, tool call, tool result and bash command and output, and a search reads only the candidate lines it offers, so the results are the same as a full scan's. A tool call's arguments are searched as compact JSON (`"path":"a"`, as omp writes them), not as the indented text `show` prints, so a term must not spell out the indentation (`"path": "a"` is not found). The first search after an upgrade, or after deleting the cache directory, prints `Indexing session history…` on stderr when more than 100 files, or files totalling more than 100 MB, need indexing: on 21 project directories holding about 1.2 GB of omp sessions it took about 7 s and added about 73 MB to the cache file. A later search of the omp sessions for `functools` (70 sessions) took about 20 ms against about 850 ms for a full scan. A file whose rows are not those of the file as it is now, a term with a non-ASCII character, or a cache file that cannot be opened or written, is answered by a scan of the file, as for Claude Code. A file that has only grown is read from its last indexed message on, not whole.

Codex sessions are searched through the same kind of index, kept in the Codex cache file (`codex.sqlite` in the cache directory). It holds the text of every user and assistant message, tool call and tool result in the rollout files, and a search reads only the candidate lines it offers, so the results are the same as a full scan's. A tool call's text is `[tool_call: <name>]` and its arguments, and a tool result's is `[tool_result]` and its output, as `show` prints them; that wording is not in the rollout file, so a term spelling it (`tool_result`) finds a message only when the message's own text holds it, as before. Indexing prints `Indexing session history…` on stderr under the same rule as omp's (more than 100 files, or files totalling more than 100 MB), which 93 rollout files holding 55 MB stay below. On those files, the first search took about 1.1 s and added about 15 MB to the cache file; a later search of the Codex sessions for `functools` (2 sessions) took about 8 ms against about 140 ms for a full scan. A file whose rows are not those of the file as it is now, a term with a non-ASCII character, or a cache file that cannot be opened or written, is answered by a scan of the file. A file that has only grown is read from its last indexed message on, not whole.

## Command Reference

```
ai-sessions [command]

Searches and browses sessions from Claude Code, OpenCode, OpenAI Codex, and oh-my-pi.

Commands:
  (none)              List all sessions grouped by project
  list [filter]       List sessions, optionally filtered by project name
    --cwd               Only show sessions for the current directory
    --days <n>          Only show sessions active in the last n days
    --limit <n>         Max sessions to show per directory
  search <term>       Full-text search across all session messages
    --cwd               Only search sessions for the current directory
    --days <n>          Only search sessions active in the last n days
  show <session-id>   Show full conversation for a session
    --short             Truncated overview (200 chars per message)
  resume <session-id> Resume a session in its original directory

Sources:
  Claude Code:  ~/.claude/projects/  (JSONL files)
  OpenCode:     ~/.local/share/opencode/opencode.db  (SQLite)
  Codex:        ~/.codex/sessions/ and ~/.codex/state_5.sqlite
  oh-my-pi:     ~/.omp/agent/sessions/  (JSONL files)
```

## Configuration

The tool uses these default paths:
- **Claude projects**: `~/.claude/projects/`
- **OpenCode database**: `~/.local/share/opencode/opencode.db`
- **Codex home**: `$CODEX_HOME` or `~/.codex/`
- **omp sessions**: `$PI_CODING_AGENT_DIR/sessions` or `~/.omp/agent/sessions/`
- **Session caches**: one SQLite file per source in `$XDG_CACHE_HOME/ai-sessions/` (`~/.cache/ai-sessions/` by default): `sessions.sqlite` for Claude Code, `<source>.sqlite` for any other source that keeps a cache (`omp.sqlite` for omp, `codex.sqlite` for Codex). The Claude Code, omp and Codex caches save what `list` shows for each session file so unchanged files are not read again; Codex's is used when `list` reads rollout files, that is, when its database is missing, unreadable or lists no unarchived threads, and by `search` for a rollout with a match that the database does not list. The Claude Code, omp and Codex caches also hold the trigram index that `search` reads (see Search Implementation); the omp and Codex ones add about the size of their message text to their files. Deleting the `ai-sessions` cache directory is safe; the next run rebuilds it, as slowly as a first run.
  Runs may share a cache file: two at once, or one while another program has it locked, print the usual results, and a run that cannot write to the cache for 5 seconds goes on without it. A cache file that is damaged or not a database is deleted and rebuilt, and that run prints the usual results too.
- **Tool databases that cannot be read**: Codex's and OpenCode's databases are opened read-only and waited for up to 1 second. If Codex's is locked, damaged or unreadable, its sessions come from its rollout files, as when the database is missing. If OpenCode's is, its sessions are left out of the output, the exit status stays 0 and stderr says `OpenCode database could not be read (<SQLite's message>); its sessions are left out.`
- **Pager**: `$PAGER` environment variable (defaults to `less -R`)

## Requirements

- [Bun](https://bun.sh/) runtime
- Optional: `claude`, `opencode`, `codex`, or `omp` CLI for resume functionality

## Development

On NixOS or with Nix installed, enter the development shell for Bun and Biome:

```bash
nix develop
```

Common commands:

```bash
# Run directly
bun src/index.ts list

# Type check, lint, and test
bun run check

# Format and lint
bun run format

# Build distribution
bun run build
```

## License

MIT

## Related Projects

- [Claude Code](https://github.com/anthropics/claude-code) - Official Anthropic CLI
- [OpenCode](https://github.com/opencode-ai/opencode) - Open source AI coding assistant
