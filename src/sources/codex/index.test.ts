import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseTerm } from "../../domain/search";
import { historySeeds } from "../../shared/generated-history";
import { codexHistory } from "./generated-history";
import { createCodexSource, parseCodexFile } from "./index";

let scratchDir: string;

beforeEach(() => {
  scratchDir = mkdtempSync(join(tmpdir(), "codex-parse-"));
});

afterEach(() => {
  rmSync(scratchDir, { recursive: true, force: true });
});

function jsonl(records: readonly unknown[]): string {
  return records.map((record) => `${JSON.stringify(record)}\n`).join("");
}

async function parseGeneratedFile(content: string, mode = 0o644) {
  const filePath = join(scratchDir, "rollout-x.jsonl");
  writeFileSync(filePath, content, { mode });
  chmodSync(filePath, mode);
  return await parseCodexFile(filePath);
}

test.skipIf(process.getuid?.() === 0)(
  "an unreadable file is not a file with no session",
  async () => {
    expect(await parseGeneratedFile("", 0o000)).toEqual({ kind: "unreadable" });
  },
);

test("a missing file is unreadable", async () => {
  expect(await parseCodexFile(join(scratchDir, "no-such-file.jsonl"))).toEqual({
    kind: "unreadable",
  });
});

test("an empty file has no session", async () => {
  expect(await parseGeneratedFile("")).toEqual({ kind: "no-session" });
});

test("a file with records but no user text has no session", async () => {
  expect(
    await parseGeneratedFile(
      jsonl([
        {
          timestamp: "2026-11-22T21:04:35.805Z",
          type: "session_meta",
          payload: { id: "x", cwd: "/work" },
        },
      ]),
    ),
  ).toEqual({ kind: "no-session" });
});

test("a rollout file gives its session without a project directory", async () => {
  const summary = await parseGeneratedFile(
    jsonl([
      {
        timestamp: "2026-11-22T21:04:35.805Z",
        type: "session_meta",
        payload: { id: "x", cwd: "/work" },
      },
      {
        timestamp: "2026-11-22T21:04:36.805Z",
        type: "event_msg",
        payload: { type: "user_message", message: "Hello there" },
      },
    ]),
  );
  expect(summary).toMatchObject({
    kind: "session",
    session: { id: "x", cwd: "/work", firstMessage: "Hello there" },
  });
  expect(summary.kind === "session" && "projectDir" in summary.session).toBe(
    false,
  );
});

function byPath(a: { backingRef: string }, b: { backingRef: string }): number {
  return a.backingRef < b.backingRef ? -1 : 1;
}

for (const seed of historySeeds()) {
  test(`discovery equals the generated history after every step (SEED=${seed})`, async () => {
    const history = codexHistory(seed);
    try {
      const source = createCodexSource(history.sessionsDir, history.stateDb);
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

  test(`search finds each planted word in its session and no hidden word (SEED=${seed})`, async () => {
    const history = codexHistory(seed);
    try {
      const source = createCodexSource(history.sessionsDir, history.stateDb);
      let found = 0;
      let hidden = 0;
      for (const step of history.steps) {
        const state = step();
        for (const planted of state.words) {
          found++;
          const results = await source.search(parseTerm(planted.word));
          expect({
            step: state.description,
            word: planted.word,
            results: results.map((result) => ({
              session: result.session,
              role: result.matchRole,
              previewHoldsWord: result.preview.includes(planted.word),
            })),
          }).toEqual({
            step: state.description,
            word: planted.word,
            results: [
              {
                session: planted.session,
                role: planted.role,
                previewHoldsWord: true,
              },
            ],
          });
        }
        for (const word of state.hiddenWords) {
          hidden++;
          expect({
            step: state.description,
            word,
            results: await source.search(parseTerm(word)),
          }).toEqual({ step: state.description, word, results: [] });
        }
      }
      expect(found).toBeGreaterThan(0);
      expect(hidden).toBeGreaterThan(0);
    } finally {
      history.dispose();
    }
  });
}
