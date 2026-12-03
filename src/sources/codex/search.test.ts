import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parseTerm } from "../../domain/search";
import {
  type MessageIndex,
  openMessageIndex,
} from "../../shared/cache/message-index";
import {
  searchParity,
  withoutRefresh,
  withScratch,
} from "../../shared/cache/search-test-kit";
import type { SummaryStore } from "../../shared/cache/summary-store";
import { codexHistory } from "./generated-history";
import {
  codexSearchedText,
  createCodexSource,
  MESSAGE_INDEX_VERSION,
  parseCodexFile,
  searchCodexSessions,
} from "./index";

/** A store that parses every file, so that searching depends on nothing but the files and the index. */
const scanStore: SummaryStore = {
  summary: parseCodexFile,
  prune: () => {},
};

function openIndex(cacheFile: string): MessageIndex {
  const index = openMessageIndex(
    cacheFile,
    MESSAGE_INDEX_VERSION,
    codexSearchedText,
  );
  if (!index) throw new Error("index did not open");
  return index;
}

/** Searches `sessionsDir` with no state database, so the rollout files give the sessions. */
function searchWith(
  sessionsDir: string,
  term: string,
  index: MessageIndex | null,
) {
  return searchCodexSessions(
    sessionsDir,
    join(sessionsDir, "no-state.sqlite"),
    () => scanStore,
    index,
    parseTerm(term),
  );
}

function viaIndex(sessionsDir: string, term: string, index: MessageIndex) {
  return searchWith(sessionsDir, term, index);
}

function viaScan(sessionsDir: string, term: string) {
  return searchWith(sessionsDir, term, null);
}

