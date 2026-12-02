import { appendFileSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { SessionSummary } from "../../domain/session";
import {
  generatedHistory,
  type HistoryState,
  type HistoryWorld,
  newPlanter,
  newTimestamp,
  newUuid,
  type Planter,
  type Rng,
  type StepRunner,
  type WordRole,
} from "../../shared/generated-history";
import { HOME, tildify } from "../../shared/paths";

/**
 * A seeded generator of omp sessions directories for tests.
 *
 * Each step changes a temporary sessions directory and returns what session
 * discovery and search should now give. The expectations come from the
 * records this module wrote, never from the omp source.
 */

/** What discovery and search should give, and the words search must not find. */
export interface OmpHistoryState extends HistoryState {
  /**
   * Words in strings search never reads, or in files that are not listed
   * sessions (no session record, no user text, a nested subagent run).
   */
  readonly hiddenWords: readonly string[];
}

export interface OmpHistory {
  readonly sessionsDir: string;
  /** Each step applies one change to `sessionsDir` and returns the state it leaves. */
  readonly steps: Generator<() => OmpHistoryState, void, void>;
  /** Removes the temporary directory. */
  dispose(): void;
}

const DEFAULT_STEP_COUNT = 30;

/** The project directory of a session whose `cwd` is absent or empty. */
const NO_CWD_FOLDER = "-no-cwd";

/** Rough shares of each kind of change, in the order they are drawn; kinds that do not apply are skipped. */
const STEP_RUNNERS: readonly (readonly [StepRunner<World>, number])[] = [
  [addSession, 4],
  [appendRecords, 3],
  [deleteFile, 2],
  [rewriteSameSize, 2],
  [addFileWithoutPrompt, 2],
  [addFileWithoutSession, 2],
  [addNestedFile, 2],
];

interface PlantedSpec {
  readonly word: string;
  readonly role: WordRole;
}

interface RecordBase {
  /** The record's own `timestamp` field; a `title` record has none. */
  readonly timestamp: string | undefined;
  /** Words search finds in this record. */
  readonly words: readonly PlantedSpec[];
  /** Words in strings of this record that search never reads. */
  readonly hiddenWords: readonly string[];
}

interface TitleSpec extends RecordBase {
  readonly type: "title";
  readonly title: string;
}

interface SessionSpec extends RecordBase {
  readonly type: "session";
  readonly id: string;
  readonly cwd: string | undefined;
  readonly parentSession: string | undefined;
  /** A field omp does not read. */
  readonly note: string;
}

type UserBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image" };

interface UserSpec extends RecordBase {
  readonly type: "message";
  readonly role: "user";
  readonly content: string | readonly UserBlock[];
}

interface MessageSpec extends RecordBase {
  readonly type: "message";
  readonly role: "assistant" | "toolResult" | "bashExecution" | "developer";
  /** The message's fields besides `role`. */
  readonly body: Readonly<Record<string, unknown>>;
}

/** A record that shows nothing: `model_change`, `custom` and `custom_message`. */
interface ExtensionSpec extends RecordBase {
  readonly type: "model_change" | "custom" | "custom_message";
  readonly fields: Readonly<Record<string, unknown>>;
}

type RecordSpec =
  | TitleSpec
  | SessionSpec
  | UserSpec
  | MessageSpec
  | ExtensionSpec;

interface FileSpec {
  readonly path: string;
  readonly id: string;
  /** Whether the file is a subagent run under a session's directory, which is not a session. */
  readonly nested: boolean;
  readonly records: readonly RecordSpec[];
}

type RecordKind =
  | "prompt"
  | "blank"
  | "reply"
  | "thinking"
  | "results"
  | "bash"
  | "developer"
  | "custom"
  | "model_change"
  | "title";

/** Kinds that hold no user text. */
const NON_PROMPT_KINDS: readonly RecordKind[] = [
  "blank",
  "reply",
  "thinking",
  "results",
  "bash",
  "developer",
  "custom",
  "model_change",
];

const BODY_KIND_WEIGHTS: readonly (readonly [RecordKind, number])[] = [
  ["reply", 30],
  ["prompt", 20],
  ["results", 15],
  ["bash", 8],
  ["blank", 6],
  ["thinking", 5],
  ["developer", 5],
  ["custom", 5],
  ["model_change", 3],
];

/** Appended records may also be a `title`, which omp reads only as a file's first record. */
const APPEND_KIND_WEIGHTS: readonly (readonly [RecordKind, number])[] = [
  ...BODY_KIND_WEIGHTS,
  ["title", 3],
];

const PHRASES = [
  "alpha",
  "bravo charlie",
  "list the files in src/shared",
  "naïve café ✓",
  "first line\nsecond line",
  "nul\u0000byte",
  "tab\there",
  'say "quoted"',
  "back\\slash",
  "100% sure",
  "snake_case_name",
  "50%_off",
  "../relative/path.ts",
  "  padded  ",
  "delta echo foxtrot golf",
];

const TOOL_NAMES = ["read", "edit", "bash", "grep", "mcp_server_tool"];

const TITLE_UPDATED_AT = "2026-01-01T00:00:00.000Z";

interface World extends HistoryWorld<FileSpec> {
  readonly sessionsDir: string;
  /** The working directories handed out so far. */
  readonly cwds: string[];
}

/**
 * Creates a temporary sessions directory and a seeded sequence of changes to it.
 * The caller must `dispose()` it.
 */
export function ompHistory(
  seed: number,
  stepCount = DEFAULT_STEP_COUNT,
): OmpHistory {
  const { world, steps, dispose } = generatedHistory<World, FileSpec>({
    rootPrefix: "omp-history-",
    seed,
    stepCount,
    setUp(base) {
      const sessionsDir = join(base.root, "sessions");
      mkdirSync(sessionsDir);
      const world: World = { ...base, sessionsDir, cwds: [] };
      return { world, expectedSession };
    },
    first: addSession,
    runners: STEP_RUNNERS,
  });
  return {
    sessionsDir: world.sessionsDir,
    steps: withHiddenWords(world, steps),
    dispose,
  };
}

function* withHiddenWords(
  world: World,
  steps: Generator<() => HistoryState, void, void>,
): Generator<() => OmpHistoryState, void, void> {
  for (const step of steps) {
    yield () => ({ ...step(), hiddenWords: hiddenWordsOf(world) });
  }
}

/** Every planted word that search must not find: those a record hides, and all those of a file that is no session. */
function hiddenWordsOf(world: World): string[] {
  return world.files.flatMap((file) =>
    file.records.flatMap((record) => [
      ...record.hiddenWords,
      ...(expectedSession(file) ? [] : record.words.map(({ word }) => word)),
    ]),
  );
}

function addSession(world: World): string {
  const { rng } = world;
  const cwd = rng.chance(0.15) ? noCwd(rng) : newCwd(world);
  const kinds: RecordKind[] = [
    ...Array.from({ length: rng.int(3) }, () => rng.pick(NON_PROMPT_KINDS)),
    "prompt",
    ...Array.from({ length: rng.int(7) }, () =>
      rng.weighted(BODY_KIND_WEIGHTS),
    ),
  ];
  const file = newFile(world, { cwd, kinds, session: true });
  return `add session ${file.id} with cwd ${JSON.stringify(cwd)}`;
}

function addFileWithoutPrompt(world: World): string {
  const { rng } = world;
  const cwd = rng.chance(0.2) ? noCwd(rng) : newCwd(world);
  const kinds = Array.from({ length: 1 + rng.int(5) }, () =>
    rng.pick(NON_PROMPT_KINDS),
  );
  const file = newFile(world, { cwd, kinds, session: true });
  return `add file ${file.id} with no user text`;
}

function addFileWithoutSession(world: World): string {
  const { rng } = world;
  const cwd = newCwd(world);
  const kinds: RecordKind[] = [
    ...Array.from({ length: rng.int(2) }, () => rng.pick(NON_PROMPT_KINDS)),
    "prompt",
    ...Array.from({ length: rng.int(5) }, () =>
      rng.weighted(BODY_KIND_WEIGHTS),
    ),
  ];
  const file = newFile(world, { cwd, kinds, session: false });
  return `add file ${file.id} with no session record`;
}

/** A subagent run, filed under the directory named after a session file. */
function addNestedFile(world: World): string | null {
  const { rng } = world;
  const parents = world.files.filter((file) => !file.nested);
  if (parents.length === 0) return null;
  const parent = rng.pick(parents);

  const id = newUuid(world);
  const dir = join(dirname(parent.path), basename(parent.path, ".jsonl"));
  const kinds: RecordKind[] = [
    "prompt",
    ...Array.from({ length: rng.int(5) }, () =>
      rng.weighted(BODY_KIND_WEIGHTS),
    ),
  ];
  const file: FileSpec = {
    path: join(dir, `0-Explore_${id}.jsonl`),
    id,
    nested: true,
    records: [
      ...headRecords(world, {
        id,
        cwd: world.cwds.length > 0 ? rng.pick(world.cwds) : undefined,
        session: true,
        parentSession: parent.id,
      }),
      ...kinds.map((kind) => buildRecord(world, kind)),
    ],
  };
  mkdirSync(dir, { recursive: true });
  writeFileSync(file.path, renderRecords(file.records));
  world.files.push(file);
  return `add subagent run ${id} under ${parent.id}`;
}

function appendRecords(world: World): string | null {
  const { rng } = world;
  if (world.files.length === 0) return null;
  const index = rng.int(world.files.length);
  const file = fileAt(world, index);
  const records = Array.from({ length: 1 + rng.int(4) }, () =>
    buildRecord(world, rng.weighted(APPEND_KIND_WEIGHTS)),
  );
  appendFileSync(file.path, renderRecords(records));
  world.files[index] = { ...file, records: [...file.records, ...records] };
  return `append ${records.length} records to ${file.id}`;
}

function deleteFile(world: World): string | null {
  if (world.files.length === 0) return null;
  const index = world.rng.int(world.files.length);
  const file = fileAt(world, index);
  unlinkSync(file.path);
  world.files.splice(index, 1);
  return `delete ${file.id}`;
}

/** Replaces the first user text with other text of the same encoded length, so the file keeps its size. */
function rewriteSameSize(world: World): string | null {
  const { rng } = world;
  const candidates = world.files.flatMap((file, index) =>
    file.records.some((record) => promptOf(record) !== null) ? [index] : [],
  );
  if (candidates.length === 0) return null;
  const index = rng.pick(candidates);
  const file = fileAt(world, index);
  const promptIndex = file.records.findIndex(
    (record) => promptOf(record) !== null,
  );
  const prompt = file.records[promptIndex];
  if (!prompt || !isUserSpec(prompt)) return null;

  const size = renderedSize(file.records);
  const withLetters = (length: number): readonly RecordSpec[] =>
    file.records.map((record, i) =>
      i === promptIndex ? withPromptText(prompt, rng.letters(length)) : record,
    );
  // Each letter is one byte, so the size is linear in the length.
  const length = 1 + size - renderedSize(withLetters(1));
  if (length < 1) return null;
  const records = withLetters(length);
  if (renderRecords(records) === renderRecords(file.records)) return null;

  writeFileSync(file.path, renderRecords(records));
  world.files[index] = { ...file, records };
  return `rewrite ${file.id} keeping its size of ${size} bytes`;
}

function fileAt(world: World, index: number): FileSpec {
  const file = world.files[index];
  if (!file) throw new Error(`no file at ${index}`);
  return file;
}

/** A session's `cwd` when it has none: absent, or empty. */
function noCwd(rng: Rng): string | undefined {
  return rng.chance(0.5) ? "" : undefined;
}

/** A working directory, sometimes one already in use, sometimes under the imported `HOME`. */
function newCwd(world: World): string {
  const { rng } = world;
  if (world.cwds.length > 0 && rng.chance(0.3)) return rng.pick(world.cwds);
  const n = world.cwds.length;
  const cwd = rng.pick([
    `/srv/project${n}`,
    `${HOME}/code/project${n}`,
    `${HOME}/code/under_score%${n}`,
    `/srv/naïve café ✓${n}`,
    `/srv/quo"te\\back${n}`,
    `/srv/nul\u0000${n}`,
  ]);
  world.cwds.push(cwd);
  return cwd;
}

/** How omp names a project's directory: every character outside [A-Za-z0-9] becomes `-`. */
function folderOf(cwd: string | undefined): string {
  return cwd ? cwd.replace(/[^A-Za-z0-9]/g, "-") : NO_CWD_FOLDER;
}

interface NewFile {
  /** The `cwd` of the session record, and the project directory the file goes in. */
  readonly cwd: string | undefined;
  readonly kinds: readonly RecordKind[];
  /** Whether the file has a session record. */
  readonly session: boolean;
}

function newFile(world: World, { cwd, kinds, session }: NewFile): FileSpec {
  const id = newUuid(world);
  const stamp = newTimestamp(world.rng).replace(/[:.]/g, "-");
  const file: FileSpec = {
    path: join(world.sessionsDir, folderOf(cwd), `${stamp}_${id}.jsonl`),
    id,
    nested: false,
    records: [
      ...headRecords(world, { id, cwd, session, parentSession: undefined }),
      ...kinds.map((kind) => buildRecord(world, kind)),
    ],
  };
  mkdirSync(dirname(file.path), { recursive: true });
  writeFileSync(file.path, renderRecords(file.records));
  world.files.push(file);
  return file;
}

interface Head {
  readonly id: string;
  readonly cwd: string | undefined;
  readonly session: boolean;
  readonly parentSession: string | undefined;
}

/** The records a file opens with: sometimes a `title`, then, if it has one, the `session` record. */
function headRecords(world: World, head: Head): RecordSpec[] {
  const { rng } = world;
  const title = rng.chance(0.5) ? [titleRecord(world)] : [];
  if (!head.session) return title;

  const hidden = newPlanter(world, rng.chance(0.3));
  const note = hidden.plant(phrase(rng), "tool");
  return [
    ...title,
    {
      type: "session",
      id: head.id,
      cwd: head.cwd,
      parentSession: head.parentSession,
      note,
      timestamp: rng.chance(0.95) ? newTimestamp(rng) : undefined,
      words: [],
      hiddenWords: wordsOf(hidden),
    },
  ];
}

function titleRecord(world: World): TitleSpec {
  const { rng } = world;
  const hidden = newPlanter(world, rng.chance(0.4));
  const title = rng.chance(0.1) ? "" : hidden.plant(phrase(rng), "tool");
  return {
    type: "title",
    title,
    timestamp: undefined,
    words: [],
    hiddenWords: wordsOf(hidden),
  };
}

function wordsOf(planter: Planter): string[] {
  return planter.planted.map(({ word }) => word);
}

function phrase(rng: Rng): string {
  return Array.from({ length: 1 + rng.int(4) }, () => rng.pick(PHRASES)).join(
    " ",
  );
}

function buildRecord(world: World, kind: RecordKind): RecordSpec {
  const { rng } = world;
  const visible = newPlanter(world, rng.chance(0.35));
  const hidden = newPlanter(world, rng.chance(0.5));
  const timestamp = rng.chance(0.9) ? newTimestamp(rng) : undefined;
  // Read once the content is built, when the planters hold what they planted.
  const common = (): RecordBase => ({
    timestamp,
    words: visible.planted,
    hiddenWords: wordsOf(hidden),
  });

  switch (kind) {
    case "prompt": {
      const content = promptContent(rng, visible);
      return { type: "message", role: "user", content, ...common() };
    }
    case "blank": {
      const content = blankContent(rng);
      return { type: "message", role: "user", content, ...common() };
    }
    case "reply": {
      const content = rng.chance(0.2)
        ? visible.plant(phrase(rng), "assistant")
        : Array.from({ length: 1 + rng.int(4) }, () =>
            assistantBlock(rng, visible, hidden),
          );
      return message("assistant", { content }, common());
    }
    case "thinking": {
      const content = Array.from({ length: 1 + rng.int(2) }, () =>
        thinkingBlock(rng, hidden),
      );
      return message("assistant", { content }, common());
    }
    case "results": {
      const body = {
        toolCallId: `call_${rng.hex(8)}`,
        toolName: rng.chance(0.8) ? rng.pick(TOOL_NAMES) : undefined,
        content: resultContent(rng, visible),
        isError: rng.chance(0.2),
      };
      return message("toolResult", body, common());
    }
    case "bash": {
      const body = {
        command: visible.plant(phrase(rng), "tool"),
        output: rng.chance(0.8)
          ? `${visible.plant(phrase(rng), "tool", "\n")}\n`
          : undefined,
        exitCode: rng.int(2),
      };
      return message("bashExecution", body, common());
    }
    case "developer": {
      const content = [
        { type: "text", text: hidden.plant(phrase(rng), "tool") },
      ];
      return message("developer", { content }, common());
    }
    case "custom": {
      const fields = rng.chance(0.5)
        ? {
            customType: "reminder",
            data: { reminder: hidden.plant(phrase(rng), "tool") },
          }
        : {
            customType: "notice",
            content: hidden.plant(phrase(rng), "tool"),
          };
      return {
        type: rng.chance(0.5) ? "custom" : "custom_message",
        fields,
        ...common(),
      };
    }
    case "model_change":
      return {
        type: "model_change",
        fields: { model: hidden.plant("anthropic/claude", "tool", "-") },
        ...common(),
      };
    case "title":
      return {
        type: "title",
        title: hidden.plant(phrase(rng), "tool"),
        ...common(),
        timestamp: undefined,
      };
  }
}

function message(
  role: MessageSpec["role"],
  body: Readonly<Record<string, unknown>>,
  common: RecordBase,
): MessageSpec {
  return { type: "message", role, body, ...common };
}

function promptContent(rng: Rng, planter: Planter): UserSpec["content"] {
  const role = "user";
  if (rng.chance(0.4)) return planter.plant(phrase(rng), role);
  return [
    ...(rng.chance(0.3) ? [{ type: "text" as const, text: "  \n " }] : []),
    ...(rng.chance(0.2) ? [{ type: "image" as const }] : []),
    { type: "text", text: planter.plant(phrase(rng), role) },
    ...(rng.chance(0.3)
      ? [{ type: "text" as const, text: planter.plant(phrase(rng), role) }]
      : []),
  ];
}

/** User content with no text. */
function blankContent(rng: Rng): UserSpec["content"] {
  return rng.pick<() => UserSpec["content"]>([
    () => rng.pick(["", " ", "\n\t "]),
    () => [{ type: "text", text: rng.pick([" ", "\n", " \t\n "]) }],
    () => [{ type: "image" }],
    () => [],
  ])();
}

function assistantBlock(
  rng: Rng,
  visible: Planter,
  hidden: Planter,
): Record<string, unknown> {
  return rng.pick<() => Record<string, unknown>>([
    () => ({ type: "text", text: visible.plant(phrase(rng), "assistant") }),
    () => toolCallBlock(rng, visible),
    () => thinkingBlock(rng, hidden),
  ])();
}

function thinkingBlock(rng: Rng, hidden: Planter): Record<string, unknown> {
  return { type: "thinking", thinking: hidden.plant(phrase(rng), "tool") };
}

function toolCallBlock(rng: Rng, planter: Planter): Record<string, unknown> {
  const args = rng.pick<() => unknown>([
    () => undefined,
    () => null,
    () => ({}),
    () => ({
      command: planter.plant(phrase(rng), "tool"),
      path: "/a/b/c.ts",
      flag: rng.chance(0.5),
      count: rng.int(100),
    }),
    () => ({
      nested: { list: [planter.plant(phrase(rng), "tool"), 1, null] },
    }),
  ])();
  return {
    type: "toolCall",
    id: `call_${rng.hex(8)}`,
    name: rng.chance(0.8) ? rng.pick(TOOL_NAMES) : undefined,
    arguments: args,
  };
}

function resultContent(rng: Rng, planter: Planter): unknown {
  return rng.pick<() => unknown>([
    () => planter.plant(phrase(rng), "tool"),
    () =>
      Array.from({ length: 1 + rng.int(3) }, () =>
        rng.chance(0.7)
          ? { type: "text", text: planter.plant(phrase(rng), "tool") }
          : { type: "image" },
      ),
    () => [],
    () => undefined,
  ])();
}

function renderRecord(record: RecordSpec): string {
  switch (record.type) {
    case "title":
      return JSON.stringify({
        type: "title",
        v: 1,
        title: record.title,
        updatedAt: TITLE_UPDATED_AT,
      });
    case "session":
      return JSON.stringify({
        type: "session",
        version: 3,
        id: record.id,
        timestamp: record.timestamp,
        cwd: record.cwd,
        parentSession: record.parentSession,
        note: record.note,
      });
    case "message":
      return JSON.stringify({
        type: "message",
        timestamp: record.timestamp,
        message: isUserSpec(record)
          ? { role: "user", content: record.content }
          : { role: record.role, ...record.body },
      });
    case "model_change":
    case "custom":
    case "custom_message":
      return JSON.stringify({
        type: record.type,
        ...record.fields,
        timestamp: record.timestamp,
      });
  }
}

function renderRecords(records: readonly RecordSpec[]): string {
  return records.map((record) => `${renderRecord(record)}\n`).join("");
}

function renderedSize(records: readonly RecordSpec[]): number {
  return Buffer.byteLength(renderRecords(records));
}

function isUserSpec(record: RecordSpec): record is UserSpec {
  return record.type === "message" && record.role === "user";
}

/** The text a record offers as the first message: a user message's non-blank text, on one line. */
function promptOf(record: RecordSpec): string | null {
  if (!isUserSpec(record)) return null;
  const text =
    typeof record.content === "string"
      ? record.content
      : record.content
          .flatMap((block) =>
            block.type === "text" && block.text !== "" ? [block.text] : [],
          )
          .join("\n");
  return text.trim() === "" ? null : text.trim().replace(/\n/g, " ");
}

/** The record with its first non-blank text replaced; a word that was in that text is gone. */
function withPromptText(record: UserSpec, text: string): UserSpec {
  const next = { ...record, content: replacePromptText(record.content, text) };
  const line = renderRecord(next);
  return {
    ...next,
    words: record.words.filter(({ word }) => line.includes(word)),
  };
}

function replacePromptText(
  content: UserSpec["content"],
  text: string,
): UserSpec["content"] {
  if (typeof content === "string") return text;
  const index = content.findIndex(
    (block) => block.type === "text" && block.text.trim() !== "",
  );
  return content.map((block, i) =>
    i === index ? { type: "text", text } : block,
  );
}

/**
 * The session discovery should return for `file`: its first `session` record
 * names it, its first user text is the first message, and a `title` counts
 * only as the first record.
 */
function expectedSession(file: FileSpec): SessionSummary | null {
  const session = file.records.find((record) => record.type === "session");
  const firstMessage = file.records.flatMap((record) => {
    const prompt = promptOf(record);
    return prompt === null ? [] : [prompt];
  })[0];
  if (file.nested || !session || firstMessage === undefined) return null;

  const first = file.records[0];
  const cwd = session.cwd ?? "";
  return {
    id: session.id,
    source: "omp",
    projectDir: tildify(cwd || dirname(file.path)),
    cwd,
    title: first?.type === "title" ? first.title : "",
    firstMessage,
    startedAt: session.timestamp ?? "",
    lastActiveAt:
      file.records.findLast((record) => record.timestamp)?.timestamp ?? "",
    backingRef: file.path,
    skillEval: false,
  };
}
