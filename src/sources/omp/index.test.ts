import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseTerm } from "../../domain/search";
import { historySeeds } from "../../shared/generated-history";
import type { SessionSource } from "../session-source";
import { ompHistory } from "./generated-history";
import { createOmpSource, parseOmpFile } from "./index";

const SESSION_ID = "01a20513-39dd-7451-9537-9c80062bf3f9";
const SUBAGENT_ID = "01a20513-aaaa-7451-9537-9c80062bf3f9";

let sessionsDir: string;
let cacheDir: string;
let cacheFile: string;

beforeEach(() => {
  sessionsDir = mkdtempSync(join(tmpdir(), "omp-sessions-"));
  cacheDir = mkdtempSync(join(tmpdir(), "omp-cache-"));
  cacheFile = join(cacheDir, "omp.sqlite");
});

afterEach(() => {
  rmSync(sessionsDir, { recursive: true, force: true });
  rmSync(cacheDir, { recursive: true, force: true });
});

function jsonl(records: readonly unknown[]): string {
  return `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;
}

function message(timestamp: string, body: Record<string, unknown>) {
  return { type: "message", timestamp, message: body };
}

function text(value: string) {
  return [{ type: "text", text: value }];
}

const SESSION_FILE = `2026-11-22T21-04-35-805Z_${SESSION_ID}.jsonl`;

const sessionRecords = [
  {
    type: "title",
    v: 1,
    title: "Assess the tree",
    updatedAt: "2026-11-22T21:05:01.375Z",
  },
  {
    type: "session",
    version: 3,
    id: SESSION_ID,
    timestamp: "2026-11-22T21:04:35.805Z",
    cwd: "/work/proj",
  },
  {
    type: "model_change",
    timestamp: "2026-11-22T21:04:35.897Z",
    model: "anthropic/claude",
  },
  {
    type: "custom",
    customType: "reminder",
    data: { reminder: "customsecret reminder" },
    timestamp: "2026-11-22T21:04:40.000Z",
  },
  {
    type: "custom_message",
    customType: "notice",
    content: "custommessagesecret",
    timestamp: "2026-11-22T21:04:41.000Z",
  },
  message("2026-11-22T21:04:42.000Z", {
    role: "developer",
    content: text("developersecret system reminder"),
  }),
  message("2026-11-22T21:04:43.000Z", {
    role: "user",
    content: text("What does the tree do?"),
  }),
  message("2026-11-22T21:04:50.000Z", {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "thinkingsecret" },
      { type: "text", text: "Let me look at it." },
      {
        type: "toolCall",
        id: "t1",
        name: "read",
        arguments: { path: "tree.ts" },
      },
    ],
  }),
  message("2026-11-22T21:04:51.000Z", {
    role: "toolResult",
    toolCallId: "t1",
    toolName: "read",
    content: text("export const toolresultword = 1;"),
  }),
  message("2026-11-22T21:04:55.000Z", {
    role: "bashExecution",
    command: "ls -la",
    output: "bashoutputword\n",
    exitCode: 0,
  }),
  message("2026-11-22T21:05:00.000Z", {
    role: "assistant",
    content: text("It builds a tree."),
  }),
];

function writeSession() {
  const projectDir = join(sessionsDir, "-work-proj");
  mkdirSync(join(projectDir, SESSION_FILE.replace(".jsonl", "")), {
    recursive: true,
  });
  writeFileSync(join(projectDir, SESSION_FILE), jsonl(sessionRecords));
  writeFileSync(
    join(
      projectDir,
      SESSION_FILE.replace(".jsonl", ""),
      `0-Explore_${SUBAGENT_ID}.jsonl`,
    ),
    jsonl([
      {
        type: "session",
        id: SUBAGENT_ID,
        timestamp: "2026-11-22T21:04:45.000Z",
        cwd: "/work/proj",
        parentSession: SESSION_ID,
      },
      message("2026-11-22T21:04:46.000Z", {
        role: "user",
        content: text("subagent task"),
      }),
    ]),
  );
}

test("discovers only the top-level session, not nested subagent files", async () => {
  writeSession();
  const sessions = await createOmpSource(
    sessionsDir,
    cacheFile,
  ).discoverSessions();

  expect(sessions).toHaveLength(1);
  expect(sessions[0]).toMatchObject({
    id: SESSION_ID,
    source: "omp",
    cwd: "/work/proj",
    title: "Assess the tree",
    firstMessage: "What does the tree do?",
    startedAt: "2026-11-22T21:04:35.805Z",
    lastActiveAt: "2026-11-22T21:05:00.000Z",
    backingRef: join(sessionsDir, "-work-proj", SESSION_FILE),
  });
});

test("skips a file without a session record or a user message", async () => {
  const projectDir = join(sessionsDir, "-work-proj");
  mkdirSync(projectDir);
  writeFileSync(
    join(projectDir, "no-session.jsonl"),
    jsonl([
      message("2026-11-22T21:04:43.000Z", {
        role: "user",
        content: text("hello"),
      }),
    ]),
  );
  writeFileSync(
    join(projectDir, "no-user.jsonl"),
    jsonl([
      {
        type: "session",
        id: "x",
        timestamp: "2026-11-22T21:04:35.805Z",
        cwd: "/work",
      },
    ]),
  );

  expect(
    await createOmpSource(sessionsDir, cacheFile).discoverSessions(),
  ).toEqual([]);
});

async function parseGeneratedFile(content: string, mode = 0o644) {
  const filePath = join(sessionsDir, "session.jsonl");
  writeFileSync(filePath, content, { mode });
  chmodSync(filePath, mode);
  return await parseOmpFile(filePath);
}

test.skipIf(process.getuid?.() === 0)(
  "an unreadable file is not a file with no session",
  async () => {
    expect(await parseGeneratedFile("", 0o000)).toEqual({ kind: "unreadable" });
  },
);

test("a missing file is unreadable", async () => {
  expect(await parseOmpFile(join(sessionsDir, "no-such-file.jsonl"))).toEqual({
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
          type: "session",
          id: "x",
          timestamp: "2026-11-22T21:04:35.805Z",
          cwd: "/work",
        },
      ]),
    ),
  ).toEqual({ kind: "no-session" });
});

test("a session file gives its session without a project directory", async () => {
  const summary = await parseGeneratedFile(jsonl(sessionRecords));
  expect(summary).toMatchObject({
    kind: "session",
    session: { id: SESSION_ID, cwd: "/work/proj" },
  });
  expect(summary.kind === "session" && "projectDir" in summary.session).toBe(
    false,
  );
});

test("a missing sessions directory holds no sessions", async () => {
  expect(
    await createOmpSource(
      join(sessionsDir, "absent"),
      cacheFile,
    ).discoverSessions(),
  ).toEqual([]);
});

test("the transcript holds conversation and tool entries, never hidden records", async () => {
  writeSession();
  const source = createOmpSource(sessionsDir, cacheFile);
  const [session] = await source.discoverSessions();
  if (!session) throw new Error("no session discovered");

  const { entries } = await source.loadTranscript(session);

  expect(
    entries.map(({ role, toolName, text }) => [role, toolName, text]),
  ).toEqual([
    ["user", undefined, "What does the tree do?"],
    ["assistant", undefined, "Let me look at it."],
    ["tool_call", "read", JSON.stringify({ path: "tree.ts" }, null, 2)],
    ["tool_result", "read", "export const toolresultword = 1;"],
    ["tool_call", "bash", "ls -la"],
    ["tool_result", "bash", "bashoutputword"],
    ["assistant", undefined, "It builds a tree."],
  ]);
  const everything = entries.map((entry) => entry.text).join("\n");
  for (const hidden of [
    "thinkingsecret",
    "developersecret",
    "customsecret",
    "custommessagesecret",
  ]) {
    expect(everything).not.toContain(hidden);
  }
});

test("search finds user, assistant, tool call and tool result text, but not hidden records", async () => {
  writeSession();
  const source = createOmpSource(sessionsDir, cacheFile);
  const find = (word: string) => source.search(parseTerm(word));

  expect(await find("developersecret")).toEqual([]);
  expect(await find("thinkingsecret")).toEqual([]);
  expect(await find("customsecret")).toEqual([]);
  expect(await find("custommessagesecret")).toEqual([]);
  expect(await find("subagent task")).toEqual([]);

  const [toolResult] = await find("toolresultword");
  expect(toolResult?.session.id).toBe(SESSION_ID);
  expect(toolResult?.matchRole).toBe("tool");
  expect(toolResult?.preview).toBe("export const toolresultword = 1;");

  expect((await find("bashoutputword"))[0]?.matchRole).toBe("tool");
  expect((await find("tree.ts"))[0]?.matchRole).toBe("tool");
  expect((await find("builds a tree"))[0]?.matchRole).toBe("assistant");
  expect((await find("What does the tree"))[0]?.matchRole).toBe("user");
});

test("search finds a tool call by its compact arguments, not by their indentation", async () => {
  writeSession();
  const source = createOmpSource(sessionsDir, cacheFile);
  const find = (word: string) => source.search(parseTerm(word));

  const [compact] = await find('"path":"tree.ts"');
  expect(compact?.matchRole).toBe("tool");
  expect(compact?.preview).toBe('{"path":"tree.ts"}');
  expect(await find('"path": "tree.ts"')).toEqual([]);
});

test("a tool call without arguments has no searched string", async () => {
  const projectDir = join(sessionsDir, "-work-proj");
  mkdirSync(projectDir, { recursive: true });
  writeFileSync(
    join(projectDir, SESSION_FILE),
    jsonl([
      sessionRecords[1],
      message("2026-11-22T21:04:43.000Z", {
        role: "user",
        content: text("Run it."),
      }),
      message("2026-11-22T21:04:50.000Z", {
        role: "assistant",
        content: [{ type: "toolCall", id: "t1", name: "noargs" }],
      }),
    ]),
  );
  const source = createOmpSource(sessionsDir, cacheFile);

  expect(await source.search(parseTerm("{}"))).toEqual([]);
  expect(await source.search(parseTerm("Run it"))).toHaveLength(1);
});

test("resume opens the session file with omp in the session's directory", async () => {
  writeSession();
  const source = createOmpSource(sessionsDir, cacheFile);
  const [session] = await source.discoverSessions();
  if (!session) throw new Error("no session discovered");

  expect(await source.getResumeTarget(session)).toEqual({
    source: "omp",
    executable: "omp",
    args: ["--resume", join(sessionsDir, "-work-proj", SESSION_FILE)],
    cwd: "/work/proj",
  });
});

const SESSION_PATH = () => join(sessionsDir, "-work-proj", SESSION_FILE);

/** Runs `body` on the cache file's `summaries` table, through a connection of its own. */
function withCacheRows<T>(body: (db: Database) => T): T {
  const db = new Database(cacheFile);
  try {
    return body(db);
  } finally {
    db.close();
  }
}

/** Replaces the first message a cache row holds, so the list shows whether it was served from the row. */
function plantInRow(firstMessage: string): void {
  withCacheRows((db) =>
    db
      .query(
        "UPDATE summaries SET session = json_set(session, '$.firstMessage', ?)",
      )
      .run(firstMessage),
  );
}

async function firstMessages(source: SessionSource): Promise<string[]> {
  return (await source.discoverSessions()).map((s) => s.firstMessage);
}

/** Moves the file's mtime on, so a rewrite shows however coarse the filesystem's clock is. */
function touchLater(path: string): void {
  const later = new Date(Date.now() + 60_000);
  utimesSync(path, later, later);
}

test("a session file that was not changed is served from its row", async () => {
  writeSession();
  const source = createOmpSource(sessionsDir, cacheFile);
  expect(await firstMessages(source)).toEqual(["What does the tree do?"]);

  plantInRow("from the cache");
  expect(await firstMessages(source)).toEqual(["from the cache"]);
});

test("a file appended after its row was written is read again", async () => {
  writeSession();
  const source = createOmpSource(sessionsDir, cacheFile);
  await source.discoverSessions();
  plantInRow("from the cache");

  appendFileSync(
    SESSION_PATH(),
    jsonl([
      message("2026-11-22T21:09:00.000Z", {
        role: "assistant",
        content: text("One more."),
      }),
    ]),
  );
  const [session] = await source.discoverSessions();

  expect(session?.firstMessage).toBe("What does the tree do?");
  expect(session?.lastActiveAt).toBe("2026-11-22T21:09:00.000Z");
});

test("a file rewritten at the same size is read again", async () => {
  writeSession();
  const source = createOmpSource(sessionsDir, cacheFile);
  expect((await source.discoverSessions())[0]?.title).toBe("Assess the tree");

  const before = readFileSync(SESSION_PATH(), "utf-8");
  const after = before.replace("Assess the tree", "Assess the free");
  expect(after).toHaveLength(before.length);
  writeFileSync(SESSION_PATH(), after);
  touchLater(SESSION_PATH());

  expect((await source.discoverSessions())[0]?.title).toBe("Assess the free");
});

test("a row from another version is read again", async () => {
  writeSession();
  const source = createOmpSource(sessionsDir, cacheFile);
  await source.discoverSessions();
  plantInRow("from the cache");
  withCacheRows((db) => db.run("UPDATE summaries SET version = version + 1"));

  expect(await firstMessages(source)).toEqual(["What does the tree do?"]);
});

test("a deleted file's row is dropped", async () => {
  writeSession();
  const source = createOmpSource(sessionsDir, cacheFile);
  await source.discoverSessions();
  unlinkSync(SESSION_PATH());

  expect(await source.discoverSessions()).toEqual([]);
  expect(
    withCacheRows((db) => db.query("SELECT path FROM summaries").all()),
  ).toEqual([]);
});

test("a sessions directory that cannot be listed drops no rows", async () => {
  writeSession();
  const source = createOmpSource(sessionsDir, cacheFile);
  await source.discoverSessions();
  const moved = `${sessionsDir}-moved`;
  renameSync(sessionsDir, moved);
  try {
    expect(await source.discoverSessions()).toEqual([]);
    expect(
      withCacheRows((db) => db.query("SELECT path FROM summaries").all()),
    ).toHaveLength(1);
  } finally {
    renameSync(moved, sessionsDir);
  }
});

test("a cache path that is a directory gives the same list and no error", async () => {
  writeSession();
  const expected = await createOmpSource(
    sessionsDir,
    cacheFile,
  ).discoverSessions();
  expect(expected).toHaveLength(1);

  const source = createOmpSource(sessionsDir, cacheDir);
  expect(await source.discoverSessions()).toEqual(expected);
  expect(await source.discoverSessions()).toEqual(expected);
});

function byPath(a: { backingRef: string }, b: { backingRef: string }): number {
  return a.backingRef < b.backingRef ? -1 : 1;
}

for (const seed of historySeeds()) {
  test(`discovery equals the generated history after every step (SEED=${seed})`, async () => {
    const history = ompHistory(seed);
    try {
      const source = createOmpSource(history.sessionsDir, cacheFile);
      let stepNumber = 0;
      for (const step of history.steps) {
        const state = step();
        const found = [...(await source.discoverSessions())].sort(byPath);
        expect({ step: state.description, sessions: found }).toEqual({
          step: state.description,
          sessions: state.sessions,
        });

        const fresh = createOmpSource(
          history.sessionsDir,
          join(cacheDir, `fresh-${stepNumber++}.sqlite`),
        );
        const unCached = [...(await fresh.discoverSessions())].sort(byPath);
        expect({ step: state.description, sessions: found }).toEqual({
          step: state.description,
          sessions: unCached,
        });
      }
    } finally {
      history.dispose();
    }
  });

  test(`search finds each planted word in its session and no hidden word (SEED=${seed})`, async () => {
    const history = ompHistory(seed);
    try {
      const source = createOmpSource(history.sessionsDir, cacheFile);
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
