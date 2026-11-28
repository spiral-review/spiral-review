import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUILT_IN_DEFAULTS, parseConfig, type LoadedConfig } from "./config.js";
import type { ReviewOutput } from "./findings.js";
import type { GateResult } from "./gates.js";
import type { BranchDiff, ChangedFile } from "./git.js";
import { runReview, type ReviewDeps } from "./review.js";
import {
  emptyUsage,
  ReviewerError,
  type Reviewer,
  type Usage,
} from "./reviewer.js";
import { openState, STATE_DIR } from "./state.js";

const usage: Usage = { ...emptyUsage, steps: 2, attempts: 1 };

const change = (path: string, after: string): ChangedFile => ({
  path,
  status: "modified",
  added: 1,
  removed: 1,
  binary: false,
  before: "const a = 1;\n",
  after,
  diff: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-const a = 1;\n+${after}`,
});
const CODE = change("src/a.ts", "const total = price * qty;\n");

const branch = (files: ChangedFile[] = [CODE]): BranchDiff => {
  const diff = files.map((f) => f.diff).join("");
  return {
    base: "origin/main",
    mergeBase: "m".repeat(40),
    head: "h".repeat(40),
    files,
    diff,
    hash: `hash:${diff}`,
    uncommitted: [],
  };
};

const loaded = (
  toml = "[review]\nmodel = 'p/m'",
  instructions = "",
): LoadedConfig => ({
  config: parseConfig(toml),
  instructionsPath: "REVIEW.md",
  instructions,
  source: BUILT_IN_DEFAULTS,
});

const finding = (over: Partial<ReviewOutput["findings"][number]> = {}) => ({
  file: "src/a.ts",
  line: 1,
  quote: "const total = price * qty;",
  category: "correctness" as const,
  title: "Total ignores discounts",
  body: "Discounts are dropped.",
  failureScenario: "A discounted cart is overcharged.",
  severity: "critical" as const,
  confidence: "high" as const,
  preExisting: false,
  ...over,
});
const BLOCKING: ReviewOutput = { findings: [finding()], decisions: [] };

let root: string;
const git = (...args: string[]) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd: root, encoding: "utf8" },
  );

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "spiral-reuse-")));
  git("init", "-q", "-b", "feat");
  git("commit", "-q", "--allow-empty", "-m", "init");
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

interface Setup {
  diff?: BranchDiff;
  config?: LoadedConfig;
  gates?: GateResult;
  answer?: ReviewOutput | Error;
}

/** Runs against a real `.spiral-review/` in `root` and the real current branch; counts gate and reviewer runs. */
const counters = () => {
  const calls = { gates: 0, reviews: 0 };
  const run = (s: Setup = {}) => {
    const reviewer: Reviewer = {
      review(request) {
        calls.reviews++;
        const answer = s.answer ?? BLOCKING;
        if (answer instanceof Error) return Promise.reject(answer);
        return Promise.resolve({ output: request.schema.parse(answer), usage });
      },
      close: () => Promise.resolve(),
    };
    const deps: ReviewDeps = {
      createReviewer: () => reviewer,
      loadConfig: () => Promise.resolve(s.config ?? loaded()),
      branchDiff: () => Promise.resolve(s.diff ?? branch()),
      runGates: () => {
        calls.gates++;
        return Promise.resolve(s.gates ?? { ok: true });
      },
    };
    return runReview({ cwd: root }, deps);
  };
  return { calls, run };
};

describe("runReview reuses a saved result (R8)", () => {
  it("an unchanged diff and config runs no gate and no reviewer", async () => {
    const { calls, run } = counters();
    const first = await run();
    expect(first).toMatchObject({ verdict: "blocking", reused: false });
    expect(calls).toEqual({ gates: 1, reviews: 1 });

    const second = await run();
    expect(calls).toEqual({ gates: 1, reviews: 1 });
    expect(second.reused).toBe(true);
    expect(second.verdict).toBe("blocking");
    expect(second.findings).toEqual(first.findings);
    expect(second.gates).toEqual({ ok: true });
    expect(second.reviewer).toEqual({ ran: true });
    expect(second.usage).toEqual(emptyUsage);
    expect(second.classification).toEqual(first.classification);
    expect(second.branch).toBe("feat");
  });

  it("a changed config, instructions file or diff runs the gates and reviewer again", async () => {
    const { calls, run } = counters();
    await run();
    await run({ config: loaded("[review]\nmodel = 'p/other'") });
    expect(calls).toEqual({ gates: 2, reviews: 2 });
    await run({ config: loaded("[review]\nmodel = 'p/other'", "New rule.") });
    expect(calls).toEqual({ gates: 3, reviews: 3 });
    await run({
      config: loaded("[review]\nmodel = 'p/other'", "New rule."),
      diff: branch([change("src/a.ts", "const total = 2;\n")]),
    });
    expect(calls).toEqual({ gates: 4, reviews: 4 });
  });

  it("a result without a reviewer run is reused too", async () => {
    const { calls, run } = counters();
    const lock = branch([change("pnpm-lock.yaml", "a: 2\n")]);
    expect((await run({ diff: lock })).verdict).toBe("clear");
    const again = await run({ diff: lock });
    expect(again).toMatchObject({ verdict: "clear", reused: true });
    expect(again.reviewer).toEqual({ ran: false, why: "no code to review" });
    expect(calls).toEqual({ gates: 1, reviews: 0 });
  });

  it("an unchanged diff whose gate failed runs no gate and is still blocking with the same tail", async () => {
    const { calls, run } = counters();
    const failed: GateResult = {
      ok: false,
      command: "pnpm test",
      exitCode: 1,
      timedOut: false,
      tail: "FAIL src/a.test.ts\n",
    };
    expect((await run({ gates: failed })).verdict).toBe("blocking");
    expect(calls).toEqual({ gates: 1, reviews: 0 });

    const again = await run({ gates: { ok: true } });
    expect(calls).toEqual({ gates: 1, reviews: 0 });
    expect(again).toMatchObject({ verdict: "blocking", reused: true });
    expect(again.gates).toEqual(failed);
    expect(again.reviewer).toEqual({
      ran: false,
      why: "gate failed: pnpm test",
    });
  });

  it("an error is not saved: the next run runs again", async () => {
    const { calls, run } = counters();
    const error = await run({
      answer: new ReviewerError("provider", "offline", emptyUsage),
    });
    expect(error.verdict).toBe("error");
    expect(calls).toEqual({ gates: 1, reviews: 1 });

    expect((await run()).reused).toBe(false);
    expect(calls).toEqual({ gates: 2, reviews: 2 });
  });

  it("detached HEAD keeps no state: no reuse and nothing saved", async () => {
    git("checkout", "-q", "--detach");
    const { calls, run } = counters();
    await run();
    const second = await run();
    expect(second.reused).toBe(false);
    expect(second.branch).toBeUndefined();
    expect(calls).toEqual({ gates: 2, reviews: 2 });
    expect(existsSync(join(root, STATE_DIR))).toBe(false);
  });
});

describe("runReview applies dismissals on every run (ADR-003 D5)", () => {
  it("a dismissed ID stops blocking on a reused result and is kept as rejected with its reason", async () => {
    const { calls, run } = counters();
    const first = await run();
    const id = first.findings[0]?.id ?? "";
    expect(first.verdict).toBe("blocking");
    expect(first.rejected).toEqual([]);

    await openState(root).addDismissal("feat", {
      id,
      reason: "Discounts are applied upstream.",
    });
    const second = await run();
    expect(second.reused).toBe(true);
    expect(calls).toEqual({ gates: 1, reviews: 1 });
    expect(second.verdict).toBe("clear");
    expect(second.findings).toEqual([]);
    expect(second.rejected).toEqual([
      { ...first.findings[0], reason: "Discounts are applied upstream." },
    ]);

    // The saved result keeps the finding: dismissals are applied, not saved.
    const saved = readFileSync(
      join(root, STATE_DIR, "branches", "feat", "result.json"),
      "utf8",
    );
    expect(saved).toContain(id);
  });

  it("a dismissed ID stops blocking on a fresh run, and other findings still block", async () => {
    const { run } = counters();
    const other = finding({
      quote: "price * qty",
      category: "security",
      title: "Other",
    });
    const first = await run({
      answer: { findings: [finding()], decisions: [] },
    });
    const id = first.findings[0]?.id ?? "";
    await openState(root).addDismissal("feat", { id, reason: "Not a bug." });

    const config = loaded("[review]\nmodel = 'p/new'");
    const fresh = await run({ config });
    expect(fresh).toMatchObject({ verdict: "clear", reused: false });
    expect(fresh.rejected.map((f) => [f.id, f.reason])).toEqual([
      [id, "Not a bug."],
    ]);

    const both = await run({
      config: loaded("[review]\nmodel = 'p/both'"),
      answer: { findings: [finding(), other], decisions: [] },
    });
    expect(both.verdict).toBe("blocking");
    expect(both.findings.map((f) => f.title)).toEqual(["Other"]);
    expect(both.rejected.map((f) => f.id)).toEqual([id]);
  });

  it("dismissals belong to their branch", async () => {
    const { run } = counters();
    const first = await run();
    await openState(root).addDismissal("other", {
      id: first.findings[0]?.id ?? "",
      reason: "Elsewhere.",
    });
    const second = await run();
    expect(second.verdict).toBe("blocking");
    expect(second.rejected).toEqual([]);
  });
});

describe("runReview decisions", () => {
  const answer: ReviewOutput = {
    findings: [],
    decisions: [{ title: "Change the pricing API?", why: "Public contract." }],
  };

  it("a reviewer decision sets needsHuman with its reason, a reused result included", async () => {
    const { calls, run } = counters();
    for (const reused of [false, true]) {
      const result = await run({ answer });
      expect(result.reused).toBe(reused);
      expect(result.verdict).toBe("clear");
      expect(result.decisions).toEqual(answer.decisions);
      expect(result.classification?.needsHuman).toBe(true);
      expect(result.classification?.reasons).toContainEqual({
        source: "rule",
        text: "needs-human: decision: Change the pricing API?",
      });
    }
    expect(calls).toEqual({ gates: 1, reviews: 1 });
  });

  it("no decisions leave needsHuman as classified", async () => {
    const { run } = counters();
    const result = await run({ answer: { findings: [], decisions: [] } });
    expect(result.classification?.needsHuman).toBe(false);
  });
});
