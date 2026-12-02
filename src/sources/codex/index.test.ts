import { expect, test } from "bun:test";
import { parseTerm } from "../../domain/search";
import { historySeeds } from "../../shared/generated-history";
import { codexHistory } from "./generated-history";
import { createCodexSource } from "./index";

function byPath(a: { backingRef: string }, b: { backingRef: string }): number {
  return a.backingRef < b.backingRef ? -1 : 1;
}

for (const seed of historySeeds()) {
  test(`discovery equals the generated history after every step (SEED=${seed})`, async () => {
    const history = codexHistory(seed);
    try {
      const source = createCodexSource(history.sessionsDir, history.stateDb);
      for (const step of history.steps) {
        const state = step();
        const found = [...(await source.discoverSessions())].sort(byPath);
        expect({ step: state.description, sessions: found }).toEqual({
          step: state.description,
          sessions: state.sessions,
        });
      }
    } finally {
      history.dispose();
    }
  });

  test(`search finds each planted word in its session and no hidden word (SEED=${seed})`, async () => {
    const history = codexHistory(seed);
    try {
      const source = createCodexSource(history.sessionsDir, history.stateDb);
      let found = 0;
      let hidden = 0;
      for (const step of history.steps) {
        const state = step();
        for (const planted of state.words) {
          found++;
          const results = await source.search(parseTerm(planted.word));
          expect({
            step: state.description,
            word: planted.word,
            results: results.map((result) => ({
              session: result.session,
              role: result.matchRole,
              previewHoldsWord: result.preview.includes(planted.word),
            })),
          }).toEqual({
            step: state.description,
            word: planted.word,
            results: [
              {
                session: planted.session,
                role: planted.role,
                previewHoldsWord: true,
              },
            ],
          });
        }
        for (const word of state.hiddenWords) {
          hidden++;
          expect({
            step: state.description,
            word,
            results: await source.search(parseTerm(word)),
          }).toEqual({ step: state.description, word, results: [] });
        }
      }
      expect(found).toBeGreaterThan(0);
      expect(hidden).toBeGreaterThan(0);
    } finally {
      history.dispose();
    }
  });
}
