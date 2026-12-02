import { basename, dirname, join } from "node:path";
import { from, type Seq } from "functools";
import type { ResumeTarget } from "../../domain/resume";
import type { ParsedSearchTerm, SearchResult } from "../../domain/search";
import { matchesTerm, type TextPrefilter } from "../../domain/search";
import type { SessionSummary } from "../../domain/session";
import type { Transcript, TranscriptEntry } from "../../domain/transcript";
import {
  type MessageIndex,
  openMessageIndex,
} from "../../shared/cache/message-index";
import { searchFileTree } from "../../shared/cache/search-file-tree";
import {
  type FileSummary,
  openSummaryStore,
  parseSessionFile,
  type SessionFacts,
  type SummaryStore,
  summarizeListed,
  withProjectDir,
} from "../../shared/cache/summary-store";
import { isDirectory, safeReaddir } from "../../shared/fs";
import { parseJsonLine, readJsonlObjects } from "../../shared/jsonl";
import { isMetaOrCommand, singleLine } from "../../shared/messages";
import { HOME, sourceCacheFile, tildify, untildify } from "../../shared/paths";
import { readForeignDatabase } from "../../shared/sqlite";
import type { SessionSource } from "../session-source";

/** Where Codex keeps its data: `$CODEX_HOME`, `~/.codex` by default. */
const CODEX_HOME = process.env.CODEX_HOME
  ? untildify(process.env.CODEX_HOME)
  : join(HOME, ".codex");

interface CodexThreadRow {
  id: string;
  rollout_path: string;
  created_at_ms: number | null;
  updated_at_ms: number | null;
  created_at: number;
  updated_at: number;
  cwd: string;
  title: string | null;
  first_user_message: string | null;
}

interface CodexRecord {
  timestamp?: string;
  type: string;
  payload?: Record<string, unknown>;
}

interface CodexTranscriptEntry {
  role: "user" | "assistant" | "tool";
  text: string;
  time: string;
}

export const codexSource: SessionSource = createCodexSource(
  join(CODEX_HOME, "sessions"),
  join(CODEX_HOME, "state_5.sqlite"),
  sourceCacheFile("codex"),
);

/**
 * A Codex source over `sessionsDir`, which holds rollout files under
 * `YYYY/MM/DD/`, and the state database at `stateDb`. Rollout files are
 * summarised through a store, and searched through an index, in `cacheFile`,
 * each opened when first needed.
 */
export function createCodexSource(
  sessionsDir: string,
  stateDb: string,
  cacheFile: string,
): SessionSource {
  let store: SummaryStore | undefined;
  const summaries = (): SummaryStore => {
    store ??= openSummaryStore(cacheFile, parseCodexFile, SUMMARY_VERSION);
    return store;
  };
  let index: MessageIndex | null | undefined;
  const messages = (): MessageIndex | null => {
    if (index === undefined) {
      index = openMessageIndex(
        cacheFile,
        MESSAGE_INDEX_VERSION,
        codexSearchedText,
      );
    }
    return index;
  };
  return {
    source: "codex",
    async discoverSessions() {
      return discoverCodexSessions(sessionsDir, stateDb, summaries);
    },
    async search(term) {
      return searchCodexSessions(
        sessionsDir,
        stateDb,
        summaries,
        messages(),
        term,
      );
    },
    async loadTranscript(session) {
      return loadCodexTranscript(session);
    },
    async getResumeTarget(session) {
      return getCodexResumeTarget(session);
    },
  };
}

export async function discoverCodexSessions(
  sessionsDir: string,
  stateDb: string,
  summaries: () => SummaryStore,
): Promise<SessionSummary[]> {
  const dbSessions = getCodexSessionsFromDb(stateDb);
  if (dbSessions.length > 0) return dbSessions;

  return summarizeListed(
    summaries(),
    sessionsDir,
    await getCodexRolloutPaths(sessionsDir),
    codexProjectDir,
  );
}

/**
 * Searches every rollout file for `term`. Through `index` (see
 * `message-index.ts` for the property and its three rules) each file is read
 * only at the lines the index offers; a file the index cannot vouch for, a
 * term it cannot answer, or no index at all, is scanned whole.
 */
export async function searchCodexSessions(
  sessionsDir: string,
  stateDb: string,
  summaries: () => SummaryStore,
  index: MessageIndex | null,
  term: ParsedSearchTerm,
): Promise<SearchResult[]> {
  const sessions = new Map(
    (await discoverCodexSessions(sessionsDir, stateDb, summaries)).map(
      (session) => [session.backingRef, session],
    ),
  );

  return searchFileTree(
    sessionsDir,
    await getCodexRolloutPaths(sessionsDir),
    term,
    index,
    MESSAGE_INDEX_VERSION,
    firstCodexHit,
    (filePath, hit) => codexSearchResult(filePath, hit, sessions, summaries),
  );
}

/**
 * The first entry among `lines` that matches `term`, parsing only the lines
 * that could match. The prefilter reads a line's JSON, so it rejects a term
 * written escaped (`a\/b`) that the decoded text would accept: it stays in
 * this pick.
 */
