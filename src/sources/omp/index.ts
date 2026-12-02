import { dirname, join } from "node:path";
import { from } from "functools";
import type { ResumeTarget } from "../../domain/resume";
import type {
  ParsedSearchTerm,
  SearchMatchRole,
  SearchResult,
} from "../../domain/search";
import { buildPrefilter, matchesTerm } from "../../domain/search";
import type { SessionSummary } from "../../domain/session";
import type { Transcript, TranscriptEntry } from "../../domain/transcript";
import {
  type FileSummary,
  openSummaryStore,
  parseSessionFile,
  type SessionFacts,
  type SummaryStore,
  summarizeListed,
} from "../../shared/cache/summary-store";
import {
  FILE_READ_CONCURRENCY,
  isDirectory,
  safeReaddir,
} from "../../shared/fs";
import {
  parseJsonlBytes,
  readFileBytes,
  readJsonlObjects,
} from "../../shared/jsonl";
import { singleLine } from "../../shared/messages";
import { HOME, sourceCacheFile, tildify, untildify } from "../../shared/paths";
import type { SessionSource } from "../session-source";

/** One line of an omp session file: its `type` and timestamp, with the rest left raw. */
interface OmpRecord {
  readonly type: string;
  readonly timestamp: string;
  readonly raw: Readonly<Record<string, unknown>>;
}

/** Where omp stores sessions: `$PI_CODING_AGENT_DIR/sessions`, `~/.omp/agent/sessions` by default. */
const OMP_SESSIONS_DIR = join(
  process.env.PI_CODING_AGENT_DIR
    ? untildify(process.env.PI_CODING_AGENT_DIR)
    : join(HOME, ".omp", "agent"),
  "sessions",
);

export const ompSource: SessionSource = createOmpSource(
  OMP_SESSIONS_DIR,
  sourceCacheFile("omp"),
);

/** An omp source over `sessionsDir`, which holds one directory per project, each holding session files. Sessions are summarised through a store in `cacheFile`, opened when first needed. */
export function createOmpSource(
  sessionsDir: string,
  cacheFile: string,
): SessionSource {
  let store: SummaryStore | undefined;
  const summaries = (): SummaryStore => {
    store ??= openSummaryStore(cacheFile, parseOmpFile, SUMMARY_VERSION);
    return store;
  };
  return {
    source: "omp",
    async discoverSessions() {
      return summarizeListed(
        summaries(),
        sessionsDir,
        await ompSessionPaths(sessionsDir),
        ompProjectDir,
      );
    },
    async search(term) {
      const mayMatch = buildPrefilter(term);
      return from(await ompSessionPaths(sessionsDir))
        .mapConcurrent(
          async (filePath) => {
            const bytes = await readFileBytes(filePath);
            // Latin1 keeps ASCII bytes as they are, so a whole file is checked without decoding UTF-8.
            if (!bytes || !mayMatch(bytes.toString("latin1"))) return null;
            return searchOmpRecords(
              filePath,
              parseJsonlBytes(bytes, asOmpRecord),
              term,
            );
          },
          { limit: FILE_READ_CONCURRENCY },
        )
        .filter((result): result is SearchResult => result !== null)
        .toArray();
    },
    async loadTranscript(session): Promise<Transcript> {
      const records = await readJsonlObjects(session.backingRef, asOmpRecord);
      return { session, entries: records.flatMap(ompEntries) };
    },
    async getResumeTarget(session): Promise<ResumeTarget> {
      return {
        source: "omp",
        executable: "omp",
        args: ["--resume", session.backingRef],
        cwd: session.cwd,
      };
    },
  };
}

/** The `<project>/*.jsonl` files of a sessions directory. Nested directories hold subagent runs, not sessions. */
async function ompSessionPaths(sessionsDir: string): Promise<string[]> {
  return from(await safeReaddir(sessionsDir))
    .map((name) => join(sessionsDir, name))
    .filter(isDirectory)
    .flatMap(async (projectDir) =>
      (await safeReaddir(projectDir))
        .filter((name) => name.endsWith(".jsonl"))
        .map((name) => join(projectDir, name)),
    )
    .toArray();
}

function asOmpRecord(value: unknown): OmpRecord | null {
  const raw = asObject(value);
  if (!raw || typeof raw.type !== "string") return null;
  return { type: raw.type, timestamp: stringValue(raw.timestamp), raw };
}

/** Where an omp session's project is: its `cwd`, else the directory its file is in. It depends on `HOME`, so it is not part of parsing a file. */
function ompProjectDir(cwd: string, filePath: string): string {
  return tildify(cwd || dirname(filePath));
}

function withOmpProjectDir(session: SessionFacts): SessionSummary {
  return {
    ...session,
    projectDir: ompProjectDir(session.cwd, session.backingRef),
  };
}

/**
 * The version of what `parseOmpFile` gives. Bump it whenever that changes
 * (`asOmpRecord`, `summarizeOmpSession`, `ompEntries`, `singleLine`,
 * `readFileBytes`, `parseJsonlBytes`, anything they call): rows written under
 * another version are parsed again, and rows written under this one are served
 * as they are.
 */
const SUMMARY_VERSION = 1;

/** What parsing an omp session file gives. Nothing but the file's bytes and path may reach it. */
export function parseOmpFile(filePath: string): Promise<FileSummary> {
  return parseSessionFile(filePath, asOmpRecord, summarizeOmpSession);
}

