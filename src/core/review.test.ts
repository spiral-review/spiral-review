import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  BUILT_IN_DEFAULTS,
  ConfigError,
  parseConfig,
  type Config,
  type LoadedConfig,
} from "./config.js";
import { reviewOutputSchema, type ReviewOutput } from "./findings.js";
import type { GateResult } from "./gates.js";
import type { BranchDiff, ChangedFile } from "./git.js";
import { LENS, runReview, type ReviewDeps } from "./review.js";
import {
  emptyUsage,
  ReviewerError,
  type Reviewer,
  type ReviewRequest,
  type Usage,
} from "./reviewer.js";

const usage: Usage = { ...emptyUsage, steps: 3, attempts: 1, cost: 0.5 };

const change = (path: string, before: string, after: string): ChangedFile => ({
  path,
  status: "modified",
  added: 1,
  removed: 1,
  binary: false,
  before,
  after,
  diff: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-${before}+${after}`,
});
const CODE = change(
  "src/a.ts",
  "const a = 1;\n",
  "const total = price * qty;\n",
);
const DOC = change("docs/guide.md", "old\n", "new\n");

const branch = (
  files: ChangedFile[],
  uncommitted: string[] = [],
): BranchDiff => {
  const diff = files.map((f) => f.diff).join("");
  return {
    base: "origin/main",
    mergeBase: "m".repeat(40),
    head: "h".repeat(40),
    files,
    diff,
    hash: `hash:${String(diff.length)}`,
    uncommitted,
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

interface FakeReviewer extends Reviewer {
  readonly requests: ReviewRequest<unknown>[];
  closed: number;
}
const fakeReviewer = (
  answer: ReviewOutput | Error = { findings: [], decisions: [] },
): FakeReviewer => {
  const fake: FakeReviewer = {
    requests: [],
    closed: 0,
    review<T>(request: ReviewRequest<T>) {
      fake.requests.push(request);
      if (answer instanceof Error) return Promise.reject(answer);
      return Promise.resolve({ output: request.schema.parse(answer), usage });
    },
    close() {
      fake.closed++;
      return Promise.resolve();
    },
  };
  return fake;
};

interface Setup {
  diff?: BranchDiff;
  config?: LoadedConfig | Error;
  gates?: GateResult | Error;
  reviewer?: FakeReviewer;
}
const run = async (s: Setup = {}) => {
  const reviewer = s.reviewer ?? fakeReviewer();
  const gateCalls: { commands: readonly string[]; timeoutMs: number }[] = [];
  const configs: Config[] = [];
  const deps: ReviewDeps = {
    createReviewer: (config) => {
      configs.push(config);
      return reviewer;
    },
    loadConfig: () =>
      s.config instanceof Error
        ? Promise.reject(s.config)
        : Promise.resolve(s.config ?? loaded()),
    branchDiff: () => Promise.resolve(s.diff ?? branch([CODE])),
    runGates: (commands, options) => {
      gateCalls.push({ commands, timeoutMs: options.timeoutMs });
      return s.gates instanceof Error
        ? Promise.reject(s.gates)
        : Promise.resolve(s.gates ?? { ok: true });
    },
    // No saved state: reuse and dismissals are review-reuse.test.ts's.
    currentBranch: () => Promise.resolve(undefined),
  };
  const result = await runReview({ cwd: "/repo" }, deps);
  return { result, reviewer, gateCalls, configs };
};

describe("runReview gates", () => {
  it("runs the configured gates with their timeout before the reviewer", async () => {
    const { result, gateCalls } = await run({
      config: loaded(
        "gates = ['pnpm lint', 'pnpm test']\ngate_timeout_ms = 1234\n[review]\nmodel = 'p/m'",
      ),
    });
    expect(gateCalls).toEqual([
      { commands: ["pnpm lint", "pnpm test"], timeoutMs: 1234 },
    ]);
    expect(result.gates).toEqual({ ok: true });
    expect(result.verdict).toBe("clear");
  });

  it("a failing gate is verdict blocking with its tail and no reviewer run", async () => {
    const gates: GateResult = {
      ok: false,
      command: "pnpm test",
      exitCode: 1,
      timedOut: false,
      tail: "FAIL src/a.test.ts\n",
    };
    const { result, reviewer } = await run({ gates });
    expect(result.verdict).toBe("blocking");
    expect(result.gates).toEqual(gates);
    expect(reviewer.requests).toEqual([]);
    expect(result.reviewer).toEqual({
      ran: false,
      why: "gate failed: pnpm test",
    });
    expect(result.findings).toEqual([]);
    expect(result.classification?.tier).toBe("standard");
  });

  it("a gate that can't start is verdict error with one line, not blocking", async () => {
    const { result, reviewer } = await run({
      gates: new Error("spawn /bin/sh ENOENT\nmore"),
    });
    expect(result.verdict).toBe("error");
    expect(result.error).toBe("gates: spawn /bin/sh ENOENT");
    expect(reviewer.requests).toEqual([]);
  });
});

describe("runReview trivial", () => {
  it("a trivial diff runs no reviewer and is clear", async () => {
    const { result, reviewer } = await run({ diff: branch([DOC]) });
    expect(result.classification?.tier).toBe("trivial");
    expect(result.verdict).toBe("clear");
    expect(result.reviewer).toEqual({ ran: false, why: "trivial" });
    expect(reviewer.requests).toEqual([]);
    expect(reviewer.closed).toBe(0);
  });

  it("a trivial diff is clear without `review.model`", async () => {
    const { result } = await run({ diff: branch([DOC]), config: loaded("") });
    expect(result.verdict).toBe("clear");
  });

  it("a non-trivial diff with no code to review runs no reviewer and is clear", async () => {
    const plan = change("docs/plans/009_x.md", "- a\n", "- b\n");
    const { result, reviewer } = await run({ diff: branch([plan]) });
    expect(result.classification?.tier).toBe("standard");
    expect(result.selection?.docs).toEqual(["docs/plans/009_x.md"]);
    expect(result.verdict).toBe("clear");
    expect(result.reviewer).toEqual({ ran: false, why: "no code to review" });
    expect(reviewer.requests).toEqual([]);
  });
});

describe("runReview standard", () => {
  it("runs the reviewer once on the selected diff with the instructions file", async () => {
    const reviewer = fakeReviewer();
    const { result, configs } = await run({
      reviewer,
      diff: branch([DOC, CODE]),
      config: loaded(
        "[review]\nmodel = 'prov/model-1'\nmax_tokens = 777",
        "Check money math.",
      ),
    });
    expect(reviewer.requests).toHaveLength(1);
    const req = reviewer.requests[0];
    expect(req?.diff).toBe(CODE.diff);
    expect(req?.diff).not.toContain("docs/guide.md");
    expect(req?.model).toBe("prov/model-1");
    expect(req?.cwd).toBe("/repo");
    expect(req?.maxTokens).toBe(777);
    expect(req?.schema).toBe(reviewOutputSchema);
    expect(req?.instructions.startsWith(LENS)).toBe(true);
    expect(req?.instructions).toContain("REVIEW.md");
    expect(req?.instructions).toContain("Check money math.");
    expect(configs[0]?.review.model).toBe("prov/model-1");
    expect(reviewer.closed).toBe(1);
    expect(result.reviewer).toEqual({ ran: true });
    expect(result.usage).toEqual(usage);
    expect(result.verdict).toBe("clear");
    expect(result.selection?.code).toEqual({
      reviewed: 1,
      total: 1,
      partial: false,
    });
    expect(result).toMatchObject({ base: "origin/main", head: "h".repeat(40) });
  });

  it("every code file over `max_diff_bytes` is verdict error, never clear, with no reviewer run", async () => {
    const big = change("src/big.ts", "a\n", `${"x".repeat(300)}\n`);
    const { result, reviewer } = await run({
      diff: branch([big, DOC]),
      config: loaded("[review]\nmodel = 'p/m'\nmax_diff_bytes = 200"),
    });
    expect(result.verdict).toBe("error");
    expect(result.error).toBe(
      "nothing reviewed: every code file is over max_diff_bytes (200 bytes)",
    );
    expect(result.reviewer).toEqual({ ran: false, why: "over max_diff_bytes" });
    expect(result.selection?.code).toEqual({
      reviewed: 0,
      total: 1,
      partial: true,
    });
    expect(reviewer.requests).toEqual([]);
  });

  it("only lockfiles, generated or skipped code is clear with no reviewer run", async () => {
    const lock = change("pnpm-lock.yaml", "a: 1\n", "a: 2\n");
    const { result, reviewer } = await run({ diff: branch([lock]) });
    expect(result.classification?.tier).not.toBe("trivial");
    expect(result.verdict).toBe("clear");
    expect(result.reviewer).toEqual({ ran: false, why: "no code to review" });
    expect(reviewer.requests).toEqual([]);
  });

  it("names files left out for size so the reviewer may read them", async () => {
    const big = change("src/big.ts", "a\n", `${"x".repeat(300)}\n`);
    const reviewer = fakeReviewer();
    await run({
      reviewer,
      diff: branch([CODE, big]),
      config: loaded("[review]\nmodel = 'p/m'\nmax_diff_bytes = 200"),
    });
    expect(reviewer.requests[0]?.instructions).toContain("src/big.ts");
    expect(reviewer.requests[0]?.diff).toBe(CODE.diff);
  });

  it("ADR-003 D3: is blocking on a blocking finding", async () => {
    const { result } = await run({
      reviewer: fakeReviewer({ findings: [finding()], decisions: [] }),
    });
    expect(result.verdict).toBe("blocking");
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({ cited: true, blocking: true });
    expect(result.findings[0]?.id).toMatch(/^F-[0-9a-f]{6}$/);
  });

  it("ADR-003 D3: is clear when no finding is blocking, and keeps them", async () => {
    const answer: ReviewOutput = {
      findings: [
        finding({ preExisting: true }),
        finding({ severity: "major", confidence: "medium" }),
        finding({ failureScenario: null }),
        finding({ quote: "not in the file at all" }),
        finding({ severity: "minor", category: "maintainability" }),
      ],
      decisions: [
        { title: "Change the pricing API?", why: "Public contract." },
      ],
    };
    const { result } = await run({ reviewer: fakeReviewer(answer) });
    expect(result.verdict).toBe("clear");
    expect(result.findings.length).toBeGreaterThan(0);
    expect(result.findings.every((f) => !f.blocking)).toBe(true);
    expect(result.decisions).toEqual(answer.decisions);
  });

  it("reports the uncommitted paths left out", async () => {
    const { result } = await run({ diff: branch([CODE], ["wip.ts"]) });
    expect(result.uncommitted).toEqual(["wip.ts"]);
  });
});

describe("runReview fails open", () => {
  it("`review.model` unset is verdict error with one line and no reviewer run", async () => {
    const { result, reviewer } = await run({ config: loaded("") });
    expect(result.verdict).toBe("error");
    expect(result.error).toMatch(/^review\.model is not set: .*\[review\]/);
    expect(result.error).not.toContain("\n");
    expect(reviewer.requests).toEqual([]);
  });

  it("a reviewer error is verdict error with one line and its usage", async () => {
    const reviewer = fakeReviewer(
      new ReviewerError("rate-limit", "429 slow down\ndetails", usage),
    );
    const { result } = await run({ reviewer });
    expect(result.verdict).toBe("error");
    expect(result.error).toBe("reviewer rate-limit: 429 slow down");
    expect(result.usage).toEqual(usage);
    expect(result.reviewer).toEqual({ ran: true });
    expect(reviewer.closed).toBe(1);
  });

  it("any thrown error is verdict error with one line", async () => {
    const config = await run({
      config: new ConfigError(".spiral-review.toml: bad\nline 2"),
    });
    expect(config.result.verdict).toBe("error");
    expect(config.result.error).toBe(".spiral-review.toml: bad");

    const reviewer = fakeReviewer(new TypeError("boom"));
    const thrown = await run({ reviewer });
    expect(thrown.result).toMatchObject({ verdict: "error", error: "boom" });

    const failing: ReviewDeps = {
      createReviewer: () => {
        throw new Error("no runner");
      },
      loadConfig: () => Promise.resolve(loaded()),
      branchDiff: () =>
        Promise.reject(new Error("git diff: unexpected output")),
      runGates: () => Promise.resolve({ ok: true }),
      currentBranch: () => Promise.resolve(undefined),
    };
    const diff = await runReview({ cwd: "/repo" }, failing);
    expect(diff).toMatchObject({
      verdict: "error",
      error: "git diff: unexpected output",
    });
    expect(diff.findings).toEqual([]);

    const factory = await runReview(
      { cwd: "/repo" },
      { ...failing, branchDiff: () => Promise.resolve(branch([CODE])) },
    );
    expect(factory).toMatchObject({ verdict: "error", error: "no runner" });
  });
});

describe("runReview in a git repo", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "spiral-review-")));
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });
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
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };

  it("reviews the committed branch diff with the repo's config, gates and REVIEW.md", async () => {
    git("init", "-q", "-b", "main");
    write("src/a.ts", "export const a = 1;\n");
    write(
      ".spiral-review.toml",
      "gates = ['test -f src/a.ts']\n[review]\nmodel = 'p/m'\n",
    );
    write("REVIEW.md", "Repo rules.\n");
    git("add", "-A");
    git("commit", "-qm", "init");
    git("checkout", "-qb", "feat");
    write("src/a.ts", "export const total = price * qty;\n");
    git("commit", "-qam", "change");
    write("wip.ts", "x\n");

    const reviewer = fakeReviewer({
      findings: [finding({ quote: "export const total = price * qty;" })],
      decisions: [],
    });
    const result = await runReview(
      { cwd: root, base: "main" },
      { createReviewer: () => reviewer },
    );
    expect(result.verdict).toBe("blocking");
    expect(result.uncommitted).toEqual(["wip.ts"]);
    expect(result.classification?.configSource).toBe(".spiral-review.toml");
    expect(reviewer.requests[0]?.diff).toContain("+export const total");
    expect(reviewer.requests[0]?.instructions).toContain("Repo rules.");
    expect(result.head).toBe(git("rev-parse", "HEAD").trim());
  });
});
