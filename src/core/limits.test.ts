import { describe, expect, it } from "vitest";
import { BUILT_IN_DEFAULTS, parseConfig, type LoadedConfig } from "./config.js";
import type { ReviewOutput } from "./findings.js";
import type { BranchDiff, ChangedFile } from "./git.js";
import { runCap } from "./limits.js";
import { runReview, type ReviewDeps } from "./review.js";
import {
  addUsage,
  emptyUsage,
  ReviewerError,
  totalTokens,
  type Reviewer,
  type ReviewRequest,
  type Usage,
} from "./reviewer.js";
import type { Dismissal, State } from "./state.js";

const tokens = (input: number): Usage => ({
  ...emptyUsage,
  tokens: { ...emptyUsage.tokens, input },
  steps: 1,
  attempts: 1,
});

const CODE: ChangedFile = {
  path: "src/a.ts",
  status: "modified",
  added: 1,
  removed: 1,
  binary: false,
  before: "const a = 1;\n",
  after: "const a = 2;\n",
  diff: "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-const a = 1;\n+const a = 2;\n",
};
const DIFF: BranchDiff = {
  base: "origin/main",
  mergeBase: "m".repeat(40),
  head: "h".repeat(40),
  files: [CODE],
  diff: CODE.diff,
  hash: "hash",
  uncommitted: [],
};
const CLEAR: ReviewOutput = { findings: [], decisions: [] };

const loaded = (maxTokens = 100, maxBranchTokens = 1000): LoadedConfig => ({
  config: parseConfig(
    `[review]\nmodel = 'p/m'\nmax_tokens = ${String(maxTokens)}\nmax_branch_tokens = ${String(maxBranchTokens)}`,
  ),
  instructionsPath: "REVIEW.md",
  instructions: "",
  source: BUILT_IN_DEFAULTS,
});

/** In-memory `State`. */
function memoryState(spent = 0): State & { usage: Map<string, Usage> } {
  const results = new Map<string, { key: string; result: unknown }>();
  const usage = new Map<string, Usage>([["feat", tokens(spent)]]);
  return {
    usage,
    readResult(branch, key, schema) {
      const saved = results.get(branch);
      if (saved?.key !== key) return Promise.resolve(undefined);
      const parsed = schema.safeParse(saved.result);
      return Promise.resolve(parsed.success ? parsed.data : undefined);
    },
    saveResult(branch, key, result) {
      results.set(branch, { key, result });
      return Promise.resolve();
    },
    readRounds: () => Promise.resolve(0),
    addRound: () => Promise.resolve(1),
    readDismissals: () => Promise.resolve([] as Dismissal[]),
    addDismissal: () => Promise.resolve(),
    readUsage: (branch) => Promise.resolve(usage.get(branch) ?? emptyUsage),
    addUsage(branch, u) {
      const total = addUsage(usage.get(branch) ?? emptyUsage, u);
      usage.set(branch, total);
      return Promise.resolve(total);
    },
  };
}

interface Setup {
  config?: LoadedConfig;
  state?: State;
  branch?: string | undefined;
  /** The reviewer's answer: its usage, or an error. */
  answer?: Usage | Error;
}

const setup = (s: Setup = {}) => {
  const requests: ReviewRequest<unknown>[] = [];
  let created = 0;
  const reviewer: Reviewer = {
    review(request) {
      requests.push(request);
      const answer = s.answer ?? tokens(10);
      if (answer instanceof Error) return Promise.reject(answer);
      return Promise.resolve({
        output: request.schema.parse(CLEAR),
        usage: answer,
      });
    },
    close: () => Promise.resolve(),
  };
  const state = s.state ?? memoryState();
  const deps: ReviewDeps = {
    createReviewer: () => {
      created++;
      return reviewer;
    },
    loadConfig: () => Promise.resolve(s.config ?? loaded()),
    branchDiff: () => Promise.resolve(DIFF),
    runGates: () => Promise.resolve({ ok: true }),
    currentBranch: () => Promise.resolve("branch" in s ? s.branch : "feat"),
    state,
  };
  return {
    requests,
    created: () => created,
    run: () => runReview({ cwd: "/repo" }, deps),
  };
};

const spentOn = async (state: State, branch = "feat") =>
  totalTokens((await state.readUsage(branch)).tokens);

