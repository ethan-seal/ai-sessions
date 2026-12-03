import type { Database } from "bun:sqlite";
import { join } from "node:path";
import type { ResumeTarget } from "../../domain/resume";
import type { ParsedSearchTerm, SearchResult } from "../../domain/search";
import { matchesTerm } from "../../domain/search";
import type { SessionSummary } from "../../domain/session";
import type { Transcript, TranscriptEntry } from "../../domain/transcript";
import { singleLine } from "../../shared/messages";
import { HOME, tildify } from "../../shared/paths";
import { readForeignDatabase } from "../../shared/sqlite";
import type { SessionSource } from "../session-source";

const OPENCODE_DB = join(HOME, ".local", "share", "opencode", "opencode.db");

interface OpencodeSessionRow {
  id: string;
  directory: string;
  title: string | null;
  time_created: number;
  time_updated: number;
  first_message: string | null;
}

interface OpencodeSearchRow extends OpencodeSessionRow {
  match_role: string;
  match_text: string;
}

interface OpencodeMessageRow {
  id: string;
  data: string;
  time_created: number;
}

interface OpencodePartRow {
  message_id: string;
  data: string;
}

/**
 * Every text of a message in OpenCode's `message` and `part` tables, one row
 * each: `session_id`, the message's `role`, `message_order` and `part_order`
 * (which order the texts of a session read in) and the `text`.
 */
const TEXT_ROWS_SQL = `
  SELECT
    m.session_id AS session_id,
    json_extract(m.data, '$.role') AS role,
    m.time_created AS message_order,
    p.time_created AS part_order,
    json_extract(p.data, '$.text') AS text
  FROM message m
  JOIN part p ON p.message_id = m.id
  WHERE json_extract(p.data, '$.type') = 'text'`;

/** Text of the earliest user message in session `s`; shared by listing and search. */
const FIRST_MESSAGE_SQL = `(
  SELECT t.text
  FROM (${TEXT_ROWS_SQL}) t
  WHERE t.session_id = s.id
    AND t.role = 'user'
  ORDER BY t.message_order ASC, t.part_order ASC
  LIMIT 1
)`;

export const opencodeSource: SessionSource = createOpencodeSource(OPENCODE_DB);

/** An OpenCode source over the database at `file`. */
export function createOpencodeSource(file: string): SessionSource {
  return {
    source: "opencode",
    async discoverSessions() {
      return discoverOpencodeSessions(file);
    },
    async search(term) {
      return searchOpencodeSessions(file, term);
    },
    async loadTranscript(session) {
      return loadOpencodeTranscript(file, session);
    },
    async getResumeTarget(session) {
      return getOpencodeResumeTarget(session);
    },
  };
}

function discoverOpencodeSessions(file: string): SessionSummary[] {
  const rows = readOpencodeRows(file, (db) =>
    db
      .query<OpencodeSessionRow, []>(`
      SELECT
        s.id,
        s.directory,
        s.title,
        s.time_created,
        s.time_updated,
        ${FIRST_MESSAGE_SQL} as first_message
      FROM session s
      WHERE s.time_archived IS NULL
      ORDER BY s.time_updated DESC
    `)
      .all(),
  );

  return rows.filter((row) => row.first_message).map(sessionFromRow);
}

function searchOpencodeSessions(
  file: string,
  term: ParsedSearchTerm,
): SearchResult[] {
  const rows = readOpencodeRows(file, (db) =>
    db
      .query<OpencodeSearchRow, { $pattern: string }>(`
      SELECT
        s.id,
        s.directory,
        s.title,
        s.time_created,
        s.time_updated,
        ${FIRST_MESSAGE_SQL} as first_message,
        t.role as match_role,
        t.text as match_text
      FROM session s
      JOIN (${TEXT_ROWS_SQL}) t ON t.session_id = s.id
      WHERE s.time_archived IS NULL
        AND t.text LIKE $pattern
      GROUP BY s.id
      ORDER BY s.time_updated DESC
    `)
      .all({ $pattern: `%${term.text}%` }),
  );

  return rows.flatMap((row) => {
    if ((term.wordStart || term.wordEnd) && !matchesTerm(row.match_text, term))
      return [];

    const matchedText = singleLine(row.match_text);
    return [
      {
        session: sessionFromRow(row),
        matchRole: row.match_role === "user" ? "user" : "assistant",
        preview: matchedText,
        matchedText,
      } satisfies SearchResult,
    ];
  });
}

