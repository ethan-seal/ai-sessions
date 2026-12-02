import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseTerm } from "../../domain/search";
import { historySeeds } from "../../shared/generated-history";
import { ompHistory } from "./generated-history";
import { createOmpSource, parseOmpFile } from "./index";

const SESSION_ID = "01a20513-39dd-7451-9537-9c80062bf3f9";
const SUBAGENT_ID = "01a20513-aaaa-7451-9537-9c80062bf3f9";

let sessionsDir: string;

beforeEach(() => {
  sessionsDir = mkdtempSync(join(tmpdir(), "omp-sessions-"));
});

afterEach(() => {
  rmSync(sessionsDir, { recursive: true, force: true });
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
  const sessions = await createOmpSource(sessionsDir).discoverSessions();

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

  expect(await createOmpSource(sessionsDir).discoverSessions()).toEqual([]);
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
    await createOmpSource(join(sessionsDir, "absent")).discoverSessions(),
  ).toEqual([]);
});

test("the transcript holds conversation and tool entries, never hidden records", async () => {
  writeSession();
  const source = createOmpSource(sessionsDir);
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
  const source = createOmpSource(sessionsDir);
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

test("resume opens the session file with omp in the session's directory", async () => {
  writeSession();
  const source = createOmpSource(sessionsDir);
  const [session] = await source.discoverSessions();
  if (!session) throw new Error("no session discovered");

  expect(await source.getResumeTarget(session)).toEqual({
    source: "omp",
    executable: "omp",
    args: ["--resume", join(sessionsDir, "-work-proj", SESSION_FILE)],
    cwd: "/work/proj",
  });
});

function byPath(a: { backingRef: string }, b: { backingRef: string }): number {
  return a.backingRef < b.backingRef ? -1 : 1;
}

for (const seed of historySeeds()) {
  test(`discovery equals the generated history after every step (SEED=${seed})`, async () => {
    const history = ompHistory(seed);
    try {
      const source = createOmpSource(history.sessionsDir);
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
    const history = ompHistory(seed);
    try {
      const source = createOmpSource(history.sessionsDir);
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
