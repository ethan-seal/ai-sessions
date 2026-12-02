import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { from, type Seq } from "functools";
import type { ResumeTarget } from "../../domain/resume";
import type {
  ParsedSearchTerm,
  SearchMatchRole,
  SearchResult,
} from "../../domain/search";
import {
  buildPrefilter,
  matchesTerm,
  type TextPrefilter,
} from "../../domain/search";
import type { SessionSummary } from "../../domain/session";
import type { Transcript, TranscriptEntry } from "../../domain/transcript";
import { stampOf } from "../../shared/cache/cache-db";
import {
  type IndexedFile,
  indexCanAnswer,
  type MessageIndex,
  openMessageIndex,
} from "../../shared/cache/message-index";
import {
  type FileSummary,
  openSummaryStore,
  type SummaryStore,
} from "../../shared/cache/summary-store";
import {
  FILE_READ_CONCURRENCY,
  isDirectory,
  safeReaddir,
} from "../../shared/fs";
import {
  bufferLines,
  parseJsonLine,
  parseJsonlBytes,
  readFileBytes,
  readJsonlObjects,
  readLinesAt,
} from "../../shared/jsonl";
import { isMetaOrCommand, singleLine } from "../../shared/messages";
import { HOME, sourceCacheFile, tildify } from "../../shared/paths";
import type { SessionSource } from "../session-source";

const CLAUDE_DIR = join(HOME, ".claude", "projects");
const SKILL_EVAL_COMMAND = /-skill-[0-9a-f]{8}$/;

/** Sessions are summarised through a store, and searched through an index, in `cacheFile`, each opened when first needed. */
export function createClaudeSource(
  projectsDir: string,
  cacheFile: string,
): SessionSource {
  let store: SummaryStore | undefined;
  const summaries = (): SummaryStore => {
    store ??= openSummaryStore(cacheFile, parseClaudeFile, SUMMARY_VERSION);
    return store;
  };
  let index: MessageIndex | null | undefined;
  const messages = (): MessageIndex | null => {
    if (index === undefined) {
      index = openMessageIndex(cacheFile, MESSAGE_INDEX_VERSION, searchedText);
    }
    return index;
  };
  return {
    source: "claude",
    async discoverSessions() {
      return discoverClaudeSessions(projectsDir, summaries());
    },
    async search(term) {
      return searchClaudeSessions(projectsDir, term, summaries(), messages());
    },
    async loadTranscript(session) {
      return loadClaudeTranscript(session);
    },
    async getResumeTarget(session) {
      return getClaudeResumeTarget(session);
    },
  };
}

export const claudeSource: SessionSource = createClaudeSource(
  CLAUDE_DIR,
  sourceCacheFile("claude"),
);

interface TextBlock {
  type: "text";
  text: string;
}

interface ToolUseBlock {
  type: "tool_use";
  name: string;
  input: Record<string, unknown>;
}

interface ToolResultBlock {
  type: "tool_result";
  /** Absent when Claude Code wrote a result without output; records are cast unchecked. */
  content?: string | TextBlock[];
}

type ContentBlock = TextBlock | ToolUseBlock | ToolResultBlock;

interface JsonlRecord {
  type: "user" | "assistant" | "attachment";
  isMeta?: boolean;
  sessionId?: string;
  cwd?: string;
  entrypoint?: string;
  attachment?: { type?: string; names?: string[] };
  timestamp?: string;
  message?: {
    role: "user" | "assistant";
    content: string | ContentBlock[];
  };
}

export async function getClaudeJsonlPaths(
  projectsDir: string,
): Promise<string[]> {
  return from(await safeReaddir(projectsDir))
    .map((dir) => join(projectsDir, dir))
    .filter(isDirectory)
    .flatMap(async (dirPath) =>
      (await safeReaddir(dirPath))
        .filter((file) => file.endsWith(".jsonl") && !file.startsWith("agent-"))
        .map((file) => join(dirPath, file)),
    )
    .toArray();
}

