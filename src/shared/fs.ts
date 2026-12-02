import { readdir, stat } from "node:fs/promises";

export async function safeReaddir(dirPath: string): Promise<string[]> {
  try {
    return await readdir(dirPath);
  } catch {
    return [];
  }
}

/** Whether `dir` can be listed. A directory that cannot be listed says nothing about which files are gone. */
export async function isListable(dir: string): Promise<boolean> {
  try {
    await readdir(dir);
    return true;
  } catch {
    return false;
  }
}

export async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** How many files are read at once while scanning session history. */
export const FILE_READ_CONCURRENCY = 16;