function firstCodexHit(
  lines: Seq<string>,
  term: ParsedSearchTerm,
  mayMatch: TextPrefilter,
): Promise<CodexTranscriptEntry | undefined> {
  return lines
    .filter(mayMatch)
    .map((line) => parseJsonLine(line, asCodexRecord))
    .filter((record): record is CodexRecord => record !== null)
    .map(codexSearchEntry)
    .find(
      (entry): entry is CodexTranscriptEntry =>
        entry !== null && matchesTerm(entry.text, term),
    );
}

/** The result for a file's hit: the listed session, else the file's own, with the hit's preview; null when the file has no session. */
async function codexSearchResult(
  filePath: string,
  hit: CodexTranscriptEntry,
  listed: ReadonlyMap<string, SessionSummary>,
  summaries: () => SummaryStore,
): Promise<SearchResult | null> {
  const session =
    listed.get(filePath) ?? (await readCodexSession(summaries(), filePath));
  if (!session) return null;

  const matchedText = singleLine(hit.text);
  return {
    session,
    matchRole: hit.role,
    preview: matchedText,
    matchedText,
  };
}

export async function loadCodexTranscript(
  session: SessionSummary,
): Promise<Transcript> {
  const records = await readCodexRecords(session.backingRef);
  return {
    session,
    entries: codexDisplayEntries(records).map(toTranscriptEntry),
  };
}

export function getCodexResumeTarget(session: SessionSummary): ResumeTarget {
  return {
    source: "codex",
    executable: "codex",
    args: ["resume", session.id],
    cwd: session.cwd,
  };
}

function readCodexRecords(filePath: string): Promise<CodexRecord[]> {
  return readJsonlObjects(filePath, asCodexRecord);
}

function asCodexRecord(value: unknown): CodexRecord | null {
  const raw = asObject(value);
  if (!raw || typeof raw.type !== "string") return null;
  return {
    type: raw.type,
    timestamp: stringValue(raw.timestamp) || undefined,
    payload: asObject(raw.payload) || undefined,
  };
}

function getCodexSessionsFromDb(stateDb: string): SessionSummary[] {
  // On any failure the rollout files give the sessions, as when there is no database.
  const read = readForeignDatabase(stateDb, (db) =>
    db
      .query<CodexThreadRow, []>(`
      SELECT
        id,
        rollout_path,
        created_at_ms,
        updated_at_ms,
        created_at,
        updated_at,
        cwd,
        title,
        first_user_message
      FROM threads
      WHERE archived = 0
      ORDER BY updated_at_ms DESC, updated_at DESC
    `)
      .all(),
  );
  if (!read.ok) return [];

  return read.value.map((row) => ({
    id: row.id,
    source: "codex",
    projectDir: tildify(row.cwd),
    cwd: row.cwd,
    title: row.title || "",
    firstMessage: singleLine(row.first_user_message || ""),
    startedAt: codexIsoFromTime(row.created_at_ms, row.created_at),
    lastActiveAt: codexIsoFromTime(row.updated_at_ms, row.updated_at),
    backingRef: row.rollout_path,
    skillEval: false,
  }));
}

export async function getCodexRolloutPaths(
  sessionsDir: string,
): Promise<string[]> {
  const walk = async (dirPath: string): Promise<string[]> =>
    from(await safeReaddir(dirPath))
      .map((name) => join(dirPath, name))
      .flatMap(async (path) => {
        if (await isDirectory(path)) return walk(path);
        const name = basename(path);
        return name.startsWith("rollout-") && name.endsWith(".jsonl")
          ? [path]
          : [];
      })
      .toArray();

  return walk(sessionsDir);
}

/** Where a Codex session's project is: its `cwd`, else the directory its file is in. It depends on `HOME`, so it is not part of parsing a file. */
function codexProjectDir(cwd: string, filePath: string): string {
  return tildify(cwd || dirname(filePath));
}

async function readCodexSession(
  store: SummaryStore,
  filePath: string,
): Promise<SessionSummary | null> {
  const parse = withProjectDir(await store.summary(filePath), codexProjectDir);
  return parse.kind === "session" ? parse.session : null;
}

/**
 * The version of what `codexSearchedText` gives. Bump it whenever that changes
 * (`codexSearchEntry`, `isMetaOrCommand`, `asCodexRecord`, `parseJsonLine`, how
 * the index stores the text): rows built under another version are built again.
 */
export const MESSAGE_INDEX_VERSION = 1;

/**
 * The text the message index stores for a line: the text of its search entry,
 * or null when it has none. It must return `codexSearchEntry(record).text`, the
 * text `firstCodexHit` tests, or a match is dropped silently; bump
 * `MESSAGE_INDEX_VERSION` when `codexSearchEntry`, `isMetaOrCommand` or
 * `parseJsonLine` change.
 */
export function codexSearchedText(line: string): string | null {
  const record = parseJsonLine(line, asCodexRecord);
  return record ? (codexSearchEntry(record)?.text ?? null) : null;
}