export async function discoverClaudeSessions(
  projectsDir: string,
  store: SummaryStore,
): Promise<SessionSummary[]> {
  const listable = await isListable(projectsDir);
  const paths = await getClaudeJsonlPaths(projectsDir);
  // A directory that could not be listed says nothing about which files are gone.
  if (listable) store.prune(paths);
  return from(paths)
    .mapConcurrent((path) => store.summary(path), {
      limit: FILE_READ_CONCURRENCY,
    })
    .map(withProjectDir)
    .flatMap((parse) => (parse.kind === "session" ? [parse.session] : []))
    .toArray();
}

async function isListable(dir: string): Promise<boolean> {
  try {
    await readdir(dir);
    return true;
  } catch {
    return false;
  }
}

/**
 * Searches every session file for `term`. Through `index` (see
 * `message-index.ts` for the property and its three rules) each file is read
 * only at the lines the index offers; a file the index cannot vouch for, a
 * term it cannot answer, or no index at all, is scanned whole.
 */
export async function searchClaudeSessions(
  projectsDir: string,
  term: ParsedSearchTerm,
  store: SummaryStore,
  index: MessageIndex | null,
): Promise<SearchResult[]> {
  const mayMatch = buildPrefilter(term);
  const paths = await getClaudeJsonlPaths(projectsDir);
  const candidates = await indexedCandidates(index, projectsDir, paths, term);
  return from(paths)
    .mapConcurrent(
      (filePath) =>
        searchClaudeFile(
          filePath,
          term,
          mayMatch,
          store,
          candidates?.get(filePath),
        ),
      { limit: FILE_READ_CONCURRENCY },
    )
    .filter((result): result is SearchResult => result !== null)
    .toArray();
}

/** Each indexed file's candidates for `term`, after bringing the index up to date; null when the scan must do everything. */
async function indexedCandidates(
  index: MessageIndex | null,
  projectsDir: string,
  paths: readonly string[],
  term: ParsedSearchTerm,
): Promise<ReadonlyMap<string, IndexedFile> | null> {
  if (!index || !indexCanAnswer(term)) return null;
  // A directory that could not be listed says nothing about which files are gone.
  if (!(await isListable(projectsDir))) return null;
  await index.refresh(paths);
  return index.candidates(term);
}

/** A record of a session file that search matches, and the role of its match. */
interface Hit {
  record: JsonlRecord;
  matchRole: SearchMatchRole;
}

/**
 * The first matching record among `lines`, parsing only the lines that could
 * match. The prefilter reads a line's JSON, so it rejects a term written
 * escaped (`a\/b`) that the decoded text would accept: it stays in this pick.
 */
function firstMatch(
  lines: Seq<string>,
  term: ParsedSearchTerm,
  mayMatch: TextPrefilter,
): Promise<Hit | undefined> {
  return lines
    .filter(mayMatch)
    .map((line) => parseJsonLine(line, asClaudeRecord))
    .filter((record): record is JsonlRecord => record !== null)
    .map((record) => ({ record, matchRole: matchRoleInRecord(record, term) }))
    .filter((candidate): candidate is Hit => candidate.matchRole !== null)
    .find(() => true);
}

/** The result for a file's hit: the session's summary with the hit's preview, or null when the file has no session. */
async function searchResult(
  filePath: string,
  hit: Hit,
  store: SummaryStore,
): Promise<SearchResult | null> {
  // Only files with a match pay for the full parse that builds the summary.
  const parse = withProjectDir(await store.summary(filePath));
  if (parse.kind !== "session") return null;
  const { session } = parse;

  const extracted = extractSearchableText(hit.record);
  const matchedText = extracted ? singleLine(extracted.text) : "";
  return {
    session,
    matchRole: hit.matchRole,
    preview: matchedText,
    matchedText,
  };
}

/** The result for a file: its first matching record's, found from the file's candidate lines when the index vouches for them, else by scanning it. */
async function searchClaudeFile(
  filePath: string,
  term: ParsedSearchTerm,
  mayMatch: TextPrefilter,
  store: SummaryStore,
  indexed: IndexedFile | undefined,
): Promise<SearchResult | null> {
  const answer = indexed
    ? await hitFromIndex(filePath, indexed, term, mayMatch)
    : null;
  const hit = answer ? answer.hit : await scanForHit(filePath, term, mayMatch);
  return hit ? searchResult(filePath, hit, store) : null;
}

