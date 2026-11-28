import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createProgram } from "../cli.js";
import type { ReviewOutput } from "../core/findings.js";
import type { ReviewOutcome } from "../core/review.js";
import {
  emptyUsage,
  type Reviewer,
  type ReviewRequest,
} from "../core/reviewer.js";
import { STATE_DIR } from "../core/state.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "spiral-cmd-review-")));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "init.defaultBranch=main",
      ...args,
    ],
    { cwd, encoding: "utf8" },
  );
const write = (repo: string, path: string, text: string) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
};
const commit = (repo: string) => {
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "c");
};

const CONFIG = "[review]\nmodel = 'p/m'\n";
const CODE = "export const total = price * qty;\n";

let n = 0;
/** A clone on branch `feature`, one commit changing `src/a.ts` past `origin/main`, which holds `config`. */
function repo(config = CONFIG): string {
  const id = String(n++);
  const seed = join(root, `seed${id}`);
  const remote = join(root, `remote${id}.git`);
  const dir = join(root, `repo${id}`);
  mkdirSync(seed);
  git(seed, "init", "-q");
  write(seed, ".spiral-review.toml", config);
  write(seed, "src/a.ts", "export const total = 0;\n");
  commit(seed);
  git(root, "clone", "-q", "--bare", seed, remote);
  git(root, "clone", "-q", remote, dir);
  git(dir, "switch", "-qc", "feature");
  write(dir, "src/a.ts", CODE);
  commit(dir);
  return dir;
}

const blocking: ReviewOutput["findings"][number] = {
  file: "src/a.ts",
  line: 1,
  quote: "export const total = price * qty;",
  category: "correctness",
  title: "Total ignores discounts",
  body: "Discounts are dropped.",
  failureScenario: "A discounted cart is overcharged.",
  severity: "critical",
  confidence: "high",
  preExisting: false,
};

interface Fake extends Reviewer {
  readonly requests: ReviewRequest<unknown>[];
}
const fakeReviewer = (
  answer: ReviewOutput | Error = { findings: [], decisions: [] },
): Fake => {
  const fake: Fake = {
    requests: [],
    review<T>(request: ReviewRequest<T>) {
      fake.requests.push(request);
      if (answer instanceof Error) return Promise.reject(answer);
      return Promise.resolve({
        output: request.schema.parse(answer),
        usage: { ...emptyUsage, attempts: 1 },
      });
    },
    close: () => Promise.resolve(),
  };
  return fake;
};

/** Runs the registered `review` command in `cwd`. */
async function review(
  cwd: string,
  args: string[] = [],
  reviewer: Fake = fakeReviewer(),
  during?: () => Promise<void>,
) {
  const out: string[] = [];
  const err: string[] = [];
  let code: number | undefined;
  const run = createProgram({
    cwd,
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    exit: (c) => {
      code = c;
    },
    review: { createReviewer: () => reviewer },
  }).parseAsync(["review", ...args], { from: "user" });
  await during?.();
  await run;
  return { stdout: out.join("\n"), stderr: err.join("\n"), code, reviewer };
}

const saved = (dir: string) =>
  join(dir, STATE_DIR, "branches", "feature", "result.json");

