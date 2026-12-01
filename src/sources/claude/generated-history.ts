import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { SearchMatchRole } from "../../domain/search";
import type { SessionSummary } from "../../domain/session";
import { HOME, tildify } from "../../shared/paths";

/**
 * A seeded generator of Claude Code projects directories for tests.
 *
 * Each step changes a temporary projects directory and returns what session
 * discovery and search should now give. The expectations come from the
 * records this module wrote, never from the Claude source.
 */

/** A word planted in one string of a record, and the role search gives it. */
export interface PlantedWord {
  readonly word: string;
  readonly role: Extract<SearchMatchRole, "user" | "assistant" | "tool">;
  readonly session: SessionSummary;
}

/** What discovery and search should give once a step has been applied. */
export interface HistoryState {
  readonly description: string;
  /** The sessions discovery should return, sorted by `backingRef`. */
  readonly sessions: SessionSummary[];
  /** Words of the discovered sessions; searching one returns only its session. */
  readonly words: readonly PlantedWord[];
}

export interface ClaudeHistory {
  readonly projectsDir: string;
  /** Each step applies one change to `projectsDir` and returns the state it leaves. */
  readonly steps: Generator<() => HistoryState, void, void>;
  /** Removes the temporary directory. */
  dispose(): void;
}

const DEFAULT_STEP_COUNT = 30;

/** The directory a session without `cwd` is filed under: `<root>/a-b`, never `<root>/a`. */
const HYPHENATED_DIR = "a-b";
const SPLIT_DIR = join("a", "b");

/** Rough shares of each kind of change; kinds that do not apply are skipped. */
const STEP_WEIGHTS = {
  addSession: 4,
  appendRecords: 3,
  deleteFile: 2,
  rewriteSameSize: 2,
  addFileWithoutPrompt: 2,
  addSessionWithoutCwd: 3,
  toggleProjectDir: 2,
} as const;

type StepKind = keyof typeof STEP_WEIGHTS;

type WordRole = PlantedWord["role"];

interface SubBlockSpec {
  readonly type: "text" | "image" | "tool_reference";
  readonly text: string | undefined;
}

type BlockSpec =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "tool_use";
      readonly name: string | undefined;
      readonly input: unknown;
    }
  | {
      readonly type: "tool_result";
      readonly content: string | readonly SubBlockSpec[] | undefined;
    };

interface RecordSpec {
  readonly type: "user" | "assistant";
  readonly isMeta: boolean;
  readonly sessionId: string | undefined;
  readonly cwd: string | undefined;
  readonly timestamp: string | undefined;
  readonly content: string | readonly BlockSpec[];
  /** Writes `/` as `\/`, which JSON allows and `JSON.stringify` never emits. */
  readonly escapeSlashes: boolean;
  readonly words: readonly { word: string; role: WordRole }[];
}

interface FileSpec {
  readonly path: string;
  readonly id: string;
  /** The working directory the file's records may carry; none for a session without `cwd`. */
  readonly cwd: string | undefined;
  readonly records: readonly RecordSpec[];
}

type RecordKind = "prompt" | "blank" | "meta" | "results" | "reply";

const NON_PROMPT_KINDS: readonly RecordKind[] = [
  "blank",
  "meta",
  "results",
  "reply",
];

/** Kinds a file may open with: its first record is always a user record. */
const USER_NON_PROMPT_KINDS: readonly RecordKind[] = [
  "blank",
  "meta",
  "results",
];

const KIND_WEIGHTS: readonly (readonly [RecordKind, number])[] = [
  ["reply", 40],
  ["prompt", 25],
  ["results", 15],
  ["blank", 10],
  ["meta", 10],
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
  "../relative/path.ts",
  "  padded  ",
  "delta echo foxtrot golf",
];

const TOOL_NAMES = ["Bash", "Read", "Edit", "Grep", "mcp__server__tool"];