/**
 * The hit among a file's candidate lines, or null when the index cannot
 * vouch for the file (rule 3) or the file cannot be read, and the scan must
 * answer. Lines are read lazily, up to the first hit; the stat comes after
 * every line that was read, so rows that equal it describe the file as it
 * was read.
 */
async function hitFromIndex(
  filePath: string,
  indexed: IndexedFile,
  term: ParsedSearchTerm,
  mayMatch: TextPrefilter,
): Promise<{ hit: Hit | undefined } | null> {
  if (indexed.version !== MESSAGE_INDEX_VERSION) return null;
  let hit: Hit | undefined;
  try {
    hit = await firstMatch(
      readLinesAt(filePath, indexed.offsets),
      term,
      mayMatch,
    );
  } catch {
    // Unreadable, or a record the scan would throw on as well: the scan decides.
    return null;
  }
  const stamp = await stampOf(filePath);
  if (stamp?.size !== indexed.size || stamp.mtimeNs !== indexed.mtimeNs) {
    return null;
  }
  return { hit };
}

/** The first matching record in a file, parsing only the files and lines that could match. */
async function scanForHit(
  filePath: string,
  term: ParsedSearchTerm,
  mayMatch: TextPrefilter,
): Promise<Hit | undefined> {
  const bytes = await readFileBytes(filePath);
  // Latin1 keeps ASCII bytes as they are, so a whole file is checked without decoding UTF-8.
  if (!bytes || !mayMatch(bytes.toString("latin1"))) return undefined;
  return firstMatch(bufferLines(bytes), term, mayMatch);
}

export async function loadClaudeTranscript(
  session: SessionSummary,
): Promise<Transcript> {
  const records = await readClaudeRecords(session.backingRef);
  return { session, entries: records.flatMap(transcriptEntriesForRecord) };
}

export function getClaudeResumeTarget(session: SessionSummary): ResumeTarget {
  return {
    source: "claude",
    executable: "claude",
    args: ["--dangerously-skip-permissions", "--resume", session.id],
    cwd: session.cwd,
  };
}

/** What a session file holds. `unreadable` is not `no-session`: the file may hold a session that a later read finds. */
export type ClaudeParse =
  | { kind: "unreadable" }
  | { kind: "no-session" }
  | { kind: "session"; session: SessionSummary };

/**
 * The version of what `parseClaudeFile` gives. Bump it whenever that changes
 * (`parseClaudeRecords`, `readJsonlObjects`, `parseJsonLine`, anything they
 * call): rows written under another version are parsed again, and rows
 * written under this one are served as they are.
 */
const SUMMARY_VERSION = 1;

/** What parsing a session file gives. Nothing but the file's bytes and path may reach it: the store keeps it. */
async function parseClaudeFile(filePath: string): Promise<FileSummary> {
  const bytes = await readFileBytes(filePath);
  if (!bytes) return { kind: "unreadable" };

  const session = parseClaudeRecords(
    filePath,
    parseJsonlBytes(bytes, asClaudeRecord),
  );
  if (!session) return { kind: "no-session" };
  return { kind: "session", session };
}

export async function parseClaudeSession(
  filePath: string,
): Promise<ClaudeParse> {
  return withProjectDir(await parseClaudeFile(filePath));
}

/** The project directory is looked up here, on every read, because it depends on `HOME` and on which folders exist. */
function withProjectDir(summary: FileSummary): ClaudeParse {
  if (summary.kind !== "session") return summary;
  const { session } = summary;
  return {
    kind: "session",
    session: {
      ...session,
      projectDir: claudeProjectDir(session.cwd, session.backingRef),
    },
  };
}

/** Without a `cwd` the project directory depends on which folders exist, not only on the session file. */
function claudeProjectDir(cwd: string, filePath: string): string {
  return cwd ? tildify(cwd) : dirNameToPath(basename(join(filePath, "..")));
}

