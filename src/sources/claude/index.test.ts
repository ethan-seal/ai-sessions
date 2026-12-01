import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseTerm } from "../../domain/search";
import { claudeHistory, type HistoryState } from "./generated-history";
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

/** `SEED=<n>` replays one generated history. */
function historySeeds(): number[] {
  const seed = process.env.SEED;
  if (seed === undefined) return Array.from({ length: 12 }, (_, i) => i + 1);
  if (!/^\d+$/.test(seed)) throw new Error(`SEED must be an integer: ${seed}`);
  return [Number(seed)];
}

function byPath(a: { backingRef: string }, b: { backingRef: string }): number {
  return a.backingRef < b.backingRef ? -1 : 1;
}

for (const seed of historySeeds()) {
  test(`discovery equals the generated history after every step (SEED=${seed})`, async () => {
    const history = claudeHistory(seed);
    try {
      const source = createClaudeSource(history.projectsDir);
      for (const step of history.steps) {
        const state = step();
        const found = [...(await source.discoverSessions())].sort(byPath);
        expect({ step: state.description, sessions: found }).toEqual({
          step: state.description,
          sessions: state.sessions,
        });
      }
    } finally {
      history.dispose();
    }
  });

  test(`search finds a planted word in its session with the role of its string (SEED=${seed})`, async () => {
    const history = claudeHistory(seed);
    try {
      const source = createClaudeSource(history.projectsDir);
      const searchRoles = async (word: string) =>
        (await source.search(parseTerm(word))).map((result) => ({
          id: result.session.id,
          role: result.matchRole,
        }));

      let checked = 0;
      let stepNumber = 0;
      let state: HistoryState | undefined;
      for (const step of history.steps) {
        state = step();
        // One word per step, rotating through them; the final state is checked in full below.
        const planted =
          state.words[stepNumber++ % Math.max(1, state.words.length)];
        if (!planted) continue;
        checked++;
        expect({
          step: state.description,
          found: await searchRoles(planted.word),
        }).toEqual({
          step: state.description,
          found: [{ id: planted.session.id, role: planted.role }],
        });
      }
      for (const planted of state?.words ?? []) {
        checked++;
        expect({
          word: planted.word,
          found: await searchRoles(planted.word),
        }).toEqual({
          word: planted.word,
          found: [{ id: planted.session.id, role: planted.role }],
        });
      }
      expect(checked).toBeGreaterThan(0);
    } finally {
      history.dispose();
    }
  });
}
