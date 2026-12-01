import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClaudeSource, parseClaudeSession } from "./index";

const FIXTURES = join(import.meta.dir, "fixtures");

async function parseFixture(name: string) {
  const session = await parseClaudeSession(join(FIXTURES, `${name}.jsonl`));
  if (!session) throw new Error(`fixture ${name} did not parse`);
  return session;
}

test("flags claude -p sessions with temporary eval commands as skill evals", async () => {
  const session = await parseFixture("headless-eval");
  expect(session.id).toBe("11111111-1111-4111-8111-111111111111");
  expect(session.skillEval).toBe(true);
});

test("does not flag claude -p sessions without eval commands", async () => {
  expect((await parseFixture("headless-no-eval")).skillEval).toBe(false);
});

test("does not flag interactive sessions that picked up eval commands", async () => {
  expect((await parseFixture("interactive-eval")).skillEval).toBe(false);
});

test("does not flag names that only resemble eval commands", async () => {
  expect((await parseFixture("headless-lookalike-names")).skillEval).toBe(
    false,
  );
});

test("discovers sessions only from the projects directory the source was built for", async () => {
  const projectsDir = mkdtempSync(join(tmpdir(), "claude-projects-"));
  try {
    const projectDir = join(projectsDir, "-tmp-fixture-project");
    mkdirSync(projectDir);
    copyFileSync(
      join(FIXTURES, "interactive-eval.jsonl"),
      join(projectDir, "interactive-eval.jsonl"),
    );
    const sessions = await createClaudeSource(projectsDir).discoverSessions();
    expect(sessions.map((session) => session.id)).toEqual([
      "33333333-3333-4333-8333-333333333333",
    ]);
  } finally {
    rmSync(projectsDir, { recursive: true, force: true });
  }
});