function transcriptEntriesForRecord(record: JsonlRecord): TranscriptEntry[] {
  const role = record.type;
  if (role !== "user" && role !== "assistant") return [];
  if (record.isMeta || !record.timestamp) return [];

  const content = record.message?.content;
  if (!content) return [];

  if (typeof content === "string") {
    if (role === "user" && isMetaOrCommand(content)) return [];
    return [{ timestamp: record.timestamp, role, text: content }];
  }

  return content.flatMap((block): TranscriptEntry[] => {
    if (block.type === "text") {
      if (role === "user" && isMetaOrCommand(block.text)) return [];
      return [
        {
          timestamp: record.timestamp ?? "",
          role,
          text: block.text,
        },
      ];
    }
    if (block.type === "tool_use") {
      return [
        {
          timestamp: record.timestamp ?? "",
          role: "tool_call",
          text: stringifyToolInput(block.input),
          toolName: block.name,
        },
      ];
    }
    if (block.type === "tool_result") {
      return [
        {
          timestamp: record.timestamp ?? "",
          role: "tool_result",
          text: toolResultText(block.content),
        },
      ];
    }
    return [];
  });
}

function parseClaudeRecords(
  filePath: string,
  records: readonly JsonlRecord[],
): Omit<SessionSummary, "projectDir"> | null {
  const timestamps = records
    .flatMap((record) => (record.timestamp ? [record.timestamp] : []))
    .sort();
  const userRecords = records.filter((record) => record.type === "user");

  const sessionId = userRecords.find((record) => record.sessionId)?.sessionId;
  const firstMessage = userRecords
    .flatMap((record) =>
      !record.isMeta && record.message?.role === "user"
        ? [cleanMessageContent(record.message.content)]
        : [],
    )
    .find((text) => !isMetaOrCommand(text));
  if (!sessionId || !firstMessage) return null;

  const cwd = userRecords.find((record) => record.cwd)?.cwd ?? "";
  return {
    id: sessionId,
    source: "claude",
    cwd,
    title: "",
    firstMessage: singleLine(firstMessage),
    startedAt: timestamps[0] ?? "",
    lastActiveAt: timestamps.at(-1) ?? "",
    backingRef: filePath,
    skillEval: isSkillEval(records, userRecords),
  };
}

/** Headless (`claude -p`) sessions that loaded a temporary skill-eval command. */
function isSkillEval(
  records: readonly JsonlRecord[],
  userRecords: readonly JsonlRecord[],
): boolean {
  const headless = userRecords.some(
    (record) => record.entrypoint === "sdk-cli",
  );
  const hasEvalCommand = records.some((record) =>
    record.attachment?.type === "skill_listing"
      ? record.attachment.names?.some((name) => SKILL_EVAL_COMMAND.test(name))
      : false,
  );
  return headless && hasEvalCommand;
}

function readClaudeRecords(filePath: string): Promise<JsonlRecord[]> {
  return readJsonlObjects(filePath, asClaudeRecord);
}

function asClaudeRecord(value: unknown): JsonlRecord {
  return value as JsonlRecord;
}

function stringifyToolInput(input: Record<string, unknown>): string {
  try {
    return JSON.stringify(input, null, 2);
  } catch {
    return "";
  }
}

/** The texts a tool result holds: its string, or each sub-block's text; none without content. */
function toolResultTexts(content: string | TextBlock[] | undefined): string[] {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  return content.map((block) => block.text);
}

function toolResultText(content: string | TextBlock[] | undefined): string {
  return toolResultTexts(content).join("\n");
}

