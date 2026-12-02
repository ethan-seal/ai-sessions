---
# claude-sessions-xec1
title: Narrow the prompt record in the generators' Prompts hook
status: draft
type: task
tags:
    - refactor
created_at: 2026-12-02T23:04:12Z
updated_at: 2026-12-02T23:04:12Z
---

## Review

**Refactor: the shared `Prompts` hook takes a type guard for the records that hold a prompt, so omp's and Codex's `withPromptText` take the narrowed type again and lose their runtime `throw`.**

**For:** the guidelines finding on claude-sessions-dxy3: a check that never fires, where the function's input type should exclude what it cannot handle.

**Not in this bean:** `promptOf`, the record builders or the step runners.

**Background**: `Prompts<R>` in `src/shared/generated-history.ts` has `textOf`, `withText(record: R, text): R` and `render`, and `rewriteSameSize` calls `withText` on the record `textOf` found [E1]. omp's and Codex's `withPromptText` used to take `UserSpec` and `PromptSpec`; to fit `withText` they take any `RecordSpec` and `throw` unless it is one, which never happens because `promptOf` returns text only for those [E2].

## The edit

### Commit 1: Narrow the prompt record in `Prompts`

`Prompts<R, P extends R>` gains `isPrompt(record: R): record is P`, and `withText(record: P, text): P`. `rewriteSameSize` finds the first prompt with `isPrompt` and `textOf` as today and passes the narrowed record to `withText`. Claude's `P` is `RecordSpec`. omp's and Codex's `withPromptText` take `UserSpec` and `PromptSpec` and lose the `throw`; each source's `promptOf` and `isPrompt` use the existing `isUserSpec` and `isPromptSpec`.

No `rng` draw, description or written byte changes.

## Verify

### Tests

| Command | Expect |
|---|---|
| `bun test src/shared src/sources` | exit 0 |
| `bun run check` | exit 0 |

Unchanged: `src/shared/generated-history.test.ts` and the three sources' generated tests pass without edits to their assertions.

### Manual

- Dump each generator's `description`, `sessions` and `words` for seeds 1–40 with `bun -e`, replacing `world.root` with `<root>`, before and after: `diff` prints nothing.
- Negative: make Codex's `isPrompt` return false; `rewriteSameSize` finds no candidate and the shared test or the dump changes. Restore it.

## Do not

- Do not change the order or number of `rng` draws in `rewriteSameSize`: every seed would replay a different history and the tests would still pass.

---

## Evidence

### Code

**E1.** `Prompts<R>` has `textOf(record: R)`, `withText(record: R, text: string): R` and `render`, and `rewriteSameSize` calls `withText(prompt, …)` with the first record `textOf` finds.

### Lists

**E2.** omp's and Codex's `withPromptText` each `throw` today when the record is not a prompt spec, and no source does afterwards: `rg -c 'only a (user|prompt)|throw new Error' src/sources/omp/generated-history.ts src/sources/codex/generated-history.ts | wc -l` → prints `2`, after prints `0`