/**
 * The version of what `parseCodexFile` gives. Bump it whenever that changes
 * (the Codex record parser `asCodexRecord`, `parseCodexSession`,
 * `codexSearchEntry`, `isMetaOrCommand`, `singleLine`, `readFileBytes`,
 * `parseJsonlBytes`, anything they call): rows written under another version
 * are parsed again, and rows written under this one are served as they are.
 */
const SUMMARY_VERSION = 1;

/** What parsing a Codex rollout file gives. Nothing but the file's bytes and path may reach it. */
export function parseCodexFile(filePath: string): Promise<FileSummary> {
  return parseSessionFile(filePath, asCodexRecord, parseCodexSession);
}

function parseCodexSession(
  filePath: string,
  records: readonly CodexRecord[],
): SessionFacts | null {
  const meta = records
    .filter((record) => record.type === "session_meta" && record.payload)
    .map((record) => record.payload)
    .filter((payload) => payload !== undefined);

  const sessionId = meta.map((m) => stringValue(m.id)).find(Boolean);
  const firstMessage = codexFirstUserMessage(records);
  if (!sessionId || !firstMessage) return null;

  const cwd = meta.map((m) => stringValue(m.cwd)).find(Boolean) ?? "";
  const timestamps = [
    ...records.flatMap((record) =>
      record.timestamp ? [record.timestamp] : [],
    ),
    ...meta.map((m) => stringValue(m.timestamp)).filter(Boolean),
  ].sort();

  return {
    id: sessionId,
    source: "codex",
    cwd,
    title: "",
    firstMessage,
    startedAt: timestamps[0] ?? "",
    lastActiveAt: timestamps.at(-1) ?? "",
    backingRef: filePath,
    skillEval: false,
  };
}

function codexIsoFromTime(ms: number | null, seconds: number): string {
  const millis = ms ?? seconds * 1000;
  return millis ? new Date(millis).toISOString() : "";
}

function codexContentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";

  return content
    .flatMap((item) => {
      const obj = asObject(item);
      const text = obj ? stringValue(obj.text) : "";
      return text ? [text] : [];
    })
    .join("\n");
}

function codexResponseItemEntry(
  record: CodexRecord,
): CodexTranscriptEntry | null {
  const payload = record.payload;
  if (!payload || record.type !== "response_item") return null;

  const payloadType = stringValue(payload.type);
  if (payloadType === "message") {
    const role = stringValue(payload.role);
    if (role !== "user" && role !== "assistant") return null;
    const text = codexContentText(payload.content).trim();
    if (!text) return null;
    if (role === "user" && isMetaOrCommand(text)) return null;
    return { role, text, time: record.timestamp || "" };
  }

  if (payloadType === "function_call") {
    const name = stringValue(payload.name) || "unknown_tool";
    const args = stringValue(payload.arguments);
    const text = args
      ? `[tool_call: ${name}]\n${args}`
      : `[tool_call: ${name}]`;
    return { role: "tool", text, time: record.timestamp || "" };
  }

  if (payloadType === "function_call_output") {
    const output = stringValue(payload.output).trim();
    if (!output) return null;
    return {
      role: "tool",
      text: `[tool_result]\n${output}`,
      time: record.timestamp || "",
    };
  }

  return null;
}

function codexEventMessageEntry(
  record: CodexRecord,
): CodexTranscriptEntry | null {
  const payload = record.payload;
  if (!payload || record.type !== "event_msg") return null;

  const payloadType = stringValue(payload.type);
  if (payloadType === "user_message") {
    const text = stringValue(payload.message).trim();
    return text ? { role: "user", text, time: record.timestamp || "" } : null;
  }
  if (payloadType === "agent_message") {
    const text = stringValue(payload.message).trim();
    return text
      ? { role: "assistant", text, time: record.timestamp || "" }
      : null;
  }

  return null;
}

function codexSearchEntry(record: CodexRecord): CodexTranscriptEntry | null {
  return codexResponseItemEntry(record) || codexEventMessageEntry(record);
}

function codexDisplayEntries(
  records: readonly CodexRecord[],
): CodexTranscriptEntry[] {
  const responseEntries = records
    .map(codexResponseItemEntry)
    .filter((entry): entry is CodexTranscriptEntry => entry !== null);

  if (responseEntries.some((entry) => entry.role !== "tool")) {
    return responseEntries;
  }

  return records
    .map(codexEventMessageEntry)
    .filter((entry): entry is CodexTranscriptEntry => entry !== null);
}

function codexFirstUserMessage(records: readonly CodexRecord[]): string {
  for (const record of records) {
    const entry = codexSearchEntry(record);
    if (entry?.role === "user" && !isMetaOrCommand(entry.text)) {
      return singleLine(entry.text);
    }
  }
  return "";
}

function toTranscriptEntry(entry: CodexTranscriptEntry): TranscriptEntry {
  if (entry.role === "tool" && entry.text.startsWith("[tool_call:")) {
    return { timestamp: entry.time, role: "tool_call", text: entry.text };
  }
  if (entry.role === "tool") {
    return { timestamp: entry.time, role: "tool_result", text: entry.text };
  }
  return { timestamp: entry.time, role: entry.role, text: entry.text };
}

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}