class Rng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  /** mulberry32: a float in [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  }

  int(bound: number): number {
    return Math.floor(this.next() * bound);
  }

  chance(probability: number): boolean {
    return this.next() < probability;
  }

  pick<T>(items: readonly T[]): T {
    const item = items[this.int(items.length)];
    if (item === undefined) throw new Error("pick from an empty list");
    return item;
  }

  weighted<T>(items: readonly (readonly [T, number])[]): T {
    const total = items.reduce((sum, [, weight]) => sum + weight, 0);
    let roll = this.next() * total;
    for (const [item, weight] of items) {
      roll -= weight;
      if (roll < 0) return item;
    }
    return this.pick(items)[0];
  }

  letters(length: number): string {
    return Array.from({ length }, () =>
      String.fromCharCode(97 + this.int(26)),
    ).join("");
  }

  hex(length: number): string {
    return Array.from({ length }, () => this.int(16).toString(16)).join("");
  }
}

interface World {
  readonly rng: Rng;
  readonly root: string;
  readonly projectsDir: string;
  readonly files: FileSpec[];
  /** Whether `<root>/a-b` exists. */
  hyphenatedDirExists: boolean;
  readonly usedIds: Set<string>;
  readonly usedWords: Set<string>;
  nextCwd: number;
}

/** Plants at most one word in the strings of the record being built. */
interface Planter {
  /** Returns `text`, with the word attached if this call is where it goes. */
  plant(text: string, role: WordRole, separator?: string): string;
  readonly planted: { word: string; role: WordRole }[];
}

interface BuildContext {
  readonly planter: Planter;
  /** A `tool_result` without `content` makes search drop its record (claude-sessions-r4wb). */
  readonly allowMissingResultContent: boolean;
}

/**
 * Creates a temporary projects directory and a seeded sequence of changes to it.
 * The caller must `dispose()` it.
 */