describe("runCap", () => {
  it("is the lesser of max_tokens and what the branch has left", () => {
    const review = loaded(100, 1000).config.review;
    expect(runCap(review, 0)).toEqual({ maxTokens: 100, cap: "review" });
    expect(runCap(review, 950)).toEqual({ maxTokens: 50, cap: "branch" });
    expect(runCap(review, 1000)).toBeUndefined();
    expect(runCap(review, 1200)).toBeUndefined();
  });

  it("is max_tokens alone without a branch total", () => {
    expect(runCap(loaded(100, 10).config.review, undefined)).toEqual({
      maxTokens: 100,
      cap: "review",
    });
  });
});

describe("runReview counts usage per branch", () => {
  it("adds a run's usage to the branch total", async () => {
    const state = memoryState(5);
    const { run } = setup({ state, answer: tokens(10) });
    const outcome = await run();
    expect(outcome.verdict).toBe("clear");
    expect(await spentOn(state)).toBe(15);
  });

  it("adds a failed run's usage", async () => {
    const state = memoryState();
    const { run } = setup({
      state,
      answer: new ReviewerError("provider", "boom", tokens(7)),
    });
    expect((await run()).verdict).toBe("error");
    expect(await spentOn(state)).toBe(7);
  });

  it("adds nothing for a reused result", async () => {
    const state = memoryState();
    const { run } = setup({ state });
    await run();
    const again = await run();
    expect(again).toMatchObject({ reused: true, usage: emptyUsage });
    expect(await spentOn(state)).toBe(10);
  });

  it("keeps no total on a detached HEAD; the run is capped at max_tokens", async () => {
    const state = memoryState(990);
    const { run, requests } = setup({ state, branch: undefined });
    expect((await run()).verdict).toBe("clear");
    expect(requests[0]?.maxTokens).toBe(100);
    expect(await spentOn(state)).toBe(990);
  });
});

describe("runReview caps a run", () => {
  it("a branch at max_branch_tokens gets no reviewer run", async () => {
    const state = memoryState(1000);
    const { run, created } = setup({ state });
    const outcome = await run();
    expect(created()).toBe(0);
    expect(outcome.verdict).toBe("error");
    expect(outcome.error).toMatch(/max_branch_tokens \(1000\)/);
    expect(outcome.error).not.toContain("\n");
    expect(outcome.classification?.needsHuman).toBe(true);
    expect(outcome.reviewer).toEqual({
      ran: false,
      why: "over max_branch_tokens",
    });
    expect(await spentOn(state)).toBe(1000);
  });

  it("caps a run at max_tokens when the branch has more left", async () => {
    const { run, requests } = setup({ state: memoryState(100) });
    await run();
    expect(requests[0]?.maxTokens).toBe(100);
  });

  it("caps a run at what the branch has left when it is less", async () => {
    const { run, requests } = setup({ state: memoryState(960) });
    await run();
    expect(requests[0]?.maxTokens).toBe(40);
  });

  it("a review over max_tokens is error and needsHuman, with one line naming max_tokens", async () => {
    const state = memoryState();
    const { run } = setup({
      state,
      answer: new ReviewerError("token-cap", "over 100", tokens(120)),
    });
    const outcome = await run();
    expect(outcome.verdict).toBe("error");
    expect(outcome.error).toMatch(/max_tokens \(100\)/);
    expect(outcome.error).not.toMatch(/max_branch_tokens/);
    expect(outcome.error).not.toContain("\n");
    expect(outcome.classification?.needsHuman).toBe(true);
    expect(outcome.classification?.reasons.at(-1)?.text).toMatch(/max_tokens/);
    expect(outcome.usage).toEqual(tokens(120));
    expect(await spentOn(state)).toBe(120);
  });

  it("a review over what the branch had left names max_branch_tokens", async () => {
    const state = memoryState(960);
    const { run } = setup({
      state,
      answer: new ReviewerError("token-cap", "over 40", tokens(45)),
    });
    const outcome = await run();
    expect(outcome.verdict).toBe("error");
    expect(outcome.error).toMatch(/max_branch_tokens \(1000\)/);
    expect(outcome.classification?.needsHuman).toBe(true);
    expect(await spentOn(state)).toBe(1005);
  });

  it("a capped review is not saved: the next run is not reused", async () => {
    const state = memoryState();
    const { run, created } = setup({
      state,
      answer: new ReviewerError("token-cap", "over 100", tokens(120)),
    });
    await run();
    expect((await run()).reused).toBe(false);
    expect(created()).toBe(2);
  });
});
