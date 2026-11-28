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

const root = realpathSync(mkdtempSync(join(tmpdir(), "spiral-cmd-dismiss-")));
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

let n = 0;
/** A clone on branch `feature`, one commit changing `src/a.ts` past `origin/main`. */
function repo(): string {
  const id = String(n++);
  const seed = join(root, `seed${id}`);
  const remote = join(root, `remote${id}.git`);
  const dir = join(root, `repo${id}`);
  mkdirSync(seed);
  git(seed, "init", "-q");
  write(seed, ".spiral-review.toml", "[review]\nmodel = 'p/m'\n");
  write(seed, "src/a.ts", "export const total = 0;\n");
  commit(seed);
  git(root, "clone", "-q", "--bare", seed, remote);
  git(root, "clone", "-q", remote, dir);
  git(dir, "switch", "-qc", "feature");
  write(dir, "src/a.ts", "export const total = price * qty;\n");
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
const fakeReviewer = (answer: ReviewOutput): Fake => {
  const fake: Fake = {
    requests: [],
    review<T>(request: ReviewRequest<T>) {
      fake.requests.push(request);
      return Promise.resolve({
        output: request.schema.parse(answer),
        usage: { ...emptyUsage, attempts: 1 },
      });
    },
    close: () => Promise.resolve(),
  };
  return fake;
};

/** Runs a registered command in `cwd`. */
async function run(
  cwd: string,
  args: string[],
  reviewer: Fake = fakeReviewer({ findings: [], decisions: [] }),
) {
  const out: string[] = [];
  const err: string[] = [];
  let code: number | undefined;
  await createProgram({
    cwd,
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    exit: (c) => {
      code = c;
    },
    review: { createReviewer: () => reviewer },
  }).parseAsync(args, { from: "user" });
  return { stdout: out.join("\n"), stderr: err.join("\n"), code, reviewer };
}

const dismissals = (dir: string, branch = "feature") =>
  join(dir, STATE_DIR, "branches", branch, "dismissals.json");

describe("spiral-review dismiss", () => {
  it("saves the dismissal for the current branch, reason trimmed", async () => {
    const dir = repo();
    const { stdout, stderr, code } = await run(join(dir, "src"), [
      "dismiss",
      "F-1a2b3c",
      "  prices are net of discounts  ",
    ]);
    expect([code, stderr]).toEqual([0, ""]);
    expect(stdout).toBe("spiral-review: dismissed F-1a2b3c on feature");
    expect(JSON.parse(readFileSync(dismissals(dir), "utf8"))).toEqual([
      { id: "F-1a2b3c", reason: "prices are net of discounts" },
    ]);
  });

  it("an empty or whitespace-only reason is an error, exit 1, nothing saved", async () => {
    const dir = repo();
    for (const reason of ["", " \n\t "]) {
      const { stdout, stderr, code } = await run(dir, [
        "dismiss",
        "F-1a2b3c",
        reason,
      ]);
      expect(code).toBe(1);
      expect(stdout).toBe("");
      expect(stderr).toBe(
        "spiral-review dismiss: the reason must not be empty",
      );
    }
    expect(existsSync(dismissals(dir))).toBe(false);
  });

  it("a malformed ID is an error, exit 1", async () => {
    const dir = repo();
    const { stderr, code } = await run(dir, ["dismiss", "1a2b3c", "wrong"]);
    expect(code).toBe(1);
    expect(stderr).toMatch(/^spiral-review dismiss: not a finding ID: /);
    expect(existsSync(dismissals(dir))).toBe(false);
  });

  it("a detached HEAD is an error, exit 1, nothing saved", async () => {
    const dir = repo();
    git(dir, "switch", "-q", "--detach");
    const { stderr, code } = await run(dir, ["dismiss", "F-1a2b3c", "wrong"]);
    expect(code).toBe(1);
    expect(stderr).toBe(
      "spiral-review dismiss: HEAD is detached; dismissals are per branch",
    );
    expect(existsSync(join(dir, STATE_DIR))).toBe(false);
  });

  it("the next review of the unchanged diff runs no reviewer and doesn't block on that ID", async () => {
    const dir = repo();
    const first = await run(
      dir,
      ["review", "--json"],
      fakeReviewer({ findings: [blocking], decisions: [] }),
    );
    expect(first.code).toBe(1);
    const id = (JSON.parse(first.stdout) as ReviewOutcome).findings[0]?.id;
    expect(id).toMatch(/^F-[0-9a-f]{6}$/);

    expect((await run(dir, ["dismiss", id ?? "", "net prices"])).code).toBe(0);

    const next = await run(dir, ["review"]);
    expect(next.reviewer.requests).toHaveLength(0);
    expect(next.code).toBe(0);
    expect(next.stdout).toMatch(
      /^spiral-review: clear · .* · 1 dismissed · reused$/,
    );

    const json = await run(dir, ["review", "--json"]);
    expect(JSON.parse(json.stdout)).toMatchObject({
      verdict: "clear",
      findings: [],
      rejected: [{ id, reason: "net prices" }],
    });
  });
});
