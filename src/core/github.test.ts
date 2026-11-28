import { describe, expect, it } from "vitest";
import {
  createGithub,
  createGhRunner,
  DIGEST_MARKER,
  GithubError,
  type GhResult,
  type GhRunner,
} from "./github.js";

interface Call {
  readonly args: readonly string[];
  readonly input?: string;
}

/** Fake `gh`: answers each call from `reply`, records every call. */
function fakeGh(reply: (args: readonly string[]) => Partial<GhResult>) {
  const calls: Call[] = [];
  const run: GhRunner = (args, input) => {
    calls.push(input === undefined ? { args } : { args, input });
    return Promise.resolve({ code: 0, stdout: "", stderr: "", ...reply(args) });
  };
  return { calls, github: createGithub(run) };
}

const json = (value: unknown) => ({ stdout: JSON.stringify(value) });
const ghPr = {
  number: 7,
  url: "https://github.com/o/r/pull/7",
  headRefOid: "a".repeat(40),
  baseRefName: "main",
};
const pr = {
  number: 7,
  url: "https://github.com/o/r/pull/7",
  headSha: "a".repeat(40),
  base: "main",
};

describe("findPr", () => {
  it("returns the open PR of a branch", async () => {
    const { calls, github } = fakeGh(() => json([ghPr]));
    expect(await github.findPr("feat/x")).toStrictEqual(pr);
    expect(calls[0]?.args).toStrictEqual([
      "pr",
      "list",
      "--head=feat/x",
      "--state=open",
      "--json=number,url,headRefOid,baseRefName",
      "--limit=1",
    ]);
  });

  it("returns undefined when the branch has none", async () => {
    const { github } = fakeGh(() => json([]));
    expect(await github.findPr("feat/x")).toBeUndefined();
  });
});

describe("createPr", () => {
  it("runs gh pr create with title, body file and base, then reads the PR", async () => {
    const { calls, github } = fakeGh((args) =>
      args[1] === "create" ? { stdout: `${ghPr.url}\n` } : json(ghPr),
    );
    expect(
      await github.createPr({
        title: "feat: x",
        bodyFile: "/tmp/body.md",
        base: "main",
      }),
    ).toStrictEqual(pr);
    expect(calls.map((call) => call.args)).toStrictEqual([
      [
        "pr",
        "create",
        "--title=feat: x",
        "--body-file=/tmp/body.md",
        "--base=main",
      ],
      ["pr", "view", ghPr.url, "--json=number,url,headRefOid,baseRefName"],
    ]);
  });
});

describe("upsertDigest", () => {
  const body = `${DIGEST_MARKER}\n**0 open** · standard`;
  const commentsPath = "repos/{owner}/{repo}/issues/7/comments";

  it("creates the comment when no comment carries the marker", async () => {
    const { calls, github } = fakeGh((args) =>
      args.includes("--paginate")
        ? json([
            [{ id: 1, body: "lgtm", html_url: "u1" }],
            [{ id: 2, body: `> ${DIGEST_MARKER}\n> quoted`, html_url: "u2" }],
          ])
        : json({ id: 3, html_url: "https://github.com/o/r/pull/7#c3" }),
    );
    expect(await github.upsertDigest(7, body)).toBe(
      "https://github.com/o/r/pull/7#c3",
    );
    expect(calls).toStrictEqual([
      { args: ["api", "--paginate", "--slurp", commentsPath] },
      {
        args: ["api", "--method=POST", commentsPath, "--input=-"],
        input: JSON.stringify({ body }),
      },
    ]);
  });

  it("edits the comment carrying the marker in place", async () => {
    const { calls, github } = fakeGh((args) =>
      args.includes("--paginate")
        ? json([
            [{ id: 1, body: "lgtm", html_url: "u1" }],
            [{ id: 2, body: `${DIGEST_MARKER}\nold`, html_url: "u2" }],
          ])
        : json({ id: 2, html_url: "u2" }),
    );
    expect(await github.upsertDigest(7, body)).toBe("u2");
    expect(calls[1]).toStrictEqual({
      args: [
        "api",
        "--method=PATCH",
        "repos/{owner}/{repo}/issues/comments/2",
        "--input=-",
      ],
      input: JSON.stringify({ body }),
    });
  });

  it("posts its own comment when another identity's digest can't be edited (HTTP 403)", async () => {
    const { calls, github } = fakeGh((args) => {
      if (args.includes("--paginate"))
        return json([
          [
            { id: 2, body: `${DIGEST_MARKER}\ntheirs`, html_url: "u2" },
            { id: 4, body: `${DIGEST_MARKER}\nours`, html_url: "u4" },
          ],
        ]);
      if (args.includes("repos/{owner}/{repo}/issues/comments/2"))
        return {
          code: 1,
          stdout: "",
          stderr: "gh: Resource not accessible by integration (HTTP 403)\n",
        };
      return json({ id: 4, html_url: "u4" });
    });
    expect(await github.upsertDigest(7, body)).toBe("u4");
    expect(
      calls.map((c) => c.args.find((a) => a.startsWith("repos/"))),
    ).toStrictEqual([
      commentsPath,
      "repos/{owner}/{repo}/issues/comments/2",
      "repos/{owner}/{repo}/issues/comments/4",
    ]);
  });

  it("creates the comment when the only digest can't be edited; other failures throw", async () => {
    const forbidden = fakeGh((args) => {
      if (args.includes("--paginate"))
        return json([[{ id: 2, body: DIGEST_MARKER, html_url: "u2" }]]);
      if (args.includes("--method=PATCH"))
        return { code: 1, stdout: "", stderr: "gh: Forbidden (HTTP 403)" };
      return json({ id: 3, html_url: "u3" });
    });
    expect(await forbidden.github.upsertDigest(7, body)).toBe("u3");
    expect(forbidden.calls.at(-1)?.args[1]).toBe("--method=POST");

    const failing = fakeGh((args) =>
      args.includes("--paginate")
        ? json([[{ id: 2, body: DIGEST_MARKER, html_url: "u2" }]])
        : { code: 1, stdout: "", stderr: "gh: Bad Gateway (HTTP 502)" },
    );
    await expect(failing.github.upsertDigest(7, body)).rejects.toThrow(
      "HTTP 502",
    );
    expect(failing.calls).toHaveLength(2);
  });

  it("adds the marker to a body without it", async () => {
    const { calls, github } = fakeGh((args) =>
      args.includes("--paginate") ? json([[]]) : json({ id: 3, html_url: "u" }),
    );
    await github.upsertDigest(7, "digest");
    expect(calls[1]?.input).toBe(
      JSON.stringify({ body: `${DIGEST_MARKER}\ndigest` }),
    );
  });

  it("finds on the next run a body that had the marker elsewhere", async () => {
    const stored: { id: number; body: string; html_url: string }[] = [];
    const { calls, github } = fakeGh((args) => {
      if (args.includes("--paginate")) return json([stored]);
      if (args.includes("--method=POST")) {
        const posted = JSON.parse(calls.at(-1)?.input ?? "") as {
          body: string;
        };
        stored.push({ id: 9, body: posted.body, html_url: "u9" });
      }
      return json({ id: 9, html_url: "u9" });
    });
    const body = `**0 open**\n${DIGEST_MARKER}`;
    await github.upsertDigest(7, body);
    await github.upsertDigest(7, body);
    expect(
      calls.map((call) => call.args.find((a) => a.startsWith("--method="))),
    ).toStrictEqual([undefined, "--method=POST", undefined, "--method=PATCH"]);
    expect(stored[0]?.body).toBe(`${DIGEST_MARKER}\n${body}`);
  });
});

