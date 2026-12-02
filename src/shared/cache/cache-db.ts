import { stat } from "node:fs/promises";

/** A file's size and nanosecond mtime: what a cached row says it was built from. */
export interface Stamp {
  size: number;
  mtimeNs: string;
}

/** The file's size and nanosecond mtime, or null if it cannot be statted. */
export async function stampOf(path: string): Promise<Stamp | null> {
  try {
    const stats = await stat(path, { bigint: true });
    return { size: Number(stats.size), mtimeNs: stats.mtimeNs.toString() };
  } catch {
    return null;
  }
}
