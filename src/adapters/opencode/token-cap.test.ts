import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { AssistantMessage, OpencodeApi, SessionInfo } from "./api.js";
import { createOpencodeReviewer, type Connect } from "./reviewer.js";

const schema = z.object({ ok: z.boolean() });
const valid = '{"ok":true}';

type Totals = SessionInfo["tokens"];

/** Totals summing to `n`, one token of each kind except `cache.write`. */
function totals(n: number): Totals {
  return {
    input: 1,
    output: 1,
    reasoning: 1,
    cache: { read: 1, write: n - 4 },
  };
}

interface Turn {
  /** Session totals per `session()` call; the last one repeats. */
  readonly totals: Totals[];
  readonly answer?: string;
  /** Never goes idle; only an abort ends the wait. */
  readonly hang?: boolean;
}

function fake(turns: Turn[]) {
  const sessions = new Map<string, { turn: Turn; reads: number }>();
  const interrupted: string[] = [];
  const deleted: string[] = [];
  let created = 0;
  const api: OpencodeApi = {
    version: () => Promise.resolve("2.0.26"),
    hasAgent: () => Promise.resolve(true),
    createSession: () => {
      const turn = turns.shift();
      if (!turn) throw new Error("unexpected session");
      const id = `ses_${String(++created)}`;
      sessions.set(id, { turn, reads: 0 });
      return Promise.resolve(id);
    },
    prompt: () => Promise.resolve(),
    wait: (id, signal) => {
      if (!sessions.get(id)?.turn.hang) return Promise.resolve();
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          reject(signal.reason as Error);
        });
      });
    },
    interrupt: (id) => {
      interrupted.push(id);
      return Promise.resolve();
    },
    assistantMessages: (id): Promise<AssistantMessage[]> => {
      const answer = sessions.get(id)?.turn.answer;
      return Promise.resolve(
        answer === undefined
          ? []
          : [
              {
                type: "assistant",
                time: { created: 0 },
                content: [{ type: "text", text: answer }],
              },
            ],
      );
    },
    session: (id) => {
      const s = sessions.get(id);
      if (!s) throw new Error(`no session ${id}`);
      const list = s.turn.totals;
      const tokens = list[Math.min(s.reads++, list.length - 1)] ?? totals(4);
      return Promise.resolve({ id, cost: 0, tokens });
    },
    deleteSession: (id) => {
      deleted.push(id);
      return Promise.resolve();
    },
  };
  const connect: Connect = () =>
    Promise.resolve({
      api,
      exited: new Promise<void>(() => undefined),
      close: () => Promise.resolve(),
    });
  const reviewer = createOpencodeReviewer({ tokenPollMs: 1 }, connect, () =>
    Promise.resolve([]),
  );
  return {
    reviewer,
    interrupted,
    deleted,
    reads: (id: string) => sessions.get(id)?.reads ?? 0,
  };
}

const request = {
  diff: "diff",
  instructions: "Find bugs.",
  schema,
  model: "p/m",
  cwd: realpathSync(tmpdir()),
};

describe("opencode reviewer token cap", () => {
  it("changes nothing without a cap", async () => {
    const f = fake([{ totals: [totals(10_000_000)], answer: valid }]);

    const result = await f.reviewer.review(request);

    expect(result.output).toEqual({ ok: true });
    expect(f.reads("ses_1")).toBe(1);
    expect(f.interrupted).toEqual([]);
  });

  it("interrupts a run once the session totals of every kind exceed the cap", async () => {
    // At the cap is not over it; the cache write alone pushes it over.
    const f = fake([{ totals: [totals(100), totals(101)], hang: true }]);

    const error = await f.reviewer
      .review({ ...request, maxTokens: 100 })
      .catch((e: unknown) => e);

    expect(error).toMatchObject({
      name: "ReviewerError",
      kind: "token-cap",
      usage: {
        tokens: {
          input: 1,
          output: 1,
          reasoning: 1,
          cacheRead: 1,
          cacheWrite: 97,
        },
        attempts: 1,
      },
    });
    expect((error as Error).message).toContain("100");
    expect(f.interrupted).toEqual(["ses_1"]);
    expect(f.deleted).toEqual(["ses_1"]);
  });

  it("counts earlier attempts against the cap", async () => {
    const f = fake([
      { totals: [totals(60)], answer: '{"ok":"no"}' },
      { totals: [totals(30), totals(50)], hang: true },
    ]);

    const error = await f.reviewer
      .review({ ...request, maxTokens: 100 })
      .catch((e: unknown) => e);

    expect(error).toMatchObject({ kind: "token-cap", usage: { attempts: 2 } });
    expect(f.interrupted).toEqual(["ses_2"]);
  });

  it("caps a run that ends over the cap before a read saw it", async () => {
    const f = fake([{ totals: [totals(101)], answer: valid }]);

    await expect(
      f.reviewer.review({ ...request, maxTokens: 100 }),
    ).rejects.toMatchObject({ kind: "token-cap" });
    expect(f.deleted).toEqual(["ses_1"]);
  });

  it("returns a run that ends within the cap", async () => {
    const f = fake([{ totals: [totals(100)], answer: valid }]);

    const result = await f.reviewer.review({ ...request, maxTokens: 100 });

    expect(result.output).toEqual({ ok: true });
  });

  it("rejects a cap that is not a positive integer", async () => {
    const f = fake([]);
    for (const maxTokens of [0, -1, 1.5, Number.NaN]) {
      await expect(
        f.reviewer.review({ ...request, maxTokens }),
      ).rejects.toMatchObject({ kind: "runner" });
    }
  });
});