function summarizeOmpSession(
  filePath: string,
  records: readonly OmpRecord[],
): SessionFacts | null {
  const session = records.find((record) => record.type === "session");
  const id = session ? stringValue(session.raw.id) : "";
  const firstMessage = ompFirstUserMessage(records);
  if (!session || !id || !firstMessage) return null;

  const cwd = stringValue(session.raw.cwd);
  const title =
    records[0]?.type === "title" ? stringValue(records[0].raw.title) : "";
  const lastActiveAt =
    records.findLast((record) => record.timestamp)?.timestamp ?? "";

  return {
    id,
    source: "omp",
    cwd,
    title,
    firstMessage,
    startedAt: session.timestamp,
    lastActiveAt,
    backingRef: filePath,
    skillEval: false,
  };
}

function ompFirstUserMessage(records: readonly OmpRecord[]): string {
  for (const record of records) {
    const entry = ompEntries(record).find((entry) => entry.role === "user");
    if (entry) return singleLine(entry.text);
  }
  return "";
}

/** The session when one of its strings matches `term`, with that string as the preview. */
function searchOmpRecords(
  filePath: string,
  records: readonly OmpRecord[],
  term: ParsedSearchTerm,
): SearchResult | null {
  const hit = records
    .flatMap(ompSearchedStrings)
    .find((searched) => matchesTerm(searched.text, term));
  const facts = summarizeOmpSession(filePath, records);
  if (!hit || !facts) return null;
  const session = withOmpProjectDir(facts);

  const matchedText = singleLine(hit.text);
  return {
    session,
    matchRole: hit.role,
    preview: matchedText,
    matchedText,
  };
}

/** A string of a record that search tests, and the role a match in it gives. */
interface SearchedString {
  text: string;
  role: SearchMatchRole;
}

/**
 * The strings of a record that search tests, each with the role a match in it
 * gives: the texts `ompEntries` shows, except that a tool call's arguments are
 * compact JSON, as written in the session file, not the indented text `show`
 * prints. A tool call without arguments has no string.
 */
function ompSearchedStrings(record: OmpRecord): SearchedString[] {
  return transcriptEntries(record, compactArguments).map((entry) => ({
    text: entry.text,
    role: searchRole(entry),
  }));
}

function compactArguments(args: unknown): string | undefined {
  return args === undefined ? undefined : JSON.stringify(args);
}

function indentedArguments(args: unknown): string {
  return JSON.stringify(args ?? {}, null, 2);
}

function searchRole(entry: TranscriptEntry): SearchMatchRole {
  if (entry.role === "user" || entry.role === "assistant") return entry.role;
  if (entry.role === "tool_call" || entry.role === "tool_result") return "tool";
  return "unknown";
}

/** What a record shows in a transcript: conversation text, tool calls and results. Thinking, reminders and extension records show nothing. */
function ompEntries(record: OmpRecord): TranscriptEntry[] {
  return transcriptEntries(record, indentedArguments);
}

/** The entries of a record, a tool call's text being what `argumentsText` gives for its arguments, or no entry when it gives none. */
function transcriptEntries(
  record: OmpRecord,
  argumentsText: (args: unknown) => string | undefined,
): TranscriptEntry[] {
  if (record.type !== "message") return [];
  const message = asObject(record.raw.message);
  if (!message) return [];

  const at = record.timestamp;
  switch (message.role) {
    case "user":
      return textEntries("user", at, message.content);
    case "assistant":
      return contentBlocks(message.content).flatMap(
        (block): TranscriptEntry[] => {
          if (block.type === "text") {
            return textEntries("assistant", at, [block]);
          }
          if (block.type !== "toolCall") return [];
          const text = argumentsText(block.arguments);
          if (text === undefined) return [];
          return [
            {
              timestamp: at,
              role: "tool_call",
              text,
              toolName: stringValue(block.name) || "unknown_tool",
            },
          ];
        },
      );
    case "toolResult":
      return textEntries("tool_result", at, message.content).map((entry) => ({
        ...entry,
        toolName: stringValue(message.toolName) || undefined,
      }));
    case "bashExecution": {
      const command = stringValue(message.command);
      return [
        {
          timestamp: at,
          role: "tool_call",
          text: command,
          toolName: "bash",
          command,
        },
        ...textEntries("tool_result", at, message.output).map((entry) => ({
          ...entry,
          toolName: "bash",
        })),
      ];
    }
    default:
      return [];
  }
}

/** A single entry holding the text of `content`, or none when it has no text. */
function textEntries(
  role: "user" | "assistant" | "tool_result",
  timestamp: string,
  content: unknown,
): TranscriptEntry[] {
  const text = contentBlocks(content)
    .flatMap((block) =>
      block.type === "text" && stringValue(block.text)
        ? [stringValue(block.text)]
        : [],
    )
    .join("\n")
    .trim();
  return text ? [{ timestamp, role, text }] : [];
}

/** Message content as blocks; a plain string is one text block. */
function contentBlocks(content: unknown): Record<string, unknown>[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (!Array.isArray(content)) return [];
  return content.flatMap((block) => {
    const obj = asObject(block);
    return obj ? [obj] : [];
  });
}

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}
