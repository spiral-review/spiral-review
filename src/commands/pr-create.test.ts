import { execFileSync } from "node:child_process";
import {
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
import { DIGEST_MARKER, type GhRunner } from "../core/github.js";
import {
  emptyUsage,
  type Reviewer,
  type ReviewRequest,
} from "../core/reviewer.js";
import { STATE_DIR } from "../core/state.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "spiral-cmd-prc-")));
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
/** The commit of `branch` in the bare remote, or `undefined`. */
const remoteHead = (remote: string, branch = "feature") => {
  try {
    return git(
      remote,
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/heads/${branch}`,
    ).trim();
  } catch {
    return undefined;
  }
};

const CONFIG = "[review]\nmodel = 'p/m'\n";
const CODE = "export const total = price * qty;\n";

interface Repo {
  readonly dir: string;
  readonly remote: string;
  readonly body: string;
}

let n = 0;
/** A clone on branch `feature` past `origin/main`, with a body file outside it; `config` is on `main`. */
function repo(config = CONFIG): Repo {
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
  const body = join(root, `body${id}.md`);
  writeFileSync(body, "Adds the total.\n");
  return { dir, remote, body };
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

interface FakePr {
  number: number;
  url: string;
  headRefOid: string;
  baseRefName: string;
}

/** An in-memory GitHub behind a fake `gh`; `pr create` opens PR #7 at what the remote's `feature` holds. */
function fakeGh(remote: string, open?: { headSha: string }) {
  const gh = {
    calls: [] as (readonly string[])[],
    comments: [] as { id: number; body: string; html_url: string }[],
    labels: [] as string[],
    statuses: [] as StatusPost[],
    pr: undefined as FakePr | undefined,
    run: undefined as unknown as GhRunner,
  };
  if (open)
    gh.pr = {
      number: 7,
      url: "https://github.com/o/r/pull/7",
      headRefOid: open.headSha,
      baseRefName: "main",
    };
  const ok = (value: unknown) => ({
    code: 0,
    stdout: typeof value === "string" ? value : JSON.stringify(value),
    stderr: "",
  });
  const fail = (code: number) => ({
    code: 1,
    stdout: "",
    stderr: `gh: request failed (HTTP ${String(code)})\n`,
  });
  gh.run = (args, input) => {
    gh.calls.push(args);
    const body = (input === undefined ? {} : JSON.parse(input)) as Record<
      string,
      unknown
    >;
    if (args[0] === "pr" && args[1] === "list")
      return Promise.resolve(
        ok(gh.pr && args.includes("--head=feature") ? [gh.pr] : []),
      );
    if (args[0] === "pr" && args[1] === "create") {
      const sha = remoteHead(remote);
      if (sha === undefined)
        return Promise.resolve({
          code: 1,
          stdout: "",
          stderr: "must first push the current branch\n",
        });
      const base =
        args.find((a) => a.startsWith("--base="))?.slice(7) ?? "main";
      gh.pr = {
        number: 7,
        url: "https://github.com/o/r/pull/7",
        headRefOid: sha,
        baseRefName: base,
      };
      return Promise.resolve(ok(`${gh.pr.url}\n`));
    }
    if (args[0] === "pr" && args[1] === "view")
      return Promise.resolve(gh.pr ? ok(gh.pr) : fail(404));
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
const blocks = () => fakeReviewer({ findings: [blocking], decisions: [] });

/** Runs the registered `pr --create` in `r.dir`; `args` replace the title and body options. */
async function create(
  r: Repo,
  gh: FakeGh,
  reviewer: Fake = fakeReviewer(),
  args: string[] = ["--title", "Add total", "--body-file", r.body],
) {
  const out: string[] = [];
  const err: string[] = [];
  let code: number | undefined;
  await createProgram({
    cwd: r.dir,
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    exit: (c) => {
      code = c;
    },
    review: { createReviewer: () => reviewer },
    gh: gh.run,
  }).parseAsync(["pr", "--create", ...args], { from: "user" });
  return { stdout: out.join("\n"), stderr: err.join("\n"), code, reviewer };
}

const rounds = (r: Repo) => {
  try {
    return Number(
      readFileSync(
        join(r.dir, STATE_DIR, "branches", "feature", "rounds.json"),
        "utf8",
      ),
    );
  } catch {
    return 0;
  }
};
const created = (gh: FakeGh) =>
  gh.calls.filter((c) => c[0] === "pr" && c[1] === "create");
const of = (gh: FakeGh, context: string) =>
  gh.statuses.filter((s) => s.context === context);
const VERDICT = "spiral-review/verdict";
const CLASSIFICATION = "spiral-review/classification";

describe("spiral-review pr --create", () => {
  it("below the cap a blocking run pushes nothing, opens no PR, prints the findings, counts a round, exits 1", async () => {
    const r = repo();
    const gh = fakeGh(r.remote);
    const { code, stdout } = await create(r, gh, blocks());
    expect(code).toBe(1);
    expect(stdout).toContain("Total ignores discounts");
    expect(stdout).toContain("round 1 of 3");
    expect(rounds(r)).toBe(1);
    expect(remoteHead(r.remote)).toBeUndefined();
    expect(created(gh)).toHaveLength(0);
    expect(gh.statuses).toHaveLength(0);
  });

  it("a failing gate below the cap blocks the same way, with no reviewer run", async () => {
    const r = repo(`gates = ["echo boom; exit 2"]\n${CONFIG}`);
    const gh = fakeGh(r.remote);
    const { code, stdout, reviewer } = await create(r, gh);
    expect(code).toBe(1);
    expect(stdout).toContain("Gate failed: echo boom; exit 2");
    expect(stdout).toContain("boom");
    expect(reviewer.requests).toHaveLength(0);
    expect(rounds(r)).toBe(1);
    expect(remoteHead(r.remote)).toBeUndefined();
    expect(created(gh)).toHaveLength(0);
  });

  it("every blocking run counts, an unchanged diff's included", async () => {
    const r = repo();
    const gh = fakeGh(r.remote);
    const reviewer = blocks();
    await create(r, gh, reviewer);
    await create(r, gh, reviewer);
    expect(reviewer.requests).toHaveLength(1);
    expect(rounds(r)).toBe(2);
  });

  it("after max_rounds blocking runs the next opens the PR with the open findings, needs-human and verdict failure", async () => {
    const r = repo(`${CONFIG}max_rounds = 2\n`);
    const gh = fakeGh(r.remote);
    const reviewer = blocks();
    expect((await create(r, gh, reviewer)).code).toBe(1);
    expect((await create(r, gh, reviewer)).code).toBe(1);
    expect(created(gh)).toHaveLength(0);
    // A new commit: the third run reviews once and posts that review.
    write(r.dir, "src/b.ts", "export const b = 1;\n");
    commit(r.dir);
    const { code, stdout } = await create(r, gh, reviewer);
    expect(code).toBe(1);
    expect(reviewer.requests).toHaveLength(2);
    expect(rounds(r)).toBe(2);
    expect(remoteHead(r.remote)).toBe(head(r.dir));
    expect(created(gh)).toHaveLength(1);
    expect(stdout).toContain("round cap reached");
    expect(gh.labels).toStrictEqual(["needs-human"]);
    expect(gh.comments[0]?.body).toContain("Total ignores discounts");
    expect(gh.comments[0]?.body).toContain("round cap");
    expect(of(gh, VERDICT)).toStrictEqual([
      expect.objectContaining({ sha: head(r.dir), state: "failure" }),
    ]);
    expect(of(gh, CLASSIFICATION)[0]?.description).toMatch(/· needs-human$/);
  });

  it("a clear run pushes, runs gh pr create with --title, --body-file and the base, then does what pr does", async () => {
    const r = repo();
    const gh = fakeGh(r.remote);
    const { code, stdout, stderr, reviewer } = await create(r, gh);
    expect(stderr).toBe("");
    expect(code).toBe(0);
    expect(reviewer.requests).toHaveLength(1);
    expect(remoteHead(r.remote)).toBe(head(r.dir));
    expect(
      git(r.dir, "rev-parse", "--abbrev-ref", "feature@{upstream}").trim(),
    ).toBe("origin/feature");
    expect(created(gh)).toStrictEqual([
      [
        "pr",
        "create",
        "--title=Add total",
        `--body-file=${r.body}`,
        "--base=main",
      ],
    ]);
    expect(gh.statuses.every((s) => s.sha === head(r.dir))).toBe(true);
    expect(of(gh, VERDICT).map((s) => s.state)).toStrictEqual(["success"]);
    expect(of(gh, CLASSIFICATION)).toHaveLength(1);
    expect(gh.comments).toHaveLength(1);
    expect(gh.comments[0]?.body.startsWith(DIGEST_MARKER)).toBe(true);
    expect(gh.labels).toStrictEqual([]);
    expect(rounds(r)).toBe(0);
    expect(stdout).toContain("opened PR #7");
  });

  it("takes --base as the PR's base and reviews against it", async () => {
    const r = repo();
    git(r.dir, "push", "-q", "origin", "main:release");
    git(r.dir, "fetch", "-q");
    const gh = fakeGh(r.remote);
    const { code } = await create(r, gh, fakeReviewer(), [
      "--title",
      "T",
      "--body-file",
      r.body,
      "--base",
      "origin/release",
    ]);
    expect(code).toBe(0);
    expect(created(gh)[0]).toContain("--base=release");
  });

  it("a body file path is taken from the working directory", async () => {
    const r = repo();
    write(r.dir, "sub/body.md", "Body.\n");
    const gh = fakeGh(r.remote);
    const out: string[] = [];
    let code: number | undefined;
    await createProgram({
      cwd: join(r.dir, "sub"),
      out: (t) => out.push(t),
      err: (t) => out.push(t),
      exit: (c) => {
        code = c;
      },
      review: { createReviewer: () => fakeReviewer() },
      gh: gh.run,
    }).parseAsync(
      ["pr", "--create", "--title", "T", "--body-file", "body.md"],
      {
        from: "user",
      },
    );
    expect(code).toBe(0);
    expect(created(gh)[0]).toContain(
      `--body-file=${join(r.dir, "sub", "body.md")}`,
    );
  });

  it("a failed-open review opens the PR with verdict error and needs-human", async () => {
    const r = repo();
    const gh = fakeGh(r.remote);
    const { code, stdout } = await create(
      r,
      gh,
      fakeReviewer(new Error("provider down")),
    );
    expect(code).toBe(0);
    expect(stdout).toContain("error, not blocking");
    expect(remoteHead(r.remote)).toBe(head(r.dir));
    expect(created(gh)).toHaveLength(1);
    expect(of(gh, VERDICT)).toStrictEqual([
      expect.objectContaining({ sha: head(r.dir), state: "error" }),
    ]);
    expect(of(gh, VERDICT)[0]?.description).toContain("provider down");
    expect(gh.labels).toStrictEqual(["needs-human"]);
    expect(rounds(r)).toBe(0);
  });

  it("with a PR already open it does what pr does", async () => {
    const r = repo();
    git(r.dir, "push", "-q", "-u", "origin", "feature");
    const gh = fakeGh(r.remote, { headSha: head(r.dir) });
    const { code } = await create(r, gh, blocks());
    expect(code).toBe(1);
    expect(created(gh)).toHaveLength(0);
    expect(rounds(r)).toBe(0);
    expect(of(gh, VERDICT).map((s) => s.state)).toStrictEqual([
      "pending",
      "failure",
    ]);
    expect(gh.comments).toHaveLength(1);
  });

  it("a detached HEAD is one line, exit 1, nothing run", async () => {
    const r = repo();
    git(r.dir, "switch", "-q", "--detach");
    const gh = fakeGh(r.remote);
    const { code, stderr, reviewer } = await create(r, gh);
    expect(code).toBe(1);
    expect(stderr.split("\n")).toHaveLength(1);
    expect(stderr).toContain("detached");
    expect(gh.calls).toHaveLength(0);
    expect(reviewer.requests).toHaveLength(0);
  });

  it("--create without --title or --body-file, or with a missing body file, is one line, exit 1, nothing run", async () => {
    const r = repo();
    for (const args of [
      ["--body-file", r.body],
      ["--title", "T"],
      ["--title", "T", "--body-file", join(root, "missing.md")],
    ]) {
      const gh = fakeGh(r.remote);
      const { code, stderr, reviewer } = await create(
        r,
        gh,
        fakeReviewer(),
        args,
      );
      expect(code).toBe(1);
      expect(stderr.split("\n")).toHaveLength(1);
      expect(gh.calls).toHaveLength(0);
      expect(reviewer.requests).toHaveLength(0);
    }
  });

  it("--title without --create is one line, exit 1, nothing run", async () => {
    const r = repo();
    const gh = fakeGh(r.remote);
    const err: string[] = [];
    let code: number | undefined;
    await createProgram({
      cwd: r.dir,
      out: () => undefined,
      err: (t) => err.push(t),
      exit: (c) => {
        code = c;
      },
      gh: gh.run,
    }).parseAsync(["pr", "--title", "T"], { from: "user" });
    expect(code).toBe(1);
    expect(err).toStrictEqual([
      "spiral-review pr: --title, --body-file and --base need --create",
    ]);
    expect(gh.calls).toHaveLength(0);
  });

  it("a rejected push opens no PR: one line, exit 1, no force-push", async () => {
    const r = repo();
    git(r.dir, "push", "-q", "origin", "main:feature");
    const other = join(root, `other${String(n++)}`);
    git(root, "clone", "-q", "-b", "feature", r.remote, other);
    write(other, "x.txt", "x\n");
    commit(other);
    git(other, "push", "-q");
    const before = remoteHead(r.remote);
    const gh = fakeGh(r.remote);
    const { code, stderr } = await create(r, gh);
    expect(code).toBe(1);
    expect(stderr.split("\n")).toHaveLength(1);
    expect(stderr).toContain("push");
    expect(remoteHead(r.remote)).toBe(before);
    expect(created(gh)).toHaveLength(0);
  });
});