export function claudeHistory(
  seed: number,
  stepCount = DEFAULT_STEP_COUNT,
): ClaudeHistory {
  const root = mkdtempSync(join(tmpdir(), "claude-history-"));
  try {
    assertRootDecodes(root);
    const projectsDir = join(root, "projects");
    mkdirSync(projectsDir);
    const world: World = {
      rng: new Rng(seed),
      root,
      projectsDir,
      files: [],
      hyphenatedDirExists: false,
      usedIds: new Set(),
      usedWords: new Set(),
      nextCwd: 0,
    };
    return {
      projectsDir,
      steps: stepsOf(world, stepCount),
      dispose: () => rmSync(root, { recursive: true, force: true }),
    };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

function* stepsOf(
  world: World,
  stepCount: number,
): Generator<() => HistoryState, void, void> {
  for (let index = 0; index < stepCount; index++) {
    yield () => applyStep(world, index === 0);
  }
}

function applyStep(world: World, first: boolean): HistoryState {
  const description = first ? addSession(world) : applyRandomChange(world);
  const sessions = world.files
    .flatMap((file) => {
      const session = expectedSession(world, file);
      return session ? [{ file, session }] : [];
    })
    .sort((a, b) => (a.session.backingRef < b.session.backingRef ? -1 : 1));
  return {
    description,
    sessions: sessions.map(({ session }) => session),
    words: sessions.flatMap(({ file, session }) =>
      file.records.flatMap((record) =>
        record.words.map(({ word, role }) => ({ word, role, session })),
      ),
    ),
  };
}

function applyRandomChange(world: World): string {
  const kinds = new Map<StepKind, number>(
    Object.entries(STEP_WEIGHTS) as [StepKind, number][],
  );
  while (kinds.size > 0) {
    const kind = world.rng.weighted([...kinds]);
    const description = STEP_RUNNERS[kind](world);
    if (description !== null) return description;
    kinds.delete(kind);
  }
  throw new Error("no change applies");
}

const STEP_RUNNERS: Record<StepKind, (world: World) => string | null> = {
  addSession,
  appendRecords,
  deleteFile,
  rewriteSameSize,
  addFileWithoutPrompt,
  addSessionWithoutCwd,
  toggleProjectDir,
};

function addSession(world: World): string {
  const { rng } = world;
  const cwd = newCwd(world);
  const leading = Array.from({ length: rng.int(3) }, () =>
    rng.pick(USER_NON_PROMPT_KINDS),
  );
  const kinds: RecordKind[] = [
    ...leading,
    "prompt",
    ...Array.from({ length: rng.int(7) }, () => rng.weighted(KIND_WEIGHTS)),
  ];
  const file = newFile(world, cwd, encodeFolderName(cwd), kinds);
  return `add session ${file.id} with cwd ${cwd}`;
}

function addSessionWithoutCwd(world: World): string {
  const { rng } = world;
  const kinds: RecordKind[] = [
    ...Array.from({ length: rng.int(2) }, () =>
      rng.pick(USER_NON_PROMPT_KINDS),
    ),
    "prompt",
    ...Array.from({ length: rng.int(7) }, () => rng.weighted(KIND_WEIGHTS)),
  ];
  const file = newFile(world, undefined, noCwdFolderName(world), kinds);
  return `add session ${file.id} without cwd`;
}

function addFileWithoutPrompt(world: World): string {
  const { rng } = world;
  const withCwd = rng.chance(0.5);
  const cwd = withCwd ? newCwd(world) : undefined;
  const folder = cwd ? encodeFolderName(cwd) : noCwdFolderName(world);
  const kinds: RecordKind[] = [
    rng.pick(USER_NON_PROMPT_KINDS),
    ...Array.from({ length: rng.int(5) }, () => rng.pick(NON_PROMPT_KINDS)),
  ];
  const file = newFile(world, cwd, folder, kinds);
  return `add file ${file.id} with no prompt`;
}

function appendRecords(world: World): string | null {
  const { rng } = world;
  if (world.files.length === 0) return null;
  const index = rng.int(world.files.length);
  const file = fileAt(world, index);
  const records = Array.from({ length: 1 + rng.int(4) }, () =>
    buildRecord(world, file, rng.weighted(KIND_WEIGHTS), false),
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

/** Replaces the first prompt with other text of the same encoded length, so the file keeps its size. */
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
  if (!prompt) return null;

  const size = renderedSize(file.records);
  const withLetters = (length: number): readonly RecordSpec[] =>
    file.records.map((record, i) =>
      i === promptIndex ? withPromptText(record, rng.letters(length)) : record,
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

function toggleProjectDir(world: World): string {
  const dir = join(world.root, HYPHENATED_DIR);
  if (world.hyphenatedDirExists) {
    rmdirSync(dir);
  } else {
    mkdirSync(dir);
  }
  world.hyphenatedDirExists = !world.hyphenatedDirExists;
  return `${world.hyphenatedDirExists ? "create" : "remove"} ${dir}`;
}

function fileAt(world: World, index: number): FileSpec {
  const file = world.files[index];
  if (!file) throw new Error(`no file at ${index}`);
  return file;
}

function newCwd(world: World): string {
  const n = world.nextCwd++;
  return world.rng.chance(0.5)
    ? `/srv/project${n}`
    : `${HOME}/code/project${n}`;
}

function newFile(
  world: World,
  cwd: string | undefined,
  folder: string,
  kinds: readonly RecordKind[],
): FileSpec {
  const id = newUuid(world);
  const base = {
    path: join(world.projectsDir, folder, `${id}.jsonl`),
    id,
    cwd,
  };
  const records: RecordSpec[] = [];
  for (const [index, kind] of kinds.entries()) {
    // The first record always names the session and its working directory.
    records.push(buildRecord(world, base, kind, index === 0));
  }
  const file = { ...base, records };
  mkdirSync(join(world.projectsDir, folder), { recursive: true });
  writeFileSync(file.path, renderRecords(records));
  world.files.push(file);
  return file;
}

function newUuid(world: World): string {
  const { rng } = world;
  while (true) {
    const id = [8, 4, 4, 4, 12].map((length) => rng.hex(length)).join("-");
    if (!world.usedIds.has(id)) {
      world.usedIds.add(id);
      return id;
    }
  }
}

function newWord(world: World): string {
  while (true) {
    const word = world.rng.letters(12);
    if (!world.usedWords.has(word)) {
      world.usedWords.add(word);
      return word;
    }
  }
}

function newTimestamp(rng: Rng): string {
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  return `2026-${pad(1 + rng.int(12))}-${pad(1 + rng.int(28))}T${pad(rng.int(24))}:${pad(rng.int(60))}:${pad(rng.int(60))}.${pad(rng.int(1000), 3)}Z`;
}

function buildRecord(
  world: World,
  file: Pick<FileSpec, "id" | "cwd">,
  kind: RecordKind,
  firstInFile: boolean,
): RecordSpec {
  const { rng } = world;
  const type = kind === "reply" ? "assistant" : "user";
  const isMeta = kind === "meta";
  // Meta records are never searched, so they hold no word.
  const wantWord = !isMeta && rng.chance(0.35);
  const planter = newPlanter(world, wantWord);
  const context: BuildContext = {
    planter,
    allowMissingResultContent: !wantWord,
  };
  const content = buildContent(rng, kind, context);
  return {
    type,
    isMeta,
    sessionId:
      type === "user" && (firstInFile || rng.chance(0.85))
        ? file.id
        : undefined,
    cwd: type === "user" ? recordCwd(rng, file.cwd, firstInFile) : undefined,
    timestamp: rng.chance(0.9) ? newTimestamp(rng) : undefined,
    content,
    escapeSlashes: rng.chance(0.3),
    words: planter.planted,
  };
}

function recordCwd(
  rng: Rng,
  cwd: string | undefined,
  firstInFile: boolean,
): string | undefined {
  if (cwd === undefined) return rng.chance(0.3) ? "" : undefined;
  if (firstInFile) return cwd;
  if (rng.chance(0.4)) return undefined;
  return rng.chance(0.6) ? cwd : `${cwd}/sub${rng.int(10)}`;
}

function newPlanter(world: World, wanted: boolean): Planter {
  const planted: { word: string; role: WordRole }[] = [];
  return {
    planted,
    plant(text, role, separator = " ") {
      if (!wanted || planted.length > 0 || !world.rng.chance(0.4)) return text;
      const word = newWord(world);
      planted.push({ word, role });
      return `${text}${separator}${word}`;
    },
  };
}

function phrase(rng: Rng): string {
  return Array.from({ length: 1 + rng.int(4) }, () => rng.pick(PHRASES)).join(
    " ",
  );
}

function buildContent(
  rng: Rng,
  kind: RecordKind,
  context: BuildContext,
): string | readonly BlockSpec[] {
  const { planter } = context;
  switch (kind) {
    case "prompt":
    case "meta": {
      const role = "user";
      if (rng.chance(0.5)) return planter.plant(phrase(rng), role);
      return [
        ...(rng.chance(0.3) ? [{ type: "text" as const, text: "  \n " }] : []),
        { type: "text", text: planter.plant(phrase(rng), role) },
        ...(rng.chance(0.3)
          ? [{ type: "text" as const, text: planter.plant(phrase(rng), role) }]
          : []),
      ];
    }
    case "blank":
      return rng.chance(0.5)
        ? rng.pick(["", " ", "\n\t "])
        : [{ type: "text", text: rng.pick([" ", "\n", " \t\n "]) }];
    case "results":
      return Array.from({ length: 1 + rng.int(3) }, () =>
        toolResultBlock(rng, context),
      );
    case "reply": {
      if (rng.chance(0.3)) return planter.plant(phrase(rng), "assistant");
      return Array.from({ length: 1 + rng.int(4) }, () =>
        rng.chance(0.5)
          ? {
              type: "text" as const,
              text: planter.plant(phrase(rng), "assistant"),
            }
          : toolUseBlock(rng, context),
      );
    }
  }
}

function toolUseBlock(rng: Rng, context: BuildContext): BlockSpec {
  const { planter } = context;
  const name = rng.chance(0.8)
    ? planter.plant(rng.pick(TOOL_NAMES), "tool", "_")
    : undefined;
  const input = rng.pick([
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
  return { type: "tool_use", name, input };
}

function toolResultBlock(rng: Rng, context: BuildContext): BlockSpec {
  const { planter } = context;
  const variants: (() => BlockSpec)[] = [
    () => ({
      type: "tool_result",
      content: planter.plant(phrase(rng), "tool"),
    }),
    () => ({
      type: "tool_result",
      content: Array.from({ length: 1 + rng.int(3) }, () =>
        subBlock(rng, planter),
      ),
    }),
    () => ({ type: "tool_result", content: [] }),
  ];
  if (context.allowMissingResultContent) {
    variants.push(() => ({ type: "tool_result", content: undefined }));
  }
  return rng.pick(variants)();
}

function subBlock(rng: Rng, planter: Planter): SubBlockSpec {
  return rng.pick<() => SubBlockSpec>([
    () => ({ type: "text", text: planter.plant(phrase(rng), "tool") }),
    () => ({ type: "image", text: undefined }),
    () => ({ type: "tool_reference", text: undefined }),
  ])();
}

function renderRecord(record: RecordSpec): string {
  const line = JSON.stringify({
    type: record.type,
    isMeta: record.isMeta ? true : undefined,
    sessionId: record.sessionId,
    cwd: record.cwd,
    timestamp: record.timestamp,
    message: {
      role: record.type,
      content: record.content,
    },
  });
  return record.escapeSlashes ? line.replaceAll("/", "\\/") : line;
}

function renderRecords(records: readonly RecordSpec[]): string {
  return records.map((record) => `${renderRecord(record)}\n`).join("");
}

function renderedSize(records: readonly RecordSpec[]): number {
  return Buffer.byteLength(renderRecords(records));
}

/** The text a record offers as a prompt: the user's own non-blank text, on one line. */
function promptOf(record: RecordSpec): string | null {
  if (record.type !== "user" || record.isMeta) return null;
  const text =
    typeof record.content === "string"
      ? record.content
      : record.content
          .flatMap((block) => (block.type === "text" ? [block.text] : []))
          .join("\n");
  return text.trim() === "" ? null : text.replace(/\n/g, " ").trim();
}

/** The record with its first non-blank text replaced; a word that was in that text is gone. */
function withPromptText(record: RecordSpec, text: string): RecordSpec {
  const replaced = replacePromptText(record.content, text);
  const next = { ...record, content: replaced };
  const line = renderRecord(next);
  return {
    ...next,
    words: record.words.filter(({ word }) => line.includes(word)),
  };
}

function replacePromptText(
  content: string | readonly BlockSpec[],
  text: string,
): string | readonly BlockSpec[] {
  if (typeof content === "string") return text;
  const index = content.findIndex(
    (block) => block.type === "text" && block.text.trim() !== "",
  );
  return content.map((block, i) =>
    i === index ? { type: "text", text } : block,
  );
}

function expectedSession(world: World, file: FileSpec): SessionSummary | null {
  const userRecords = file.records.filter((record) => record.type === "user");
  const id = userRecords.find((record) => record.sessionId)?.sessionId;
  const firstMessage = file.records.flatMap((record) => {
    const prompt = promptOf(record);
    return prompt === null ? [] : [prompt];
  })[0];
  if (!id || firstMessage === undefined) return null;

  const cwd = userRecords.find((record) => record.cwd)?.cwd ?? "";
  const timestamps = file.records
    .flatMap((record) => (record.timestamp ? [record.timestamp] : []))
    .sort();
  return {
    id,
    source: "claude",
    projectDir: tildify(cwd || noCwdProjectDir(world)),
    cwd,
    title: "",
    firstMessage,
    startedAt: timestamps[0] ?? "",
    lastActiveAt: timestamps.at(-1) ?? "",
    backingRef: file.path,
    skillEval: false,
  };
}

/** Where a session without `cwd` says its project is: `<root>/a-b` while it exists, else `<root>/a/b`. */
function noCwdProjectDir(world: World): string {
  return join(
    world.root,
    world.hyphenatedDirExists ? HYPHENATED_DIR : SPLIT_DIR,
  );
}

function noCwdFolderName(world: World): string {
  return encodeFolderName(join(world.root, HYPHENATED_DIR));
}

/** How Claude Code names a project's folder: every character outside [A-Za-z0-9] becomes `-`. */
function encodeFolderName(path: string): string {
  return path.replace(/[^A-Za-z0-9]/g, "-");
}

/**
 * The decoder takes the longest run of parts that names an existing entry
 * at each level, so a folder name only decodes to `<root>` if nothing around
 * it competes with that.
 */
function assertRootDecodes(root: string): void {
  const decoded = decodeFolderName(encodeFolderName(root));
  if (decoded !== root) {
    throw new Error(`folder name of ${root} decodes to ${decoded}`);
  }
  const prefix = `${basename(root)}-`;
  const clash = readdirSync(dirname(root)).find((entry) =>
    entry.startsWith(prefix),
  );
  if (clash) {
    throw new Error(
      `${join(dirname(root), clash)} would shadow ${root} when decoding folder names`,
    );
  }
}

/** The path a folder name stands for, read the way Claude Code's encoding is meant to be. */
function decodeFolderName(name: string): string {
  const parts = name.replace(/^-/, "").split("-");
  let path = "/";
  let i = 0;
  while (i < parts.length) {
    const prefix = parts[i] === "" ? "." : "";
    if (prefix) i++;
    if (i >= parts.length) break;

    let consumed = 1;
    let segment = prefix + (parts[i] ?? "");
    for (let length = parts.length - i; length > 0; length--) {
      const candidate = prefix + parts.slice(i, i + length).join("-");
      if (existsSync(join(path, candidate))) {
        consumed = length;
        segment = candidate;
        break;
      }
    }
    path = join(path, segment);
    i += consumed;
  }
  return path;
}