const jsonl = (records: readonly unknown[]) =>
  `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;

const sessionRecord = (id: string) => ({
  timestamp: "2026-01-01T00:00:00.000Z",
  type: "session_meta",
  payload: { id, cwd: "/work/x", timestamp: "2026-01-01T00:00:00.000Z" },
});

const messageRecord = (role: string, content: unknown) => ({
  timestamp: "2026-01-01T00:00:01.000Z",
  type: "response_item",
  payload: { type: "message", role, content },
});

const userRecord = (text: string) =>
  messageRecord("user", [{ type: "input_text", text }]);

/** The records of a session `id` whose first message holds `word`. */
function sessionFile(id: string, word: string): string {
  return jsonl([sessionRecord(id), userRecord(word)]);
}

/** A sessions directory with a rollout file per entry of `files`. */
function writeRollouts(scratch: string, files: Record<string, string>) {
  const sessionsDir = join(scratch, "sessions");
  const folder = join(sessionsDir, "2026", "01", "01");
  mkdirSync(folder, { recursive: true });
  const pathOf = (name: string) => join(folder, `rollout-${name}.jsonl`);
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(pathOf(name), content);
  }
  return { sessionsDir, paths: Object.keys(files).map(pathOf), pathOf };
}

const ids = (results: { session: { id: string } }[]) =>
  results.map((result) => result.session.id);

const SCRATCH_PREFIX = "codex-search-";

searchParity({
  scratchPrefix: SCRATCH_PREFIX,
  history: (seed) => {
    const history = codexHistory(seed);
    return {
      dir: history.sessionsDir,
      steps: history.steps,
      dispose: () => history.dispose(),
    };
  },
  openIndex: (scratch) => openIndex(join(scratch, "codex.sqlite")),
  viaIndex,
  viaScan,
  piecesOf: (line) => {
    const text = codexSearchedText(line);
    return text ? [text] : [];
  },
  extraFixedTerms: [
    "\\balpha",
    "file\\b",
    "nul\u0000byte",
    "\u0000",
    "tool_call: shell",
    "tool_call",
    "tool_result",
    "[tool_result]",
    "shell",
    "unknown_tool",
    '"command":',
  ],
});

test("the indexed text of every record kind is pinned; changing it needs a new version", () => {
  const lines = [
    sessionRecord("s1"),
    userRecord("What's up\nsecond"),
    messageRecord("user", [
      { type: "input_text", text: "a" },
      { type: "input_image" },
      { type: "input_text", text: "b" },
    ]),
    messageRecord("user", "plain string"),
    userRecord("<environment_context>hidden</environment_context>"),
    userRecord("  "),
    messageRecord("developer", "hidden"),
    messageRecord("assistant", [{ type: "output_text", text: "reply \n" }]),
    {
      type: "response_item",
      payload: {
        type: "function_call",
        name: "shell",
        arguments: '{"command":["ls"]}',
      },
    },
    { type: "response_item", payload: { type: "function_call" } },
    {
      type: "response_item",
      payload: { type: "function_call_output", output: "result\n" },
    },
    {
      type: "response_item",
      payload: { type: "function_call_output", output: "" },
    },
    {
      type: "response_item",
      payload: { type: "function_call_output", output: { not: "a string" } },
    },
    { type: "response_item", payload: { type: "reasoning", summary: [] } },
    { type: "event_msg", payload: { type: "user_message", message: "hello " } },
    { type: "event_msg", payload: { type: "agent_message", message: "hi" } },
    {
      type: "event_msg",
      payload: { type: "user_message", message: "<environment_context>" },
    },
    { type: "event_msg", payload: { type: "user_message", message: " " } },
    { type: "event_msg", payload: { type: "token_count" } },
    { type: "turn_context", payload: { cwd: "/work" } },
    { payload: { type: "message", role: "user", content: "no type" } },
    userRecord("x\u0000y"),
  ].map((record) => JSON.stringify(record));

  expect({
    version: MESSAGE_INDEX_VERSION,
    texts: [...lines, "not json", ""].map(codexSearchedText),
  }).toEqual({
    version: 1,
    texts: [
      null,
      "What's up\nsecond",
      "a\nb",
      "plain string",
      null,
      null,
      null,
      "reply",
      '[tool_call: shell]\n{"command":["ls"]}',
      "[tool_call: unknown_tool]",
      "[tool_result]\nresult",
      null,
      null,
      null,
      "hello",
      "hi",
      "<environment_context>",
      null,
      null,
      null,
      null,
      "x\u0000y",
      null,
      null,
    ],
  });
});

test(
  "a file whose stamp is current is answered from its rows",
  withScratch(SCRATCH_PREFIX, async (scratch) => {
    const { sessionsDir, pathOf } = writeRollouts(scratch, {
      s1: sessionFile("s1", "zebra"),
    });
    const cacheFile = join(scratch, "codex.sqlite");
    const index = openIndex(cacheFile);
    expect(ids(await viaIndex(sessionsDir, "zebra", index))).toEqual(["s1"]);

    const db = new Database(cacheFile);
    db.run("UPDATE messages SET text = 'nothing'");
    db.close();
    expect(await viaIndex(sessionsDir, "zebra", withoutRefresh(index))).toEqual(
      [],
    );
    // The scan finds it, so only the rows hid it.
    expect(ids(await viaScan(sessionsDir, "zebra"))).toEqual(["s1"]);
    expect(readFileSync(pathOf("s1"), "utf8")).toContain("zebra");
  }),
);

test(
  "a file appended after the refresh gives the scan's result",
  withScratch(SCRATCH_PREFIX, async (scratch) => {
    const { sessionsDir, paths, pathOf } = writeRollouts(scratch, {
      s1: sessionFile("s1", "zebra"),
      s2: sessionFile("s2", "other"),
    });
    const index = openIndex(join(scratch, "codex.sqlite"));
    await index.refresh(paths);

    appendFileSync(pathOf("s1"), jsonl([userRecord("yak")]));
    const stale = withoutRefresh(index);
    expect(ids(await viaIndex(sessionsDir, "yak", stale))).toEqual(["s1"]);
    expect(ids(await viaIndex(sessionsDir, "zebra", stale))).toEqual(["s1"]);
    expect(ids(await viaIndex(sessionsDir, "other", stale))).toEqual(["s2"]);
  }),
);

test(
  "a file rewritten after the refresh gives the scan's result",
  withScratch(SCRATCH_PREFIX, async (scratch) => {
    const { sessionsDir, paths, pathOf } = writeRollouts(scratch, {
      s1: sessionFile("s1", "zebra"),
    });
    const index = openIndex(join(scratch, "codex.sqlite"));
    await index.refresh(paths);

    writeFileSync(pathOf("s1"), sessionFile("s1", "zibra"));
    const later = new Date(Date.now() + 10_000);
    utimesSync(pathOf("s1"), later, later);
    const stale = withoutRefresh(index);
    expect(await viaIndex(sessionsDir, "zebra", stale)).toEqual([]);
    expect(ids(await viaIndex(sessionsDir, "zibra", stale))).toEqual(["s1"]);
  }),
);

test(
  "rows built under another version give the scan's result",
  withScratch(SCRATCH_PREFIX, async (scratch) => {
    const { sessionsDir, paths } = writeRollouts(scratch, {
      s1: sessionFile("s1", "zebra"),
    });
    const cacheFile = join(scratch, "codex.sqlite");
    const index = openIndex(cacheFile);
    await index.refresh(paths);

    const db = new Database(cacheFile);
    db.run("UPDATE message_files SET version = version + 1");
    db.run("UPDATE messages SET text = 'nothing'");
    db.close();
    expect(
      ids(await viaIndex(sessionsDir, "zebra", withoutRefresh(index))),
    ).toEqual(["s1"]);
  }),
);

test(
  "a term with a non-ASCII character is scanned, whatever the rows say",
  withScratch(SCRATCH_PREFIX, async (scratch) => {
    const { sessionsDir } = writeRollouts(scratch, {
      s1: sessionFile("s1", "na\u00efve caf\u00e9"),
      s2: sessionFile("s2", "plain"),
    });
    const cacheFile = join(scratch, "codex.sqlite");
    const index = openIndex(cacheFile);
    expect(ids(await viaIndex(sessionsDir, "plain", index))).toEqual(["s2"]);

    const db = new Database(cacheFile);
    db.run("UPDATE messages SET text = 'nothing'");
    db.close();
    for (const term of ["caf\u00e9", "CAF\u00c9", "\\bna\u00efve"]) {
      expect(ids(await viaIndex(sessionsDir, term, index))).toEqual(["s1"]);
      expect(await viaIndex(sessionsDir, term, index)).toEqual(
        await viaScan(sessionsDir, term),
      );
    }
  }),
);

test(
  "text after a NUL is found through the index",
  withScratch(SCRATCH_PREFIX, async (scratch) => {
    const { sessionsDir } = writeRollouts(scratch, {
      s1: sessionFile("s1", "before\u0000after"),
    });
    const index = openIndex(join(scratch, "codex.sqlite"));
    expect(ids(await viaIndex(sessionsDir, "after", index))).toEqual(["s1"]);
    expect(await viaIndex(sessionsDir, "after", index)).toEqual(
      await viaScan(sessionsDir, "after"),
    );
  }),
);

test(
  "the made-up text of a tool call is a candidate the pick drops, as the scan does",
  withScratch(SCRATCH_PREFIX, async (scratch) => {
    const { sessionsDir } = writeRollouts(scratch, {
      s1: jsonl([
        sessionRecord("s1"),
        userRecord("a prompt"),
        {
          type: "response_item",
          payload: { type: "function_call", name: "shell", arguments: "{}" },
        },
        {
          type: "response_item",
          payload: { type: "function_call_output", output: "done" },
        },
      ]),
    });
    const index = openIndex(join(scratch, "codex.sqlite"));
    for (const term of ["tool_call: shell", "tool_result", "done", "shell"]) {
      expect(await viaIndex(sessionsDir, term, index)).toEqual(
        await viaScan(sessionsDir, term),
      );
    }
    expect(await viaIndex(sessionsDir, "tool_result", index)).toEqual([]);
    expect(ids(await viaIndex(sessionsDir, "done", index))).toEqual(["s1"]);
  }),
);

test(
  "a cache that cannot be a database gives the scan's result",
  withScratch(SCRATCH_PREFIX, async (scratch) => {
    const { sessionsDir } = writeRollouts(scratch, {
      s1: sessionFile("s1", "zebra"),
      s2: sessionFile("s2", "Zebra crossing"),
    });
    const notDatabase = join(scratch, "not-a-database");
    writeFileSync(
      notDatabase,
      "this is not a sqlite file, but long enough\n".repeat(50),
    );
    for (const cacheFile of [scratch, notDatabase]) {
      const source = createCodexSource(
        sessionsDir,
        join(scratch, "no-state.sqlite"),
        cacheFile,
      );
      expect(await source.search(parseTerm("zebra"))).toEqual(
        await viaScan(sessionsDir, "zebra"),
      );
    }
  }),
);

test(
  "searching through the source keeps results in file order and finds every match",
  withScratch(SCRATCH_PREFIX, async (scratch) => {
    const { sessionsDir } = writeRollouts(scratch, {
      s1: sessionFile("s1", "zebra"),
      s2: sessionFile("s2", "nothing"),
      s3: sessionFile("s3", "ZEBRA"),
    });
    const source = createCodexSource(
      sessionsDir,
      join(scratch, "no-state.sqlite"),
      join(scratch, "codex.sqlite"),
    );
    const expected = await viaScan(sessionsDir, "zebra");
    expect(ids(expected).length).toBe(2);
    expect(await source.search(parseTerm("zebra"))).toEqual(expected);
    // The second search is answered from the rows.
    expect(await source.search(parseTerm("zebra"))).toEqual(expected);
  }),
);
