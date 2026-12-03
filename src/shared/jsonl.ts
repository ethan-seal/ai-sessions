import type { FileHandle } from "node:fs/promises";
import { open, readFile } from "node:fs/promises";
import { from, lines, type Seq } from "functools";

const DECODE_CHUNK_BYTES = 64 * 1024;

/** The raw bytes of a file, or null if it cannot be read. */
export async function readFileBytes(filePath: string): Promise<Buffer | null> {
  try {
    return await readFile(filePath);
  } catch {
    return null;
  }
}

/** The bytes of a file from byte offset `start` to its end, or null if it cannot be read. */
export async function readFileFrom(
  filePath: string,
  start: number,
): Promise<Buffer | null> {
  try {
    const file = await open(filePath, "r");
    try {
      const { size } = await file.stat();
      const bytes = Buffer.allocUnsafe(Math.max(size - start, 0));
      let filled = 0;
      while (filled < bytes.length) {
        const { bytesRead } = await file.read(
          bytes,
          filled,
          bytes.length - filled,
          start + filled,
        );
        if (bytesRead === 0) break;
        filled += bytesRead;
      }
      return bytes.subarray(0, filled);
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}

/**
 * The lines of a buffer, decoded lazily a chunk at a time, so a consumer that
 * stops early (`find`) never decodes the rest.
 */
export function bufferLines(bytes: Uint8Array): Seq<string> {
  return lines(chunksOf(bytes));
}

/**
 * The lines that start at `offsets` (byte offsets of line starts), each read and
 * decoded alone the way `bufferLines` decodes a line, one at a time as they are
 * consumed: a consumer that stops early (`find`) reads no further, and the file
 * is closed when the sequence ends or is abandoned. A file that cannot be
 * opened or read makes the sequence throw when it reaches the failure.
 */
export function readLinesAt(
  filePath: string,
  offsets: readonly number[],
): Seq<string> {
  return from(linesAt(filePath, offsets));
}

async function* linesAt(
  filePath: string,
  offsets: readonly number[],
): AsyncGenerator<string, void, void> {
  const file = await open(filePath, "r");
  try {
    const chunk = Buffer.allocUnsafe(DECODE_CHUNK_BYTES);
    for (const offset of offsets) {
      yield await readLineAt(file, offset, chunk);
    }
  } finally {
    await file.close().catch(() => {});
  }
}

/** The line starting at `offset`, up to its `\n` or the end of the file, with a trailing `\r` dropped. */
async function readLineAt(
  file: FileHandle,
  offset: number,
  chunk: Buffer,
): Promise<string> {
  const parts: Buffer[] = [];
  let position = offset;
  while (true) {
    const { bytesRead } = await file.read(chunk, 0, chunk.length, position);
    if (bytesRead === 0) break;
    const newline = chunk.subarray(0, bytesRead).indexOf(0x0a);
    const end = newline === -1 ? bytesRead : newline;
    parts.push(Buffer.from(chunk.subarray(0, end)));
    if (newline !== -1) break;
    position += bytesRead;
  }
  const line = new TextDecoder().decode(Buffer.concat(parts));
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

/** Parses one JSONL line with `parse`, or null if the line is blank, malformed or rejected. */
export function parseJsonLine<T>(
  line: string,
  parse: (value: unknown) => T | null,
): T | null {
  if (!line.trim()) return null;
  try {
    return parse(JSON.parse(line));
  } catch {
    return null;
  }
}

/** Every parseable record in a file; `[]` for an unreadable file, like an empty one. Reads and splits in one pass, which beats a lazy pipeline when all lines are needed. */
export async function readJsonlObjects<T>(
  filePath: string,
  parse: (value: unknown) => T | null,
): Promise<T[]> {
  const bytes = await readFileBytes(filePath);
  if (!bytes) return [];
  return parseJsonlBytes(bytes, parse);
}

/** Every parseable record in already-read JSONL bytes. */
export function parseJsonlBytes<T>(
  bytes: Buffer,
  parse: (value: unknown) => T | null,
): T[] {
  return bytes
    .toString("utf-8")
    .split("\n")
    .flatMap((line) => {
      const parsed = parseJsonLine(line, parse);
      return parsed === null ? [] : [parsed];
    });
}

function* chunksOf(bytes: Uint8Array): Generator<Uint8Array> {
  for (let start = 0; start < bytes.length; start += DECODE_CHUNK_BYTES) {
    yield bytes.subarray(start, start + DECODE_CHUNK_BYTES);
  }
}
