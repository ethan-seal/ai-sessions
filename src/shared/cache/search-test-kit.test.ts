import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkParity, type ParityOptions } from "./search-test-kit";

/** A history of one step that plants no words, over an empty directory. */
function stubOptions(
  viaIndex: (term: string) => unknown[],
  viaScan: (term: string) => unknown[],
): ParityOptions {
  return {
    scratchPrefix: "parity-stub-",
    history: () => {
      const dir = mkdtempSync(join(tmpdir(), "parity-stub-history-"));
      return {
        dir,
        steps: [() => ({ description: "step", sessions: [], words: [] })],
        dispose: () => rmSync(dir, { recursive: true, force: true }),
      };
    },
    openIndex: () => ({ refresh: async () => {}, candidates: () => null }),
    viaIndex: async (_dir, term) => viaIndex(term),
    viaScan: async (_dir, term) => viaScan(term),
    textOf: () => null,
    extraFixedTerms: [],
  };
}

test("checkParity passes when the index equals the scan and a term hits", async () => {
  const answer = (term: string) => (term === "e" ? ["hit"] : []);
  await checkParity(stubOptions(answer, answer), 1);
});

test("checkParity throws when the index answer differs from the scan answer", async () => {
  const scan = (term: string) => (term === "e" ? ["hit"] : []);
  const index = (term: string) => (term === "%" ? ["extra"] : scan(term));
  await expect(checkParity(stubOptions(index, scan), 1)).rejects.toThrow(
    /extra/,
  );
});

test("checkParity throws when no term hits", async () => {
  const none = () => [];
  await expect(checkParity(stubOptions(none, none), 1)).rejects.toThrow(
    /toBeGreaterThan/,
  );
});
