import type { Database } from "bun:sqlite";
import type { TranscriptEntry } from "../../domain/transcript";

/**
 * Where OpenCode keeps its sessions. OpenCode 1 writes `session`, `message`
 * and `part`. OpenCode 2 copies those rows into `session_v2` and
 * `session_message` when it first opens the database, then writes only its
 * own tables, so the v1 copy of a session goes stale at the migration.
 */
export interface OpencodeLayout {
  /** The table of sessions, with `id`, `directory`, `title`, `time_created`, `time_updated` and `time_archived`. */
  readonly sessionsTable: string;
  /**
   * Whether each session's `time_updated` changes whenever its text does, and
   * only after the text is saved: a session whose `time_updated` has not
   * changed has the text it had.
   */
  readonly indexable: boolean;
  /**
   * SQL for every text of a message, one row each: `session_id`, the message's
   * `role`, `message_order` and `part_order` (which order the texts of a
   * session read in) and the `text`. Rows whose stored JSON is not `LIKE`
   * the SQL expression `rawPattern` may be left out; `'%'` leaves out none.
   */
  textRows(rawPattern: string): string;
  /** The text and tool calls of a session, in the order they happened. */
  transcriptEntries(db: Database, sessionId: string): TranscriptEntry[];
}

/** OpenCode 2's layout once it has migrated the database, otherwise OpenCode 1's, whose rows are complete until then. */
export function opencodeLayout(db: Database): OpencodeLayout {
  return hasMigratedToV2(db) ? V2_LAYOUT : V1_LAYOUT;
}

