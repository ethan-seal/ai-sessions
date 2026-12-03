import type { Database } from "bun:sqlite";
import { join } from "node:path";
import type { ResumeTarget } from "../../domain/resume";
import type { ParsedSearchTerm, SearchResult } from "../../domain/search";
import { isJsonVerbatim, matchesTerm } from "../../domain/search";
import type { SessionSummary } from "../../domain/session";
import type { Transcript } from "../../domain/transcript";
import type { KeyedIndex } from "../../shared/cache/message-index";
import { singleLine } from "../../shared/messages";
import { HOME, sourceCacheFile, tildify } from "../../shared/paths";
import { readForeignDatabase } from "../../shared/sqlite";
import type { SessionSource } from "../session-source";
import { type OpencodeLayout, opencodeLayout } from "./layout";
import {
  candidateSessions,
  openSessionIndex,
  sessionsToSearch,
} from "./session-index";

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

/** Text of the earliest user message in session `s`; shared by listing and search. */
function firstMessageSql(layout: OpencodeLayout): string {
  return `(
  SELECT t.text
  FROM (${layout.textRows("'%'")}) t
  WHERE t.session_id = s.id
    AND t.role = 'user'
  ORDER BY t.message_order ASC, t.part_order ASC
  LIMIT 1
)`;
}

export const opencodeSource: SessionSource = createOpencodeSource(
  OPENCODE_DB,
  sourceCacheFile("opencode"),
);

/** An OpenCode source over the database at `file`, searched through an index in `cacheFile`, opened when first needed. */
export function createOpencodeSource(
  file: string,
  cacheFile: string,
): SessionSource {
  let index: KeyedIndex | null | undefined;
  const sessionIndex = (): KeyedIndex | null => {
    if (index === undefined) index = openSessionIndex(cacheFile);
    return index;
  };
  return {
    source: "opencode",
    async discoverSessions() {
      return discoverOpencodeSessions(file);
    },
    async search(term) {
      return searchOpencodeSessions(file, term, sessionIndex());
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
  const rows = readOpencodeRows(file, (db, layout) =>
    db
      .query<OpencodeSessionRow, []>(`
      SELECT
        s.id,
        s.directory,
        s.title,
        s.time_created,
        s.time_updated,
        ${firstMessageSql(layout)} as first_message
      FROM ${layout.sessionsTable} s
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
  index: KeyedIndex | null,
): SearchResult[] {
  const candidates = index && candidateSessions(file, index, term);
  const rows = readOpencodeRows(file, (db, layout) => {
    // Through the index, only the sessions it cannot rule out are searched.
    const ids = candidates
      ? JSON.stringify(sessionsToSearch(db, layout, candidates))
      : null;
    return db
      .query<
        OpencodeSearchRow,
        { $pattern: string; $rawPattern: string; $ids?: string }
      >(`
      SELECT
        s.id,
        s.directory,
        s.title,
        s.time_created,
        s.time_updated,
        ${firstMessageSql(layout)} as first_message,
        s.match_role,
        s.match_text
      FROM (
        SELECT
          s.id,
          s.directory,
          s.title,
          s.time_created,
          s.time_updated,
          t.role as match_role,
          t.text as match_text
        FROM ${layout.sessionsTable} s
        JOIN (${layout.textRows("$rawPattern")}) t ON t.session_id = s.id
        WHERE s.time_archived IS NULL
          ${ids ? "AND s.id IN (SELECT value FROM json_each($ids))" : ""}
          AND t.text LIKE $pattern
        GROUP BY s.id
      ) s
      ORDER BY s.time_updated DESC
    `)
      .all({
        $pattern: `%${term.text}%`,
        // Stored JSON that lacks a term JSON writes as it is cannot hold a match.
        $rawPattern: isJsonVerbatim(term.text) ? `%${term.text}%` : "%",
        ...(ids ? { $ids: ids } : {}),
      });
  });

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
  const read = readForeignDatabase(file, (db) =>
    opencodeLayout(db).transcriptEntries(db, session.id),
  );
  if (!read.ok) throw new Error("Could not open OpenCode database");

  return { session, entries: read.value };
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
 * The rows `read` takes from OpenCode's database in one read, in the layout
 * OpenCode has left it in. When the database cannot be read there are none
 * and, unless the file is missing, the reason is said on stderr: the sessions
 * are left out of the output, and that is not silent.
 */
function readOpencodeRows<Row>(
  file: string,
  read: (db: Database, layout: OpencodeLayout) => Row[],
): Row[] {
  const result = readForeignDatabase(file, (db) =>
    read(db, opencodeLayout(db)),
  );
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