describe("addLabel", () => {
  it("adds needs-human to the PR", async () => {
    const { calls, github } = fakeGh(() => json([{ name: "needs-human" }]));
    await github.addLabel(7);
    expect(calls).toStrictEqual([
      {
        args: [
          "api",
          "--method=POST",
          "repos/{owner}/{repo}/issues/7/labels",
          "--input=-",
        ],
        input: JSON.stringify({ labels: ["needs-human"] }),
      },
    ]);
  });
});

describe("postStatus", () => {
  const sha = "b".repeat(40);

  it("posts context, state, description and target URL on the SHA", async () => {
    const { calls, github } = fakeGh(() => json({}));
    await github.postStatus(sha, {
      context: "spiral-review/verdict",
      state: "failure",
      description: "2 open · 1 dismissed · reviewed 14/22 files",
      targetUrl: "https://github.com/o/r/pull/7#c3",
    });
    expect(calls).toStrictEqual([
      {
        args: [
          "api",
          "--method=POST",
          `repos/{owner}/{repo}/statuses/${sha}`,
          "--input=-",
        ],
        input: JSON.stringify({
          state: "failure",
          context: "spiral-review/verdict",
          description: "2 open · 1 dismissed · reviewed 14/22 files",
          target_url: "https://github.com/o/r/pull/7#c3",
        }),
      },
    ]);
  });

  it("truncates the description to GitHub's 140 characters", async () => {
    const { calls, github } = fakeGh(() => json({}));
    await github.postStatus(sha, {
      context: "spiral-review/classification",
      state: "success",
      description: "·".repeat(200),
    });
    const sent = JSON.parse(calls[0]?.input ?? "") as {
      description: string;
      target_url?: string;
    };
    expect(Array.from(sent.description)).toHaveLength(140);
    expect(sent.description.endsWith("…")).toBe(true);
    expect(sent.target_url).toBeUndefined();
  });

  it("rejects a SHA that is not hex", async () => {
    const { calls, github } = fakeGh(() => json({}));
    await expect(
      github.postStatus("../x", {
        context: "c",
        state: "pending",
        description: "",
      }),
    ).rejects.toThrow(GithubError);
    expect(calls).toHaveLength(0);
  });
});

describe("gh failures", () => {
  it("are one error line naming the command", async () => {
    const { github } = fakeGh(() => ({
      code: 1,
      stderr: "\nno pull requests found\nmore detail\n",
    }));
    const error = await github.findPr("x").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GithubError);
    expect((error as Error).message).toBe(
      "gh pr list failed: no pull requests found",
    );
  });

  it("include unexpected output", async () => {
    const { github } = fakeGh(() => ({ stdout: "not json" }));
    const error = await github.findPr("x").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GithubError);
    expect((error as Error).message).toMatch(
      /^gh pr list: unexpected output: [^\n]*$/,
    );
  });

  it("include a missing gh", async () => {
    const run = createGhRunner({ cwd: ".", bin: "spiral-review-no-such-gh" });
    const error = await createGithub(run)
      .findPr("x")
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GithubError);
    expect((error as Error).message).toMatch(/^gh pr list failed: [^\n]+$/);
  });
});

describe("createGhRunner", () => {
  it("passes args and stdin, returns exit code, stdout and stderr", async () => {
    const run = createGhRunner({ cwd: ".", bin: process.execPath });
    const script =
      "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{process.stdout.write(s+process.argv[1]);process.stderr.write('e');process.exit(3)})";
    expect(await run(["-e", script, "arg"], "in:")).toStrictEqual({
      code: 3,
      stdout: "in:arg",
      stderr: "e",
    });
  });
});