function loadOpencodeTranscript(
  file: string,
  session: SessionSummary,
): Transcript {
  const read = readForeignDatabase(file, (db) => ({
    messages: db
      .query<OpencodeMessageRow, { $sessionId: string }>(`
      SELECT id, data, time_created
      FROM message
      WHERE session_id = $sessionId
      ORDER BY time_created ASC
    `)
      .all({ $sessionId: session.id }),
    parts: db
      .query<OpencodePartRow, { $sessionId: string }>(`
      SELECT message_id, data
      FROM part
      WHERE session_id = $sessionId
      ORDER BY time_created ASC
    `)
      .all({ $sessionId: session.id }),
  }));
  if (!read.ok) throw new Error("Could not open OpenCode database");

  const { messages, parts } = read.value;
  const partsByMessage = Map.groupBy(parts, (part) => part.message_id);
  return {
    session,
    entries: messages.flatMap((message) =>
      transcriptEntriesForMessage(
        message,
        partsByMessage.get(message.id) ?? [],
      ),
    ),
  };
}

function getOpencodeResumeTarget(session: SessionSummary): ResumeTarget {
  return {
    source: "opencode",
    executable: "opencode",
    args: ["--session", session.id],
    cwd: session.cwd,
  };
}

/**
 * The rows `read` takes from OpenCode's database in one read. When the database
 * cannot be read there are none and, unless the file is missing, the reason is
 * said on stderr: the sessions are left out of the output, and that is not silent.
 */
function readOpencodeRows<Row>(
  file: string,
  read: (db: Database) => Row[],
): Row[] {
  const result = readForeignDatabase(file, read);
  if (result.ok) return result.value;
  if (result.failure.kind === "failed") {
    console.error(
      `OpenCode database could not be read (${result.failure.message}); its sessions are left out.`,
    );
  }
  return [];
}

function sessionFromRow(row: OpencodeSessionRow): SessionSummary {
  return {
    id: row.id,
    source: "opencode",
    projectDir: tildify(row.directory),
    cwd: row.directory,
    title: row.title || "",
    firstMessage: singleLine(row.first_message || ""),
    startedAt: new Date(row.time_created).toISOString(),
    lastActiveAt: new Date(row.time_updated).toISOString(),
    backingRef: "",
    skillEval: false,
  };
}

function transcriptEntriesForMessage(
  message: OpencodeMessageRow,
  parts: readonly OpencodePartRow[],
): TranscriptEntry[] {
  const role = opencodeMessageRole(message.data);
  if (!role) return [];

  const timestamp = new Date(message.time_created).toISOString();
  const text = parts.flatMap(textFromPart).join("\n").trim();
  const textEntries: TranscriptEntry[] = text
    ? [{ timestamp, role, text }]
    : [];
  const toolEntries = parts.flatMap((part) =>
    toolEntriesFromPart(part, timestamp),
  );
  return [...textEntries, ...toolEntries];
}

function opencodeMessageRole(data: string): "user" | "assistant" | null {
  try {
    const parsed = JSON.parse(data) as { role?: unknown };
    return parsed.role === "user"
      ? "user"
      : parsed.role === "assistant"
        ? "assistant"
        : null;
  } catch {
    return null;
  }
}

function textFromPart(part: OpencodePartRow): string[] {
  try {
    const parsed = JSON.parse(part.data) as { type?: unknown; text?: unknown };
    return parsed.type === "text" && typeof parsed.text === "string"
      ? [parsed.text]
      : [];
  } catch {
    return [];
  }
}

function toolEntriesFromPart(
  part: OpencodePartRow,
  timestamp: string,
): TranscriptEntry[] {
  try {
    const parsed = JSON.parse(part.data) as {
      type?: unknown;
      tool?: unknown;
      state?: { input?: unknown; output?: unknown };
    };
    if (parsed.type !== "tool") return [];

    const toolName =
      typeof parsed.tool === "string" ? parsed.tool : "unknown_tool";
    const output = parsed.state?.output;
    return [
      {
        timestamp,
        role: "tool_call",
        text: JSON.stringify(parsed.state?.input ?? {}, null, 2),
        toolName,
      },
      ...(typeof output === "string" && output
        ? [
            {
              timestamp,
              role: "tool_result",
              text: output,
            } satisfies TranscriptEntry,
          ]
        : []),
    ];
  } catch {
    return [];
  }
}