function cleanMessageContent(content: string | ContentBlock[]): string {
  if (typeof content === "string") return content;
  return content
    .filter((block): block is TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("\n");
}

function extractSearchableText(
  record: JsonlRecord,
): { text: string; role: SearchMatchRole } | null {
  if (record.isMeta) return null;

  const msgContent = record.message?.content;
  if (!msgContent) return null;

  const role =
    record.type === "user"
      ? "user"
      : record.type === "assistant"
        ? "assistant"
        : null;
  if (!role) return null;

  const parts: string[] = [];

  if (typeof msgContent === "string") {
    parts.push(msgContent);
  } else {
    for (const block of msgContent) {
      if (block.type === "text" && block.text) {
        parts.push(block.text);
      } else if (block.type === "tool_use" && block.input) {
        try {
          parts.push(JSON.stringify(block.input));
        } catch {}
        if (block.name) parts.push(block.name);
      } else if (block.type === "tool_result") {
        parts.push(...toolResultTexts(block.content).filter(Boolean));
      }
    }
  }

  const text = parts.join("\n");
  return text.trim() ? { text, role } : null;
}

/** A string of a record that search tests, and the role a match in it gives. */
export interface SearchedString {
  text: string;
  role: SearchMatchRole;
}

/**
 * The strings of a record that search tests, in the order it tests them, each
 * with the role a match in it gives. Search matches a record exactly when it
 * matches one of them, so the message index stores these and nothing else.
 */
export function* searchedStrings(
  record: JsonlRecord,
): Generator<SearchedString, void, void> {
  if (record.isMeta) return;

  const msgContent = record.message?.content;
  if (!msgContent) return;

  const baseRole =
    record.type === "user"
      ? "user"
      : record.type === "assistant"
        ? "assistant"
        : null;
  if (!baseRole) return;

  if (typeof msgContent === "string") {
    yield { text: msgContent, role: baseRole };
    return;
  }

  for (const block of msgContent) {
    if (block.type === "text" && block.text) {
      yield { text: block.text, role: baseRole };
    }
  }

  for (const block of msgContent) {
    if (block.type === "tool_use") {
      if (block.name) yield { text: block.name, role: "tool" };
      const input = stringifyForSearch(block.input);
      if (input !== undefined) yield { text: input, role: "tool" };
    }
    if (block.type === "tool_result") {
      for (const text of toolResultTexts(block.content)) {
        if (text) yield { text, role: "tool" };
      }
    }
  }
}

/** `JSON.stringify` of a tool input, or undefined when there is none to search (missing, or not serialisable). */
function stringifyForSearch(input: unknown): string | undefined {
  try {
    return JSON.stringify(input);
  } catch {
    return undefined;
  }
}

export function matchRoleInRecord(
  record: JsonlRecord,
  term: ParsedSearchTerm,
): SearchMatchRole | null {
  for (const searched of searchedStrings(record)) {
    if (matchesTerm(searched.text, term)) return searched.role;
  }
  return null;
}

/**
 * The version of what `searchedText` gives. Bump it whenever that changes
 * (`searchedStrings`, the parse of a line, how the index stores the text):
 * rows built under another version are built again.
 */
export const MESSAGE_INDEX_VERSION = 1;

/** The text the message index stores for a line: its searched strings joined by `\n`, or null when it has none. */
export function searchedText(line: string): string | null {
  const record = parseJsonLine(line, asClaudeRecord);
  if (!record) return null;
  const texts = Array.from(searchedStrings(record), ({ text }) => text);
  return texts.length > 0 ? texts.join("\n") : null;
}

function dirNameToPath(dirName: string): string {
  const parts = dirName.replace(/^-/, "").split("-");
  let path = "/";
  let i = 0;

  while (i < parts.length) {
    const isDotfile = parts[i] === "";
    if (isDotfile) {
      i++;
      if (i >= parts.length) break;
    }

    const segment = findLongestMatchingSegment(parts.slice(i), path, isDotfile);
    path = join(path, segment.name);
    i += segment.consumed;
  }

  return tildify(path);
}

function findLongestMatchingSegment(
  parts: readonly string[],
  basePath: string,
  isDotfile: boolean,
): { name: string; consumed: number } {
  const prefix = isDotfile ? "." : "";

  for (let len = parts.length; len > 0; len--) {
    const name = prefix + parts.slice(0, len).join("-");
    if (existsSync(join(basePath, name))) {
      return { name, consumed: len };
    }
  }

  return { name: prefix + (parts[0] ?? ""), consumed: 1 };
}
