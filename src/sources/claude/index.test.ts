import { expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  matchesTerm,
  type ParsedSearchTerm,
  parseTerm,
} from "../../domain/search";
import { claudeHistory, type HistoryState } from "./generated-history";
import {
  createClaudeSource,
  matchRoleInRecord,
  parseClaudeSession,
} from "./index";

const FIXTURES = join(import.meta.dir, "fixtures");

async function parseFixture(name: string) {
  const parse = await parseClaudeSession(join(FIXTURES, `${name}.jsonl`));
  if (parse.kind !== "session")
    throw new Error(`fixture ${name} did not parse`);
  return parse.session;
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

/** Parses a file holding `content`, made unreadable when `mode` is 0. */
async function parseGeneratedFile(content: string, mode = 0o644) {
  const dir = mkdtempSync(join(tmpdir(), "claude-parse-"));
  try {
    const filePath = join(dir, "session.jsonl");
    writeFileSync(filePath, content, { mode });
    chmodSync(filePath, mode);
    return await parseClaudeSession(filePath);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test.skipIf(process.getuid?.() === 0)(
  "an unreadable file is not a file with no session",
  async () => {
    expect(await parseGeneratedFile("", 0o000)).toEqual({ kind: "unreadable" });
  },
);

test("a missing file is unreadable", async () => {
  expect(
    await parseClaudeSession(join(tmpdir(), "claude-no-such-file.jsonl")),
  ).toEqual({
    kind: "unreadable",
  });
});

test("an empty file has no session", async () => {
  expect(await parseGeneratedFile("")).toEqual({ kind: "no-session" });
});

test("a file with records but no prompt has no session", async () => {
  const record = {
    type: "user",
    sessionId: "s1",
    message: { role: "user", content: "<command-name>/clear</command-name>" },
  };
  expect(await parseGeneratedFile(`${JSON.stringify(record)}\n`)).toEqual({
    kind: "no-session",
  });
});

const FIXTURE_ID = "33333333-3333-4333-8333-333333333333";

/** Runs `body` with a projects directory holding one session file, and a scratch directory for caches. */
async function withFixtureProject(
  body: (project: {
    projectsDir: string;
    sessionFile: string;
    scratch: string;
  }) => Promise<void>,
) {
  const scratch = mkdtempSync(join(tmpdir(), "claude-scratch-"));
  try {
    const projectsDir = join(scratch, "projects");
    const projectDir = join(projectsDir, "-tmp-fixture-project");
    mkdirSync(projectDir, { recursive: true });
    const sessionFile = join(projectDir, "interactive-eval.jsonl");
    copyFileSync(join(FIXTURES, "interactive-eval.jsonl"), sessionFile);
    await body({ projectsDir, sessionFile, scratch });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

test("discovers sessions only from the projects directory the source was built for", async () => {
  await withFixtureProject(async ({ projectsDir, scratch }) => {
    const sessions = await createClaudeSource(
      projectsDir,
      join(scratch, "cache", "sessions.sqlite"),
    ).discoverSessions();
    expect(sessions.map((session) => session.id)).toEqual([FIXTURE_ID]);
  });
});

test.skipIf(process.getuid?.() === 0)(
  "a file that cannot be read gets its summary once it becomes readable",
  async () => {
    await withFixtureProject(async ({ projectsDir, sessionFile, scratch }) => {
      const source = createClaudeSource(
        projectsDir,
        join(scratch, "sessions.sqlite"),
      );
      chmodSync(sessionFile, 0o000);
      expect(await source.discoverSessions()).toEqual([]);
      chmodSync(sessionFile, 0o644);
      const sessions = await source.discoverSessions();
      expect(sessions.map((session) => session.id)).toEqual([FIXTURE_ID]);
    });
  },
);

test("a cache path that cannot be a database gives the full-parse result", async () => {
  await withFixtureProject(async ({ projectsDir, scratch }) => {
    const notDatabase = join(scratch, "not-a-database");
    writeFileSync(
      notDatabase,
      "this is not a sqlite file, but long enough\n".repeat(50),
    );
    const expected = await createClaudeSource(
      projectsDir,
      join(scratch, "fresh.sqlite"),
    ).discoverSessions();
    expect(expected.map((session) => session.id)).toEqual([FIXTURE_ID]);

    for (const cacheFile of [scratch, notDatabase]) {
      const source = createClaudeSource(projectsDir, cacheFile);
      expect(await source.discoverSessions()).toEqual(expected);
      expect(await source.discoverSessions()).toEqual(expected);
    }
  });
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
    const cacheDir = mkdtempSync(join(tmpdir(), "claude-cache-"));
    const cacheFile = join(cacheDir, "sessions.sqlite");
    const history = claudeHistory(seed);
    try {
      const source = createClaudeSource(history.projectsDir, cacheFile);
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
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  test(`search finds a planted word in its session with the role of its string (SEED=${seed})`, async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "claude-cache-"));
    const cacheFile = join(cacheDir, "sessions.sqlite");
    const history = claudeHistory(seed);
    try {
      const source = createClaudeSource(history.projectsDir, cacheFile);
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
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });
}

test("a matching message beside a tool result without content stays searchable and shown", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "claude-no-content-"));
  try {
    const projectsDir = join(scratch, "projects");
    mkdirSync(join(projectsDir, "-x"), { recursive: true });
    const record = (sessionId: string, content: unknown) =>
      `${JSON.stringify({
        type: "user",
        sessionId,
        timestamp: "2026-01-01T00:00:00.000Z",
        message: { role: "user", content },
      })}\n`;
    writeFileSync(
      join(projectsDir, "-x", "s1.jsonl"),
      record("s1", [{ type: "text", text: "zebra" }, { type: "tool_result" }]),
    );
    writeFileSync(join(projectsDir, "-x", "s2.jsonl"), record("s2", "zebra"));

    const source = createClaudeSource(
      projectsDir,
      join(scratch, "sessions.sqlite"),
    );
    const results = [...(await source.search(parseTerm("zebra")))].sort(
      (a, b) => (a.session.id < b.session.id ? -1 : 1),
    );
    expect(
      results.map((result) => [result.session.id, result.preview]),
    ).toEqual([
      ["s1", "zebra"],
      ["s2", "zebra"],
    ]);

    const [first] = results;
    if (!first) throw new Error("no search results");
    const transcript = await source.loadTranscript(first.session);
    expect(transcript.entries.map((entry) => [entry.role, entry.text])).toEqual(
      [
        ["user", "zebra"],
        ["tool_result", ""],
      ],
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

type TestRecord = Parameters<typeof matchRoleInRecord>[0];

/** What `matchRoleInRecord` gave before `searchedStrings` was split out of it. */
function oracleMatchRole(record: TestRecord, term: ParsedSearchTerm) {
  if (record.isMeta) return null;

  const msgContent = record.message?.content;
  if (!msgContent) return null;

  const baseRole =
    record.type === "user"
      ? "user"
      : record.type === "assistant"
        ? "assistant"
        : null;
  if (!baseRole) return null;

  if (typeof msgContent === "string") {
    return matchesTerm(msgContent, term) ? baseRole : null;
  }

  if (
    msgContent.some(
      (block) =>
        block.type === "text" && block.text && matchesTerm(block.text, term),
    )
  ) {
    return baseRole;
  }

  for (const block of msgContent) {
    if (block.type === "tool_use") {
      if (block.name && matchesTerm(block.name, term)) return "tool";
      try {
        if (matchesTerm(JSON.stringify(block.input), term)) return "tool";
      } catch {}
    }
    if (block.type === "tool_result") {
      const texts =
        typeof block.content === "string"
          ? [block.content]
          : Array.isArray(block.content)
            ? block.content.map((sub) => sub.text)
            : [];
      if (texts.some((text) => text && matchesTerm(text, term))) return "tool";
    }
  }

  return null;
}

/** Terms that hit generated records in every string a record can hold, and some that hit none. */
const ROLE_TERMS = [
  "alpha",
  "BRAVO charlie",
  "src/shared",
  "\\bfirst",
  "line\\b",
  "\\bsecond line\\b",
  "nul",
  "quoted",
  "back\\slash",
  "c.ts",
  "bash",
  "mcp__server",
  "null",
  "{}",
  "count",
  "list",
  "e",
  "no such text anywhere",
];

for (const seed of historySeeds()) {
  test(`matchRoleInRecord gives the role it gave before searchedStrings (SEED=${seed})`, () => {
    const history = claudeHistory(seed);
    try {
      let compared = 0;
      for (const step of history.steps) {
        const state = step();
        const terms = [
          ...ROLE_TERMS,
          ...state.words.map((planted) => planted.word.toUpperCase()),
          ...state.words.map((planted) => planted.word.slice(2, 9)),
        ].map(parseTerm);
        const records = readdirSync(history.projectsDir, {
          recursive: true,
          encoding: "utf8",
        })
          .filter((name) => name.endsWith(".jsonl"))
          .flatMap((name) =>
            readFileSync(join(history.projectsDir, name), "utf8")
              .split("\n")
              .filter(Boolean)
              .map((line): TestRecord => JSON.parse(line)),
          );
        for (const record of records) {
          for (const term of terms) {
            compared++;
            expect({
              step: state.description,
              term: term.raw,
              role: matchRoleInRecord(record, term),
            }).toEqual({
              step: state.description,
              term: term.raw,
              role: oracleMatchRole(record, term),
            });
          }
        }
      }
      expect(compared).toBeGreaterThan(0);
    } finally {
      history.dispose();
    }
  });
}