describe("spiral-review review", () => {
  it("clear: one status line, exit 0, result saved under .spiral-review/", async () => {
    const dir = repo();
    const { stdout, code, reviewer } = await review(dir);
    expect(code).toBe(0);
    expect(stdout.split("\n")).toHaveLength(1);
    expect(stdout).toMatch(/^spiral-review: clear · code · .* · standard/);
    expect(stdout).toContain("reviewed 1/1 files");
    expect(reviewer.requests).toHaveLength(1);
    expect(existsSync(saved(dir))).toBe(true);
  });

  it("reviews the branch against the remote's default branch, or --base", async () => {
    const dir = repo();
    const byDefault = JSON.parse(
      (await review(dir, ["--json"])).stdout,
    ) as ReviewOutcome;
    expect(byDefault.base).toBe("origin/main");
    expect(byDefault.selection?.included.map((f) => f.path)).toEqual([
      "src/a.ts",
    ]);

    git(dir, "branch", "dev");
    write(dir, "src/b.ts", "export const b = 1;\n");
    commit(dir);
    const { stdout, reviewer } = await review(dir, ["--json", "--base", "dev"]);
    const outcome = JSON.parse(stdout) as ReviewOutcome;
    expect(outcome.base).toBe("dev");
    expect(outcome.selection?.included.map((f) => f.path)).toEqual([
      "src/b.ts",
    ]);
    expect(reviewer.requests[0]?.diff).not.toContain("src/a.ts");
  });

  it("runs from a subdirectory at the repo's top level", async () => {
    const dir = repo();
    const { code } = await review(join(dir, "src"));
    expect(code).toBe(0);
    expect(existsSync(saved(dir))).toBe(true);
  });

  it("blocking: each finding's ID, place, title and failure scenario, how to verify, fix or dismiss; exit 1", async () => {
    const dir = repo();
    const { stdout, code } = await review(
      dir,
      [],
      fakeReviewer({ findings: [blocking], decisions: [] }),
    );
    expect(code).toBe(1);
    const outcome = JSON.parse(
      (await review(dir, ["--json"])).stdout,
    ) as ReviewOutcome;
    const id = outcome.findings[0]?.id ?? "";
    expect(id).toMatch(/^F-[0-9a-f]{6}$/);
    expect(stdout).toMatch(/^spiral-review: blocking · /);
    expect(stdout).toContain(
      `${id} src/a.ts:1: Total ignores discounts\n  Failure: A discounted cart is overcharged.`,
    );
    expect(stdout).toMatch(/Verify each finding/);
    expect(stdout).toMatch(/Fix a real one/);
    expect(stdout).toContain('spiral-review dismiss <id> "<reason>"');
  });

  it("strips control characters from reviewer text", async () => {
    const dir = repo();
    const { stdout } = await review(
      dir,
      [],
      fakeReviewer({
        findings: [{ ...blocking, title: "Bad\u001b[2J\ntitle" }],
        decisions: [],
      }),
    );
    expect(stdout).toContain(": Bad [2J title\n");
    expect(stdout).not.toContain("\u001b");
  });

  it("a failing gate blocks with its command and output tail, and runs no reviewer", async () => {
    const dir = repo(`gates = ["echo boom; exit 2"]\n${CONFIG}`);
    const { stdout, code, reviewer } = await review(dir);
    expect(code).toBe(1);
    expect(stdout).toContain("Gate failed: echo boom; exit 2 (exit 2)\nboom");
    expect(reviewer.requests).toHaveLength(0);
  });

  it("--json prints the result", async () => {
    const dir = repo();
    const { stdout, code } = await review(
      dir,
      ["--json"],
      fakeReviewer({ findings: [blocking], decisions: [] }),
    );
    expect(code).toBe(1);
    const outcome = JSON.parse(stdout) as ReviewOutcome;
    expect(outcome).toMatchObject({
      verdict: "blocking",
      branch: "feature",
      findings: [{ title: "Total ignores discounts", blocking: true }],
    });
  });

  it("error is one line and exit 0 (R7): model unset, reviewer failure", async () => {
    const unset = await review(repo("[review]\n"));
    expect(unset.code).toBe(0);
    expect(unset.stdout).toMatch(
      /^spiral-review: error, not blocking: review\.model is not set[^\n]*$/,
    );

    const dir = repo();
    const failed = await review(dir, [], fakeReviewer(new Error("boom\nmore")));
    expect(failed.code).toBe(0);
    expect(failed.stdout).toBe("spiral-review: error, not blocking: boom");
    expect(existsSync(saved(dir))).toBe(false);
  });

  it("says in one line that uncommitted changes are left out", async () => {
    const dir = repo();
    write(dir, "src/new.ts", "x\n");
    const { stdout } = await review(dir);
    const lines = stdout.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(
      "spiral-review: 1 uncommitted file left out (commit to review): src/new.ts",
    );
  });

  it("SIGINT aborts: the running gate's process group is killed, nothing saved, exit 130", async () => {
    const pidFile = join(root, `gate${String(n)}.pid`);
    const dir = repo(
      `gates = ["sleep 30 & echo $! > ${pidFile}; wait"]\n${CONFIG}`,
    );
    const listeners = process.listenerCount("SIGINT");
    const started = Date.now();
    const { stdout, stderr, code } = await review(
      dir,
      [],
      fakeReviewer(),
      async () => {
        while (!existsSync(pidFile) || readFileSync(pidFile, "utf8") === "")
          await new Promise((r) => setTimeout(r, 10));
        process.emit("SIGINT", "SIGINT");
      },
    );
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(code).toBe(130);
    expect(stdout).toBe("");
    expect(stderr).toBe("spiral-review: interrupted");
    expect(existsSync(saved(dir))).toBe(false);
    const child = Number(readFileSync(pidFile, "utf8"));
    await new Promise((r) => setTimeout(r, 50));
    expect(() => process.kill(child, 0)).toThrow();
    expect(process.listenerCount("SIGINT")).toBe(listeners);
  });
});