function hasMigratedToV2(db: Database): boolean {
  const hasKv =
    db
      .query(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'kv'`)
      .get() !== null;
  return (
    hasKv &&
    db
      .query(`
        SELECT 1
        FROM kv
        WHERE key = 'migration.v1-v2'
          AND CASE WHEN json_valid(value) THEN json_extract(value, '$.phase') END = 'completed'
      `)
      .get() !== null
  );
}

interface MessageRow {
  id: string;
  data: string;
  time_created: number;
}

interface PartRow {
  message_id: string;
  data: string;
}

/** What a message holds that a transcript shows: its text, and the tool calls it made. */
type Item =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "tool";
      readonly name: string;
      readonly input: unknown;
      readonly output: string;
    };

const V1_LAYOUT: OpencodeLayout = {
  sessionsTable: "session",
  indexable: false,
  textRows: (rawPattern) => `
    SELECT
      m.session_id AS session_id,
      json_extract(m.data, '$.role') AS role,
      m.time_created AS message_order,
      p.time_created AS part_order,
      json_extract(p.data, '$.text') AS text
    FROM message m
    JOIN part p ON p.message_id = m.id
    WHERE json_extract(p.data, '$.type') = 'text'
      AND p.data LIKE ${rawPattern}`,
  transcriptEntries(db, sessionId) {
    const messages = db
      .query<MessageRow, { $sessionId: string }>(`
        SELECT id, data, time_created
        FROM message
        WHERE session_id = $sessionId
        ORDER BY time_created ASC
      `)
      .all({ $sessionId: sessionId });
    const partsByMessage = Map.groupBy(
      db
        .query<PartRow, { $sessionId: string }>(`
          SELECT message_id, data
          FROM part
          WHERE session_id = $sessionId
          ORDER BY time_created ASC
        `)
        .all({ $sessionId: sessionId }),
      (part) => part.message_id,
    );
    return messages.flatMap((message) => {
      const role = roleOf(message.data);
      return role
        ? entriesFor(
            role,
            message.time_created,
            (partsByMessage.get(message.id) ?? []).flatMap((part) =>
              itemFromV1Part(part.data),
            ),
          )
        : [];
    });
  },
};

const V2_LAYOUT: OpencodeLayout = {
  sessionsTable: "session_v2",
  indexable: true,
  // A message's text is in `$.text` (user), in the items of `$.content[]`
  // (copied from v1) or in `session_part` rows (written by OpenCode 2). The
  // `LIKE` on the stored JSON comes before `json_each` parses it.
  textRows: (rawPattern) => `
    SELECT
      m.session_id AS session_id,
      'user' AS role,
      m.seq AS message_order,
      0 AS part_order,
      json_extract(m.data, '$.text') AS text
    FROM session_message m
    WHERE m.type = 'user'
      AND m.data LIKE ${rawPattern}
    UNION ALL
    SELECT
      m.session_id,
      'assistant',
      m.seq,
      c.key,
      json_extract(c.value, '$.text')
    FROM session_message m, json_each(m.data, '$.content') c
    WHERE m.type = 'assistant'
      AND m.data LIKE ${rawPattern}
      AND json_extract(c.value, '$.type') = 'text'
    UNION ALL
    SELECT
      p.session_id,
      'assistant',
      m.seq,
      p.ordinal,
      json_extract(p.data, '$.text')
    FROM session_part p
    JOIN session_message m ON m.id = p.message_id
    WHERE p.type = 'text'
      AND p.data LIKE ${rawPattern}`,
  transcriptEntries(db, sessionId) {
    const messages = db
      .query<
        MessageRow & { type: "user" | "assistant" },
        { $sessionId: string }
      >(`
        SELECT id, type, data, time_created
        FROM session_message
        WHERE session_id = $sessionId
          AND type IN ('user', 'assistant')
        ORDER BY seq ASC
      `)
      .all({ $sessionId: sessionId });
    const partsByMessage = Map.groupBy(
      db
        .query<PartRow, { $sessionId: string }>(`
          SELECT message_id, data
          FROM session_part
          WHERE session_id = $sessionId
          ORDER BY ordinal ASC
        `)
        .all({ $sessionId: sessionId }),
      (part) => part.message_id,
    );
    return messages.flatMap((message) =>
      entriesFor(
        message.type,
        message.time_created,
        message.type === "user"
          ? userItems(message.data)
          : [
              ...assistantContent(message.data).flatMap(itemFromV2),
              ...(partsByMessage.get(message.id) ?? []).flatMap((part) =>
                itemFromV2(parseJson(part.data)),
              ),
            ],
      ),
    );
  },
};

/** The entries of one message: its text as one entry, then each tool call and its result. */
function entriesFor(
  role: "user" | "assistant",
  time: number,
  items: readonly Item[],
): TranscriptEntry[] {
  const timestamp = new Date(time).toISOString();
  const text = items
    .flatMap((item) => (item.kind === "text" ? [item.text] : []))
    .join("\n")
    .trim();
  const tools = items.flatMap((item) =>
    item.kind === "tool"
      ? [
          {
            timestamp,
            role: "tool_call",
            text: JSON.stringify(item.input ?? {}, null, 2),
            toolName: item.name,
          } satisfies TranscriptEntry,
          ...(item.output
            ? [
                {
                  timestamp,
                  role: "tool_result",
                  text: item.output,
                } satisfies TranscriptEntry,
              ]
            : []),
        ]
      : [],
  );
  return [...(text ? [{ timestamp, role, text }] : []), ...tools];
}

function roleOf(messageData: string): "user" | "assistant" | null {
  const role = asRecord(parseJson(messageData))?.role;
  return role === "user" || role === "assistant" ? role : null;
}

/** The item of a v1 `part` row: `{type: "text", text}` or `{type: "tool", tool, state: {input, output}}`. */
function itemFromV1Part(data: string): Item[] {
  const part = asRecord(parseJson(data));
  if (part?.type === "text" && typeof part.text === "string")
    return [{ kind: "text", text: part.text }];
  if (part?.type !== "tool") return [];

  const state = asRecord(part.state);
  return [
    {
      kind: "tool",
      name: typeof part.tool === "string" ? part.tool : "unknown_tool",
      input: state?.input,
      output: typeof state?.output === "string" ? state.output : "",
    },
  ];
}

function userItems(messageData: string): Item[] {
  const text = asRecord(parseJson(messageData))?.text;
  return typeof text === "string" ? [{ kind: "text", text }] : [];
}

function assistantContent(messageData: string): unknown[] {
  const content = asRecord(parseJson(messageData))?.content;
  return Array.isArray(content) ? content : [];
}

/**
 * The item for an entry of an assistant message's `$.content[]` or for a
 * `session_part` row's data: `{type: "text", text}` or
 * `{type: "tool", name, state: {status, input, content[] | error}}`.
 */
function itemFromV2(value: unknown): Item[] {
  const item = asRecord(value);
  if (item?.type === "text" && typeof item.text === "string")
    return [{ kind: "text", text: item.text }];
  if (item?.type !== "tool") return [];

  const state = asRecord(item.state);
  return [
    {
      kind: "tool",
      name: typeof item.name === "string" ? item.name : "unknown_tool",
      input: state?.input,
      output: toolOutputV2(state),
    },
  ];
}

/** The text a v2 tool call returned, or the message of the error it ended with. */
function toolOutputV2(state: Record<string, unknown> | undefined): string {
  if (Array.isArray(state?.content)) {
    return state.content
      .flatMap((part) => {
        const text = asRecord(part);
        return text?.type === "text" && typeof text.text === "string"
          ? [text.text]
          : [];
      })
      .join("\n");
  }
  const error = asRecord(state?.error)?.message;
  return typeof error === "string" ? error : "";
}

/** The value `json` encodes, or `undefined` for text that is not JSON. */
function parseJson(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
