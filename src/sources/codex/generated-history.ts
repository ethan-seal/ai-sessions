import { appendFileSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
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
 * A seeded generator of Codex rollout directories for tests.
 *
 * Each step changes a temporary sessions directory and returns what session
 * discovery and search should now give. The expectations come from the
 * records this module wrote, never from the Codex source.
 */

/** What discovery and search should give, and the words search must not find. */
export interface CodexHistoryState extends HistoryState {
  /**
   * Words in strings search never reads, or in files that are not listed
   * sessions (no `session_meta` id, no user text, a name that is not
   * `rollout-*.jsonl`).
   */
  readonly hiddenWords: readonly string[];
}

export interface CodexHistory {
  readonly sessionsDir: string;
  /** A path where no state database exists, so discovery parses the rollout files. */
  readonly stateDb: string;
  /** Each step applies one change to `sessionsDir` and returns the state it leaves. */
  readonly steps: Generator<() => CodexHistoryState, void, void>;
  /** Removes the temporary directory. */
  dispose(): void;
}

const DEFAULT_STEP_COUNT = 30;

/** Rough shares of each kind of change, in the order they are drawn; kinds that do not apply are skipped. */
const STEP_RUNNERS: readonly (readonly [StepRunner<World>, number])[] = [
  [addSession, 4],
  [appendRecords, 3],
  [deleteFile, 2],
  [rewriteSameSize, 2],
  [addFileWithoutPrompt, 2],
  [addFileWithoutMetaId, 2],
  [addMisnamedFile, 2],
];

interface PlantedSpec {
  readonly word: string;
  readonly role: WordRole;
}

interface RecordBase {
  /** The record's own `timestamp` field. */
  readonly timestamp: string | undefined;
  /** Words search finds in this record. */
  readonly words: readonly PlantedSpec[];
  /** Words in strings of this record that search never reads. */
  readonly hiddenWords: readonly string[];
}

/** Message content: one string, or blocks of which `null` is one with no text. */
type Content = string | readonly (string | null)[];

/** A `session_meta` record. */
interface MetaSpec extends RecordBase {
  readonly kind: "meta";
  readonly id: string | undefined;
  readonly cwd: string | undefined;
  /** The `timestamp` inside the payload. */
  readonly metaTimestamp: string | undefined;
  /** A field Codex does not read. */
  readonly note: string;
}

/** A `response_item` user message; a `meta` one holds harness text, which is never shown. */
interface UserSpec extends RecordBase {
  readonly kind: "user";
  readonly meta: boolean;
  readonly content: Content;
}

/** An `event_msg` user message; a `meta` one is found by search, but is no first message. */
interface EventUserSpec extends RecordBase {
  readonly kind: "eventUser";
  readonly meta: boolean;
  readonly message: string;
}

interface AssistantSpec extends RecordBase {
  readonly kind: "assistant";
  readonly content: Content;
}

interface EventAgentSpec extends RecordBase {
  readonly kind: "eventAgent";
  readonly message: string;
}

interface CallSpec extends RecordBase {
  readonly kind: "call";
  readonly name: string | undefined;
  /** Codex reads it only as a string. */
  readonly args: unknown;
}

interface OutputSpec extends RecordBase {
  readonly kind: "output";
  /** Codex reads it only as a string. */
  readonly output: unknown;
}

/** A record that shows nothing: a `developer` message, `reasoning`, or a `turn_context`. */
interface HiddenSpec extends RecordBase {
  readonly kind: "developer" | "reasoning" | "context";
  readonly text: string;
}

type RecordSpec =
  | MetaSpec
  | UserSpec
  | EventUserSpec
  | AssistantSpec
  | EventAgentSpec
  | CallSpec
  | OutputSpec
  | HiddenSpec;

type PromptSpec = UserSpec | EventUserSpec;

interface FileSpec {
  readonly path: string;
  /** Names the file in step descriptions; the file's own session id may differ. */
  readonly id: string;
  /** Whether the file's name is `rollout-*.jsonl`, the only names Codex lists. */
  readonly rollout: boolean;
  readonly records: readonly RecordSpec[];
}

type RecordKind =
  | "prompt"
  | "eventPrompt"
  | "blank"
  | "reply"
  | "eventReply"
  | "call"
  | "output"
  | "reasoning"
  | "developer"
  | "context"
  | "metaUser"
  | "eventMetaUser"
  | "meta";

/** Kinds that hold no user text. */
const NON_PROMPT_KINDS: readonly RecordKind[] = [
  "blank",
  "reply",
  "eventReply",
  "call",
  "output",
  "reasoning",
  "developer",
  "context",
  "metaUser",
  "eventMetaUser",
];

const BODY_KIND_WEIGHTS: readonly (readonly [RecordKind, number])[] = [
  ["reply", 20],
  ["prompt", 12],
  ["eventPrompt", 6],
  ["call", 15],
  ["output", 15],
  ["eventReply", 6],
  ["blank", 6],
  ["reasoning", 6],
  ["developer", 5],
  ["context", 4],
  ["metaUser", 5],
  ["eventMetaUser", 4],
];

/** Appended records may also be another `session_meta`, whose id and cwd count only if the first had none. */
const APPEND_KIND_WEIGHTS: readonly (readonly [RecordKind, number])[] = [
  ...BODY_KIND_WEIGHTS,
  ["meta", 3],
];

/** How user text that is harness noise starts. */
const META_PREFIXES = [
  "<command-name>/clear</command-name>",
  "<command-message>clear</command-message>",
  "<environment_context>\n  <cwd>/srv</cwd>\n</environment_context>",
  "<turn_aborted>",
  "<local-command-stdout>ok</local-command-stdout>",
  "Caveat: The messages below were generated by the user while running local commands.",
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

const TOOL_NAMES = ["shell", "apply_patch", "update_plan", "mcp__server__tool"];

interface World extends HistoryWorld<FileSpec> {
  readonly sessionsDir: string;
  /** The working directories handed out so far. */
  readonly cwds: string[];
}

/**
 * Creates a temporary sessions directory and a seeded sequence of changes to it.
 * The caller must `dispose()` it.
 */
export function codexHistory(
  seed: number,
  stepCount = DEFAULT_STEP_COUNT,
): CodexHistory {
  const { world, steps, dispose } = generatedHistory<World, FileSpec>({
    rootPrefix: "codex-history-",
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
    stateDb: join(world.root, "state_5.sqlite"),
    steps: withHiddenWords(world, steps),
    dispose,
  };
}

function* withHiddenWords(
  world: World,
  steps: Generator<() => HistoryState, void, void>,
): Generator<() => CodexHistoryState, void, void> {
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
  const cwd = rng.chance(0.15) ? noString(rng) : newCwd(world);
  const kinds: RecordKind[] = [
    ...Array.from({ length: rng.int(3) }, () => rng.pick(NON_PROMPT_KINDS)),
    rng.pick(["prompt", "eventPrompt"]),
    ...Array.from({ length: rng.int(7) }, () =>
      rng.weighted(BODY_KIND_WEIGHTS),
    ),
  ];
  const file = newFile(world, {
    meta: { id: newUuid(world), cwd },
    kinds,
    rollout: true,
  });
  return `add session ${file.id} with cwd ${JSON.stringify(cwd)}`;
}

function addFileWithoutPrompt(world: World): string {
  const { rng } = world;
  const cwd = rng.chance(0.2) ? noString(rng) : newCwd(world);
  const kinds = Array.from({ length: 1 + rng.int(5) }, () =>
    rng.pick(NON_PROMPT_KINDS),
  );
  const file = newFile(world, {
    meta: { id: newUuid(world), cwd },
    kinds,
    rollout: true,
  });
  return `add file ${file.id} with no user text`;
}

/** A file whose `session_meta` has no id, or that has no `session_meta`. */
function addFileWithoutMetaId(world: World): string {
  const { rng } = world;
  const meta = rng.chance(0.3)
    ? null
    : { id: noString(rng), cwd: newCwd(world) };
  const file = newFile(world, {
    meta,
    kinds: promptKinds(rng, 5),
    rollout: true,
  });
  return `add file ${file.id} with no session id`;
}

/** A session in a file whose name is not `rollout-*.jsonl`. */
function addMisnamedFile(world: World): string {
  const file = newFile(world, {
    meta: { id: newUuid(world), cwd: newCwd(world) },
    kinds: promptKinds(world.rng, 5),
    rollout: false,
  });
  return `add misnamed file ${file.path}`;
}

/** A prompt among other kinds, in any order of the others. */
function promptKinds(rng: Rng, bodyLimit: number): RecordKind[] {
  return [
    ...Array.from({ length: rng.int(2) }, () => rng.pick(NON_PROMPT_KINDS)),
    rng.pick(["prompt", "eventPrompt"]),
    ...Array.from({ length: rng.int(bodyLimit) }, () =>
      rng.weighted(BODY_KIND_WEIGHTS),
    ),
  ];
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
  if (!prompt || !isPromptSpec(prompt)) return null;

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

/** A string field that is not there: absent, or empty. */
function noString(rng: Rng): string | undefined {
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

interface NewFile {
  /** The first `session_meta`'s id and `cwd`; null for a file with none. */
  readonly meta: { id: string | undefined; cwd: string | undefined } | null;
  readonly kinds: readonly RecordKind[];
  /** Whether the name is `rollout-*.jsonl`. */
  readonly rollout: boolean;
}

function newFile(world: World, { meta, kinds, rollout }: NewFile): FileSpec {
  const { rng } = world;
  const id = newUuid(world);
  const created = newTimestamp(rng);
  const [year, month, day] = created.slice(0, 10).split("-");
  const stamp = created.slice(0, 19).replace(/:/g, "-");
  const name = rollout
    ? `rollout-${stamp}-${id}.jsonl`
    : rng.pick([
        `session-${stamp}-${id}.jsonl`,
        `rollout-${stamp}-${id}.json`,
        `rollout-${stamp}-${id}.jsonl.bak`,
        `Rollout-${stamp}-${id}.jsonl`,
      ]);
  const file: FileSpec = {
    path: join(world.sessionsDir, `${year}`, `${month}`, `${day}`, name),
    id,
    rollout,
    records: [
      ...(meta ? [metaRecord(world, meta)] : []),
      ...kinds.map((kind) => buildRecord(world, kind)),
    ],
  };
  mkdirSync(dirname(file.path), { recursive: true });
  writeFileSync(file.path, renderRecords(file.records));
  world.files.push(file);
  return file;
}

function metaRecord(
  world: World,
  { id, cwd }: { id: string | undefined; cwd: string | undefined },
): MetaSpec {
  const { rng } = world;
  const hidden = newPlanter(world, rng.chance(0.3));
  const note = hidden.plant(phrase(rng), "tool");
  return {
    kind: "meta",
    id,
    cwd,
    note,
    timestamp: rng.chance(0.95) ? newTimestamp(rng) : undefined,
    metaTimestamp: rng.chance(0.9) ? newTimestamp(rng) : undefined,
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

function metaText(rng: Rng): string {
  return `${rng.pick(META_PREFIXES)} ${phrase(rng)}`;
}

function buildRecord(world: World, kind: RecordKind): RecordSpec {
  const { rng } = world;
  const visible = newPlanter(world, rng.chance(0.7));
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
      return { kind: "user", meta: false, content, ...common() };
    }
    case "eventPrompt": {
      const message = visible.plant(phrase(rng), "user");
      return { kind: "eventUser", meta: false, message, ...common() };
    }
    case "blank":
      return rng.chance(0.6)
        ? { kind: "user", meta: false, content: blankContent(rng), ...common() }
        : {
            kind: "eventUser",
            meta: false,
            message: rng.pick(["", " ", "\n\t "]),
            ...common(),
          };
    case "reply": {
      const content = rng.chance(0.3)
        ? visible.plant(phrase(rng), "assistant")
        : Array.from({ length: 1 + rng.int(3) }, () =>
            visible.plant(phrase(rng), "assistant"),
          );
      return { kind: "assistant", content, ...common() };
    }
    case "eventReply": {
      const message = visible.plant(phrase(rng), "assistant");
      return { kind: "eventAgent", message, ...common() };
    }
    case "call": {
      const args = callArguments(rng, visible, hidden);
      const name = rng.chance(0.8) ? rng.pick(TOOL_NAMES) : undefined;
      return { kind: "call", name, args, ...common() };
    }
    case "output": {
      const output = outputValue(rng, visible, hidden);
      return { kind: "output", output, ...common() };
    }
    case "reasoning":
      return {
        kind: "reasoning",
        text: hidden.plant(phrase(rng), "tool"),
        ...common(),
      };
    case "developer":
      return {
        kind: "developer",
        text: hidden.plant(phrase(rng), "tool"),
        ...common(),
      };
    case "context":
      return {
        kind: "context",
        text: hidden.plant(phrase(rng), "tool"),
        ...common(),
      };
    case "metaUser": {
      const content = [
        ...(rng.chance(0.3) ? [" "] : []),
        hidden.plant(metaText(rng), "tool"),
      ];
      return { kind: "user", meta: true, content, ...common() };
    }
    case "eventMetaUser": {
      const message = visible.plant(metaText(rng), "user");
      return { kind: "eventUser", meta: true, message, ...common() };
    }
    case "meta":
      return metaRecord(world, {
        id: rng.chance(0.7) ? newUuid(world) : noString(rng),
        cwd: rng.chance(0.7) ? newCwd(world) : noString(rng),
      });
  }
}

function promptContent(rng: Rng, planter: Planter): Content {
  const role = "user";
  if (rng.chance(0.4)) return planter.plant(phrase(rng), role);
  return [
    ...(rng.chance(0.3) ? ["  \n "] : []),
    ...(rng.chance(0.2) ? [null] : []),
    planter.plant(phrase(rng), role),
    ...(rng.chance(0.3) ? [planter.plant(phrase(rng), role)] : []),
  ];
}

/** User content with no text. */
function blankContent(rng: Rng): Content {
  return rng.pick<() => Content>([
    () => rng.pick(["", " ", "\n\t "]),
    () => [rng.pick([" ", "\n", " \t\n "])],
    () => [null],
    () => [],
  ])();
}

function callArguments(rng: Rng, visible: Planter, hidden: Planter): unknown {
  return rng.pick<() => unknown>([
    () => undefined,
    () => "",
    () => "{}",
    () =>
      JSON.stringify({
        command: ["bash", "-lc", visible.plant(phrase(rng), "tool")],
        workdir: "/a/b",
        timeout_ms: rng.int(1000),
      }),
    () =>
      JSON.stringify({
        nested: { list: [visible.plant(phrase(rng), "tool"), 1, null] },
      }),
    // Not a string, so Codex shows no arguments.
    () => ({ command: hidden.plant(phrase(rng), "tool") }),
  ])();
}

function outputValue(rng: Rng, visible: Planter, hidden: Planter): unknown {
  return rng.pick<() => unknown>([
    () => undefined,
    () => "",
    () => " \n",
    () => visible.plant(phrase(rng), "tool"),
    () => visible.plant(`  ${phrase(rng)}\n`, "tool", "\n"),
    () => JSON.stringify({ output: visible.plant(phrase(rng), "tool") }),
    // Not a string, so Codex shows no output.
    () => ({ content: hidden.plant(phrase(rng), "tool") }),
  ])();
}

function contentBlocks(content: Content, type: string): unknown {
  if (typeof content === "string") return content;
  return content.map((text) =>
    text === null
      ? { type: "input_image", image_url: "data:image/png;base64,AAAA" }
      : { type, text },
  );
}

function recordType(record: RecordSpec): string {
  switch (record.kind) {
    case "meta":
      return "session_meta";
    case "context":
      return "turn_context";
    case "eventUser":
    case "eventAgent":
      return "event_msg";
    default:
      return "response_item";
  }
}

function recordPayload(record: RecordSpec): Record<string, unknown> {
  switch (record.kind) {
    case "meta":
      return {
        id: record.id,
        timestamp: record.metaTimestamp,
        cwd: record.cwd,
        originator: "codex_cli_rs",
        instructions: record.note,
      };
    case "user":
      return {
        type: "message",
        role: "user",
        content: contentBlocks(record.content, "input_text"),
      };
    case "eventUser":
      return { type: "user_message", message: record.message, images: [] };
    case "assistant":
      return {
        type: "message",
        role: "assistant",
        content: contentBlocks(record.content, "output_text"),
      };
    case "eventAgent":
      return { type: "agent_message", message: record.message };
    case "call":
      return {
        type: "function_call",
        name: record.name,
        arguments: record.args,
        call_id: "call_1",
      };
    case "output":
      return {
        type: "function_call_output",
        call_id: "call_1",
        output: record.output,
      };
    case "developer":
      return {
        type: "message",
        role: "developer",
        content: [{ type: "input_text", text: record.text }],
      };
    case "reasoning":
      return {
        type: "reasoning",
        summary: [{ type: "summary_text", text: record.text }],
      };
    case "context":
      return { cwd: "/srv/turn-context", developer_instructions: record.text };
  }
}

function renderRecord(record: RecordSpec): string {
  return JSON.stringify({
    timestamp: record.timestamp,
    type: recordType(record),
    payload: recordPayload(record),
  });
}

function renderRecords(records: readonly RecordSpec[]): string {
  return records.map((record) => `${renderRecord(record)}\n`).join("");
}

function renderedSize(records: readonly RecordSpec[]): number {
  return Buffer.byteLength(renderRecords(records));
}

function isPromptSpec(record: RecordSpec): record is PromptSpec {
  return record.kind === "user" || record.kind === "eventUser";
}

function contentText(content: Content): string {
  return typeof content === "string"
    ? content
    : content.filter((text) => text !== null && text !== "").join("\n");
}

/** The text a record offers as the first message: a non-meta user message's non-blank text, on one line. */
function promptOf(record: RecordSpec): string | null {
  if (!isPromptSpec(record) || record.meta) return null;
  const text =
    record.kind === "user" ? contentText(record.content) : record.message;
  return text.trim() === "" ? null : text.trim().replace(/\n/g, " ");
}

/** The record with its first non-blank text replaced; a word that was in that text is gone. */
function withPromptText(record: PromptSpec, text: string): PromptSpec {
  const next: PromptSpec =
    record.kind === "eventUser"
      ? { ...record, message: text }
      : { ...record, content: replacePromptText(record.content, text) };
  const line = renderRecord(next);
  return {
    ...next,
    words: record.words.filter(({ word }) => line.includes(word)),
  };
}

function replacePromptText(content: Content, text: string): Content {
  if (typeof content === "string") return text;
  const index = content.findIndex(
    (block) => block !== null && block.trim() !== "",
  );
  return content.map((block, i) => (i === index ? text : block));
}

/**
 * The session discovery should return for `file`: the first non-empty
 * `session_meta` id names it, the first non-empty `cwd` is its directory,
 * its first user text that is not harness noise is the first message, and
 * its times are the earliest and latest of every timestamp in it.
 */
function expectedSession(file: FileSpec): SessionSummary | null {
  const metas = file.records.filter(
    (record): record is MetaSpec => record.kind === "meta",
  );
  const id = metas.map((meta) => meta.id).find(Boolean);
  const firstMessage = file.records.flatMap((record) => {
    const prompt = promptOf(record);
    return prompt === null ? [] : [prompt];
  })[0];
  if (!file.rollout || !id || firstMessage === undefined) return null;

  const cwd = metas.map((meta) => meta.cwd).find(Boolean) ?? "";
  const timestamps = [
    ...file.records.flatMap((record) =>
      record.timestamp ? [record.timestamp] : [],
    ),
    ...metas.flatMap((meta) =>
      meta.metaTimestamp ? [meta.metaTimestamp] : [],
    ),
  ].sort();
  return {
    id,
    source: "codex",
    projectDir: tildify(cwd || dirname(file.path)),
    cwd,
    title: "",
    firstMessage,
    startedAt: timestamps[0] ?? "",
    lastActiveAt: timestamps.at(-1) ?? "",
    backingRef: file.path,
    skillEval: false,
  };
}
