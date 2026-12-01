---
# claude-sessions-j6a0
title: Use ai-sessions from omp's eval kernel like archive
status: draft
type: epic
priority: normal
created_at: 2026-12-01T21:28:49Z
updated_at: 2026-12-01T21:49:29Z
---

## Review

**Decision: ai-sessions exports a record-returning library, and an omp eval startup script exposes it as a `sessions` global.**

- A library API behind the CLI, plus an omp integration through `eval.startupScripts` with no change to omp
- In an omp JavaScript eval cell, `await sessions.search("dataflow", { project: "*" })` prints a listing and returns plain records, following `archive`'s conventions
- The CLI keeps its commands and output; it becomes one caller of the library

**Breaks or can't be undone:** nothing.

**Not in this epic:** Python eval cells (startup scripts reach only the JavaScript kernel; not planned); building it into omp as a built-in prelude (not planned).

**My choices, unconfirmed:** the global's name `sessions`; JavaScript kernel only.

## Subtasks, in order

| Bean | Blocked by | Workable now | Reviewed |
|---|---|---|---|
| claude-sessions-qgv7 Run list, search and show through library functions that return records | s5wo, lzrl, amk0, 8i0q, ui54 | no | yes |
| claude-sessions-bu7f Export the library from the ai-sessions package | qgv7 | no | yes |
| claude-sessions-o26z Expose ai-sessions as a sessions global in omp eval cells | bu7f | no | yes |
| claude-sessions-x4ft Load the sessions global from omp's config | o26z | no | yes |
