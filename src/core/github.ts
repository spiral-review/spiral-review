// PR, digest comment, label and commit statuses through the user's `gh` (ADR-001 D5).
import { spawn } from "node:child_process";
import { z } from "zod";

export const DIGEST_MARKER = "<!-- spiral-review:digest v1 -->";
export const NEEDS_HUMAN_LABEL = "needs-human";
/** GitHub's limit on a commit status description. */
const MAX_DESCRIPTION = 140;

export interface GhResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs `gh` with `args`, `input` on stdin; rejects only when `gh` can't start. */
export type GhRunner = (
  args: readonly string[],
  input?: string,
) => Promise<GhResult>;

/** A `gh` call failed; the message is one line. */
export class GithubError extends Error {
  override readonly name = "GithubError";
}

export interface Pr {
  readonly number: number;
  readonly url: string;
  readonly headSha: string;
  readonly base: string;
}

export type StatusState = "pending" | "success" | "failure" | "error";

export interface Status {
  readonly context: string;
  readonly state: StatusState;
  /** Truncated to 140 characters. */
  readonly description: string;
  readonly targetUrl?: string;
}

export interface Github {
  /** The branch's open PR, or `undefined`. */
  findPr(branch: string): Promise<Pr | undefined>;
  /** `gh pr create` for the current branch. */
  createPr(options: {
    title: string;
    bodyFile: string;
    base: string;
  }): Promise<Pr>;
  /** Creates or edits in place the comment carrying `DIGEST_MARKER`; returns its URL. */
  upsertDigest(pr: number, body: string): Promise<string>;
  /** Adds `needs-human`; GitHub creates the label when the repo lacks it. */
  addLabel(pr: number): Promise<void>;
  postStatus(sha: string, status: Status): Promise<void>;
}

const PR_FIELDS = "--json=number,url,headRefOid,baseRefName";
const ghPr = z.object({
  number: z.int().positive(),
  url: z.string(),
  headRefOid: z.string(),
  baseRefName: z.string(),
});
const comment = z.object({
  id: z.int(),
  body: z.string(),
  html_url: z.string(),
});

const toPr = (pr: z.infer<typeof ghPr>): Pr => ({
  number: pr.number,
  url: pr.url,
  headSha: pr.headRefOid,
  base: pr.baseRefName,
});

const firstLine = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean) ?? "";

function truncate(text: string, max: number): string {
  const chars = Array.from(firstLine(text));
  return chars.length <= max
    ? chars.join("")
    : `${chars.slice(0, max - 1).join("")}…`;
}

/** In `gh api`'s error line for a forbidden request. */
const FORBIDDEN = "(HTTP 403)";

/** A quote of the digest in a reply doesn't start with the marker. */
const isDigest = (body: string) => body.trimStart().startsWith(DIGEST_MARKER);

export function createGithub(run: GhRunner): Github {
  async function gh(
    name: string,
    args: readonly string[],
    input?: string,
  ): Promise<string> {
    let result: GhResult;
    try {
      result = await run(args, input);
    } catch (error) {
      throw new GithubError(
        `gh ${name} failed: ${firstLine(error instanceof Error ? error.message : String(error))}`,
        { cause: error },
      );
    }
    if (result.code !== 0)
      throw new GithubError(
        `gh ${name} failed: ${firstLine(result.stderr) || `exit code ${String(result.code)}`}`,
      );
    return result.stdout;
  }

  async function ghJson<T>(
    name: string,
    schema: z.ZodType<T>,
    args: readonly string[],
    input?: string,
  ): Promise<T> {
    const stdout = await gh(name, args, input);
    try {
      return schema.parse(JSON.parse(stdout));
    } catch (error) {
      throw new GithubError(
        `gh ${name}: unexpected output: ${truncate(stdout, 200)}`,
        { cause: error },
      );
    }
  }

  const post = (path: string, body: object, method = "POST") =>
    gh(
      `api ${path}`,
      ["api", `--method=${method}`, path, "--input=-"],
      JSON.stringify(body),
    );

  const writeComment = async (path: string, body: string, method: string) =>
    ghJson(
      `api ${path}`,
      comment.pick({ html_url: true }),
      ["api", `--method=${method}`, path, "--input=-"],
      JSON.stringify({ body }),
    );

  return {
    async findPr(branch) {
      const prs = await ghJson("pr list", z.array(ghPr), [
        "pr",
        "list",
        `--head=${branch}`,
        "--state=open",
        PR_FIELDS,
        "--limit=1",
      ]);
      return prs[0] && toPr(prs[0]);
    },

    async createPr({ title, bodyFile, base }) {
      const url = (
        await gh("pr create", [
          "pr",
          "create",
          `--title=${title}`,
          `--body-file=${bodyFile}`,
          `--base=${base}`,
        ])
      ).trim();
      return toPr(
        await ghJson("pr view", ghPr, ["pr", "view", url, PR_FIELDS]),
      );
    },

    async upsertDigest(pr, body) {
      const text = isDigest(body) ? body : `${DIGEST_MARKER}\n${body}`;
      const path = `repos/{owner}/{repo}/issues/${String(pr)}/comments`;
      const pages = await ghJson(`api ${path}`, z.array(z.array(comment)), [
        "api",
        "--paginate",
        "--slurp",
        path,
      ]);
      // Another identity's digest can't be edited (HTTP 403): try the next, then post our own.
      for (const found of pages.flat().filter((c) => isDigest(c.body))) {
        try {
          return (
            await writeComment(
              `repos/{owner}/{repo}/issues/comments/${String(found.id)}`,
              text,
              "PATCH",
            )
          ).html_url;
        } catch (error) {
          if (!(
            error instanceof GithubError && error.message.includes(FORBIDDEN)
          ))
            throw error;
        }
      }
      return (await writeComment(path, text, "POST")).html_url;
    },

    async addLabel(pr) {
      await post(`repos/{owner}/{repo}/issues/${String(pr)}/labels`, {
        labels: [NEEDS_HUMAN_LABEL],
      });
    },

    async postStatus(sha, status) {
      if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(sha))
        throw new GithubError(`not a commit SHA: ${truncate(sha, 80)}`);
      await post(`repos/{owner}/{repo}/statuses/${sha}`, {
        state: status.state,
        context: status.context,
        description: truncate(status.description, MAX_DESCRIPTION),
        ...(status.targetUrl === undefined
          ? {}
          : { target_url: status.targetUrl }),
      });
    },
  };
}

/** The real `gh`, run in `cwd` without prompts. */
export function createGhRunner(options: {
  cwd: string;
  bin?: string;
}): GhRunner {
  return (args, input) =>
    new Promise((resolve, reject) => {
      const proc = spawn(options.bin ?? "gh", args, {
        cwd: options.cwd,
        env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      proc.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        stdout += chunk;
      });
      proc.stderr.setEncoding("utf8").on("data", (chunk: string) => {
        stderr += chunk;
      });
      proc.stdin.on("error", () => undefined);
      proc.stdin.end(input);
      proc.once("error", reject);
      proc.once("close", (code) => {
        resolve({ code: code ?? 1, stdout, stderr });
      });
    });
}
