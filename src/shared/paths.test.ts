import { expect, test } from "bun:test";
import { basename, dirname } from "node:path";
import { SOURCES } from "../domain/source";
import { sourceCacheFile } from "./paths";

test("sourceCacheFile keeps Claude's file name and gives each other source its own, in one directory", () => {
  expect(basename(sourceCacheFile("claude"))).toBe("sessions.sqlite");
  const files = SOURCES.map(sourceCacheFile);
  for (const source of SOURCES) {
    if (source !== "claude") {
      expect(basename(sourceCacheFile(source))).toBe(`${source}.sqlite`);
    }
  }
  expect(new Set(files).size).toBe(SOURCES.length);
  expect(new Set(files.map(dirname)).size).toBe(1);
});
