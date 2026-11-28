import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createProgram } from "../cli.js";
import type { ReviewOutput } from "../core/findings.js";
import { DIGEST_MARKER, type GhRunner } from "../core/github.js";
import {
  emptyUsage,
  type Reviewer,
  type ReviewRequest,
} from "../core/reviewer.js";
import { STATE_DIR } from "../core/state.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "spiral-cmd-pr-")));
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
const head = (repo: string) => git(repo, "rev-parse", "HEAD").trim();

const CONFIG = "[review]\nmodel = 'p/m'\n";
const CODE = "export const total = price * qty;\n";

let n = 0;
/** A clone on branch `feature` past `origin/main`, which holds `config` and `src/a.ts`; `change` makes the branch's commit. */
function repo(
  change: (dir: string) => void = (dir) => {
    write(dir, "src/a.ts", CODE);
  },
  config = CONFIG,
): string {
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
  change(dir);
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

interface StatusPost {
  readonly sha: string;
  readonly state: string;
  readonly context: string;
  readonly description: string;
  readonly target_url?: string;
}

interface Comment {
  id: number;
  body: string;
  html_url: string;
  /** Written by another identity: editing it is HTTP 403. */
  foreign?: boolean;
}

/** An in-memory GitHub behind a fake `gh`: one repo, the PR of branch `feature` when `pr` is set. */
function fakeGh(pr?: { headSha: string; base?: string }) {
  const gh = {
    calls: [] as (readonly string[])[],
    comments: [] as Comment[],
    labels: [] as string[],
    statuses: [] as StatusPost[],
    /** A call matching it fails with HTTP 502. */
    failOn: undefined as ((args: readonly string[]) => boolean) | undefined,
    run: undefined as unknown as GhRunner,
  };
  const ok = (value: unknown) => ({
    code: 0,
    stdout: JSON.stringify(value),
    stderr: "",
  });
  const fail = (code: number) => ({
    code: 1,
    stdout: "",
    stderr: `gh: request failed (HTTP ${String(code)})\n`,
  });
  gh.run = (args, input) => {
    gh.calls.push(args);
    if (gh.failOn?.(args)) return Promise.resolve(fail(502));
    const body = (input === undefined ? {} : JSON.parse(input)) as Record<
      string,
      unknown
    >;
    if (args[0] === "pr" && args[1] === "list")
      return Promise.resolve(
        ok(
          pr && args.includes("--head=feature")
            ? [
                {
                  number: 7,
                  url: "https://github.com/o/r/pull/7",
                  headRefOid: pr.headSha,
                  baseRefName: pr.base ?? "main",
                },
              ]
            : [],
        ),
      );
    const method =
      args.find((a) => a.startsWith("--method="))?.slice(9) ?? "GET";
    const path = args.find((a) => a.startsWith("repos/")) ?? "";
    if (path.endsWith("/issues/7/comments")) {
      if (method === "GET") return Promise.resolve(ok([gh.comments]));
      const id = 100 + gh.comments.length;
      const c = {
        id,
        body: String(body.body),
        html_url: `https://github.com/o/r/pull/7#issuecomment-${String(id)}`,
      };
      gh.comments.push(c);
      return Promise.resolve(ok(c));
    }
    const edit = /\/issues\/comments\/(\d+)$/.exec(path);
    if (edit && method === "PATCH") {
      const c = gh.comments.find((x) => String(x.id) === edit[1]);
      if (!c) return Promise.resolve(fail(404));
      if (c.foreign) return Promise.resolve(fail(403));
      c.body = String(body.body);
      return Promise.resolve(ok(c));
    }
    if (path.endsWith("/issues/7/labels") && method === "POST") {
      gh.labels.push(...(body.labels as string[]));
      return Promise.resolve(ok([]));
    }
    const status = /\/statuses\/([0-9a-f]+)$/.exec(path);
    if (status && method === "POST") {
      gh.statuses.push({ sha: status[1] ?? "", ...body } as StatusPost);
      return Promise.resolve(ok({}));
    }
    return Promise.resolve(fail(404));
  };
  return gh;
}
type FakeGh = ReturnType<typeof fakeGh>;

interface Fake extends Reviewer {
  readonly requests: ReviewRequest<unknown>[];
  /** Statuses posted when the reviewer ran. */
  readonly seen: StatusPost[][];
}
const fakeReviewer = (
  gh: FakeGh,
  answer: ReviewOutput | Error = { findings: [], decisions: [] },
): Fake => {
  const fake: Fake = {
    requests: [],
    seen: [],
    review<T>(request: ReviewRequest<T>) {
      fake.requests.push(request);
      fake.seen.push([...gh.statuses]);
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

/** Runs the registered `pr` command in `cwd`. */
async function pr(cwd: string, gh: FakeGh, reviewer = fakeReviewer(gh)) {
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
    gh: gh.run,
  }).parseAsync(["pr"], { from: "user" });
  return { stdout: out.join("\n"), stderr: err.join("\n"), code, reviewer };
}

const of = (gh: FakeGh, context: string) =>
  gh.statuses.filter((s) => s.context === context);
const VERDICT = "spiral-review/verdict";
const CLASSIFICATION = "spiral-review/classification";

describe("spiral-review pr", () => {
  it("AC8: both commit statuses on the PR's head SHA; digest, exit 0, result saved", async () => {
    const dir = repo();
    const gh = fakeGh({ headSha: head(dir) });
    const { stdout, stderr, code, reviewer } = await pr(dir, gh);
    expect(code).toBe(0);
    expect(stderr).toBe("");
    expect(reviewer.requests).toHaveLength(1);
    expect(gh.statuses.map((s) => s.sha)).toStrictEqual(
      gh.statuses.map(() => head(dir)),
    );
    expect(of(gh, CLASSIFICATION)).toHaveLength(1);
    expect(of(gh, VERDICT).map((s) => s.state)).toStrictEqual([
      "pending",
      "success",
    ]);
    expect(gh.comments).toHaveLength(1);
    expect(gh.comments[0]?.body.startsWith(DIGEST_MARKER)).toBe(true);
    expect(stdout).toMatch(/^spiral-review: clear · code · /);
    expect(stdout).toContain(gh.comments[0]?.html_url);
    expect(
      existsSync(join(dir, STATE_DIR, "branches", "feature", "result.json")),
    ).toBe(true);
  });

  it("posts verdict pending before the review, then success, failure or error", async () => {
    const clear = repo();
    const ghClear = fakeGh({ headSha: head(clear) });
    const { reviewer } = await pr(clear, ghClear);
    expect(reviewer.seen[0]).toStrictEqual([
      expect.objectContaining({ context: VERDICT, state: "pending" }),
    ]);
    expect(ghClear.statuses.at(-1)).toMatchObject({
      context: VERDICT,
      state: "success",
    });

    const block = repo();
    const ghBlock = fakeGh({ headSha: head(block) });
    const blocked = await pr(
      block,
      ghBlock,
      fakeReviewer(ghBlock, { findings: [blocking], decisions: [] }),
    );
    expect(of(ghBlock, VERDICT).map((s) => s.state)).toStrictEqual([
      "pending",
      "failure",
    ]);
    expect(blocked.code).toBe(1);
    expect(blocked.stdout).toContain("Total ignores discounts");

    const fail = repo();
    const ghFail = fakeGh({ headSha: head(fail) });
    await pr(fail, ghFail, fakeReviewer(ghFail, new Error("boom")));
    expect(of(ghFail, VERDICT).map((s) => s.state)).toStrictEqual([
      "pending",
      "error",
    ]);
  });

  it("classification status success, described like docs · feature · standard · needs-human", async () => {
    const dir = repo((d) => {
      write(d, "docs/plans/001_x.md", "# Plan\n\nText.\n");
    });
    const gh = fakeGh({ headSha: head(dir) });
    const { code } = await pr(dir, gh);
    expect(code).toBe(0);
    expect(of(gh, CLASSIFICATION)).toStrictEqual([
      expect.objectContaining({
        state: "success",
        description: "docs · feature · standard · needs-human",
      }),
    ]);
    expect(gh.labels).toStrictEqual(["needs-human"]);
  });

  it("verdict description has open, dismissed and coverage; its target is the digest", async () => {
    const dir = repo((d) => {
      write(d, "src/a.ts", CODE);
      write(d, "src/b.ts", "export const b = price - 1;\n");
    });
    const gh = fakeGh({ headSha: head(dir) });
    const other = { ...blocking, file: "src/b.ts", title: "B drifts" };
    other.quote = "export const b = price - 1;";
    const reviewer = fakeReviewer(gh, {
      findings: [blocking, other],
      decisions: [],
    });
    await pr(dir, gh, reviewer);
    const first = of(gh, VERDICT).at(-1);
    expect(first?.description).toBe(
      "2 open · 0 dismissed · reviewed 2/2 files",
    );

    const id = /\*\*(F-[0-9a-f]{6})\*\* `src\/a\.ts:1`/.exec(
      gh.comments[0]?.body ?? "",
    )?.[1];
    expect(id).toBeDefined();
    await createProgram({
      cwd: dir,
      out: () => undefined,
      err: () => undefined,
      exit: () => undefined,
    }).parseAsync(["dismiss", id ?? "", "Discounts apply later"], {
      from: "user",
    });
    await pr(dir, gh, reviewer);
    const last = of(gh, VERDICT).at(-1);
    expect(last).toMatchObject({
      state: "failure",
      description: "1 open · 1 dismissed · reviewed 2/2 files",
      target_url: gh.comments[0]?.html_url,
    });
  });

  it("keeps one digest comment across runs, edited in place", async () => {
    const dir = repo();
    const gh = fakeGh({ headSha: head(dir) });
    await pr(dir, gh);
    await pr(dir, gh);
    expect(gh.comments).toHaveLength(1);
    expect(
      gh.calls.filter((c) => c.includes("--method=PATCH")).length,
    ).toBeGreaterThan(0);
    expect(gh.comments[0]?.body).toContain("reused");
  });

  it("posts its own digest when another identity's can't be edited", async () => {
    const dir = repo();
    const gh = fakeGh({ headSha: head(dir) });
    gh.comments.push({
      id: 1,
      body: `${DIGEST_MARKER}\nold`,
      html_url: "https://github.com/o/r/pull/7#issuecomment-1",
      foreign: true,
    });
    const { code } = await pr(dir, gh);
    await pr(dir, gh);
    expect(code).toBe(0);
    expect(gh.comments).toHaveLength(2);
    expect(of(gh, VERDICT).at(-1)?.target_url).toBe(gh.comments[1]?.html_url);
  });

  it("partial code coverage sets needs-human and adds the label", async () => {
    const dir = repo((d) => {
      write(d, "src/a.ts", CODE);
      write(d, "src/big.ts", `export const big = "${"x".repeat(600)}";\n`);
    }, `${CONFIG}max_diff_bytes = 400\n`);
    const gh = fakeGh({ headSha: head(dir) });
    const { code } = await pr(dir, gh);
    expect(code).toBe(0);
    expect(of(gh, VERDICT).at(-1)).toMatchObject({
      state: "success",
      description: "0 open · 0 dismissed · reviewed 1/2 files",
    });
    expect(of(gh, CLASSIFICATION)[0]?.description).toMatch(/· needs-human$/);
    expect(gh.labels).toStrictEqual(["needs-human"]);
    expect(gh.comments[0]?.body).toContain("partial coverage");
  });

  it("AC8b: a failed-open review is verdict error on the head SHA, with needs-human", async () => {
    const dir = repo();
    const gh = fakeGh({ headSha: head(dir) });
    const { code, stdout } = await pr(
      dir,
      gh,
      fakeReviewer(gh, new Error("provider down")),
    );
    expect(code).toBe(0);
    expect(stdout).toContain("error, not blocking");
    expect(of(gh, VERDICT).at(-1)).toMatchObject({
      sha: head(dir),
      state: "error",
      target_url: gh.comments[0]?.html_url,
    });
    expect(of(gh, VERDICT).at(-1)?.description).toContain("provider down");
    expect(of(gh, CLASSIFICATION)[0]?.description).toMatch(/· needs-human$/);
    expect(gh.labels).toStrictEqual(["needs-human"]);
  });

  it("adds the label only when due and never removes it", async () => {
    const dir = repo();
    const gh = fakeGh({ headSha: head(dir) });
    await pr(dir, gh, fakeReviewer(gh, new Error("provider down")));
    expect(gh.labels).toStrictEqual(["needs-human"]);
    await pr(dir, gh);
    expect(gh.labels).toStrictEqual(["needs-human"]);
    expect(
      gh.calls.filter((c) => c.some((a) => a.includes("labels"))),
    ).toHaveLength(1);
    expect(gh.calls.some((c) => c.includes("--method=DELETE"))).toBe(false);
  });

  it("no PR: posts nothing, exits 1 with one line", async () => {
    const dir = repo();
    const gh = fakeGh();
    const { code, stdout, stderr, reviewer } = await pr(dir, gh);
    expect(code).toBe(1);
    expect(stdout).toBe("");
    expect(stderr.split("\n")).toHaveLength(1);
    expect(stderr).toContain("no open PR for feature");
    expect(gh.calls).toHaveLength(1);
    expect(reviewer.requests).toHaveLength(0);
  });

  it("a local HEAD other than the PR's head SHA posts nothing, exits 1 with one line", async () => {
    const dir = repo();
    const gh = fakeGh({ headSha: head(dir) });
    write(dir, "src/a.ts", "export const total = 1;\n");
    commit(dir);
    const { code, stderr, reviewer } = await pr(dir, gh);
    expect(code).toBe(1);
    expect(stderr.split("\n")).toHaveLength(1);
    expect(stderr).toMatch(/HEAD .* is not PR #7's head/);
    expect(gh.calls).toHaveLength(1);
    expect(gh.statuses).toHaveLength(0);
    expect(reviewer.requests).toHaveLength(0);
  });

  it("a detached HEAD posts nothing, exits 1 with one line", async () => {
    const dir = repo();
    git(dir, "switch", "-q", "--detach");
    const gh = fakeGh({ headSha: head(dir) });
    const { code, stderr } = await pr(dir, gh);
    expect(code).toBe(1);
    expect(stderr.split("\n")).toHaveLength(1);
    expect(gh.calls).toHaveLength(0);
  });

  it("a gh failure after pending sets verdict error, exits 1 with one line", async () => {
    const dir = repo();
    const gh = fakeGh({ headSha: head(dir) });
    gh.failOn = (args) =>
      args.includes("--method=POST") &&
      args.some((a) => a.endsWith("/issues/7/comments"));
    const { code, stderr } = await pr(dir, gh);
    expect(code).toBe(1);
    expect(stderr.split("\n")).toHaveLength(1);
    expect(stderr).toContain("HTTP 502");
    expect(of(gh, VERDICT).map((s) => s.state)).toStrictEqual([
      "pending",
      "error",
    ]);
    expect(of(gh, VERDICT).at(-1)?.description).toContain("HTTP 502");
  });
});
