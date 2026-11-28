// `spiral-review pr`: review the branch of an open PR, then post the digest, the `needs-human` label and both commit statuses.
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { createOpencodeReviewer } from "../adapters/opencode/reviewer.js";
import { withNeedsHuman } from "../core/classify.js";
import {
  loadConfig as loadConfigFile,
  parseConfig,
  type LoadedConfig,
} from "../core/config.js";
import { renderDigest } from "../core/digest.js";
import {
  createGhRunner,
  createGithub,
  type Github,
  type GhRunner,
  type Pr,
  type StatusState,
} from "../core/github.js";
import {
  currentBranch,
  defaultBase,
  REMOTE,
  runGit,
  type GitRunner,
} from "../core/git.js";
import {
  runReview,
  type ReviewDeps,
  type ReviewOutcome,
  type Verdict,
} from "../core/review.js";
import { formatCoverage } from "../core/selection.js";
import { openState } from "../core/state.js";
import { formatOutcome } from "./review.js";
import { interruptedCode } from "./signals.js";

export const CLASSIFICATION_CONTEXT = "spiral-review/classification";
export const VERDICT_CONTEXT = "spiral-review/verdict";

export interface PrCommandDeps extends Partial<ReviewDeps> {
  /** Any directory in the repo; the review runs at its top level. */
  readonly cwd: string;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  readonly signal?: AbortSignal;
  /** The real `gh` in the repo root when unset. */
  readonly gh?: GhRunner;
}

const STATE: Record<Verdict, StatusState> = {
  clear: "success",
  blocking: "failure",
  error: "error",
};

const firstLine = (error: unknown) =>
  (error instanceof Error ? error.message : String(error))
    .trim()
    .split("\n")[0] ?? "";

/**
 * Returns the exit code: 1 when blocking, when there is no PR, `HEAD` is not its head SHA,
 * or a `gh` call failed; else 0 (verdict `error` included, R7); 128 + the signal's number when interrupted.
 */
export async function prCommand({
  cwd,
  out,
  err,
  signal,
  gh,
  ...deps
}: PrCommandDeps): Promise<number> {
  const fail = failWith("spiral-review pr", err);
  const { git, root, github } = await setup(cwd, gh, deps);
  const branch = await (deps.currentBranch ?? ((d) => currentBranch(d, git)))(
    root,
  );
  if (branch === undefined)
    return fail("HEAD is detached; check out the PR's branch");
  let pr: Pr | undefined;
  try {
    pr = await github.findPr(branch);
  } catch (error) {
    return fail(firstLine(error));
  }
  if (pr === undefined)
    return fail(
      `no open PR for ${branch}; open one with \`spiral-review pr --create\``,
    );
  return openPr(pr, { root, out, err, signal, github, deps }, git, fail);
}

export interface PrCreateOptions {
  readonly title?: string;
  /** Relative to `cwd`. */
  readonly bodyFile?: string;
  /** The PR's base branch, `origin/` optional; the remote's default branch when unset. */
  readonly base?: string;
}

/**
 * `pr --create`: with an open PR, `pr`. Else reviews the branch; below `review.max_rounds` a blocking run
 * counts a round and opens nothing; otherwise pushes, opens the PR and posts the review.
 * Returns 1 when blocking (at the round cap too) or on a failure; else 0 (R7).
 */
export async function prCreateCommand(
  options: PrCreateOptions,
  { cwd, out, err, signal, gh, ...deps }: PrCommandDeps,
): Promise<number> {
  const fail = failWith("spiral-review pr --create", err);
  if (options.title === undefined || options.bodyFile === undefined)
    return fail("--title and --body-file are required");
  const { title } = options;
  const bodyFile = resolve(cwd, options.bodyFile);
  try {
    await access(bodyFile, constants.R_OK);
  } catch {
    return fail(`cannot read the body file ${bodyFile}`);
  }
  const { git, root, github } = await setup(cwd, gh, deps);
  const branch = await (deps.currentBranch ?? ((d) => currentBranch(d, git)))(
    root,
  );
  if (branch === undefined)
    return fail("HEAD is detached; check out the branch to open a PR for");
  const run = { root, out, err, signal, github, deps };
  let existing: Pr | undefined;
  try {
    existing = await github.findPr(branch);
  } catch (error) {
    return fail(firstLine(error));
  }
  if (existing !== undefined) return openPr(existing, run, git, fail);

  let base: string;
  try {
    base = options.base ?? (await defaultBase(root, git));
  } catch (error) {
    return fail(firstLine(error));
  }
  if (base.startsWith(`${REMOTE}/`)) base = base.slice(REMOTE.length + 1);

  const loaded = await loadOnce(root, deps);
  let outcome = await runReview(
    {
      cwd: root,
      base: `${REMOTE}/${base}`,
      ...(signal === undefined ? {} : { signal }),
    },
    reviewDeps(deps, loaded),
  );
  if (signal?.aborted) {
    err("spiral-review pr --create: interrupted");
    return interruptedCode(signal);
  }

  let capped: string | undefined;
  if (outcome.verdict === "blocking") {
    const config = configOf(loaded);
    const max = config.review.maxRounds;
    const state = deps.state ?? openState(root);
    const rounds = await state.readRounds(branch);
    if (rounds < max) {
      let round: number;
      try {
        round = await state.addRound(branch);
      } catch (error) {
        return fail(`cannot count the round: ${firstLine(error)}`);
      }
      out(formatOutcome(outcome, "spiral-review pr --create"));
      out(
        `spiral-review: round ${String(round)} of ${String(max)}; no PR opened`,
      );
      return 1;
    }
    capped = `round cap reached: ${String(rounds)} blocking rounds`;
    if (outcome.classification)
      outcome = {
        ...outcome,
        classification: withNeedsHuman(outcome.classification, capped),
      };
  }

  // Push only what was reviewed; never force.
  const head = await git(["rev-parse", "HEAD"], root).then(
    (b) => b.toString().trim(),
    () => "",
  );
  if (outcome.head !== undefined && head !== outcome.head)
    return fail(
      `HEAD moved during the review (${head.slice(0, 7)}); run it again`,
    );
  try {
    await git(["push", "-u", REMOTE, branch], root);
  } catch (error) {
    return fail(firstLine(error));
  }
  let pr: Pr;
  try {
    pr = await github.createPr({ title, bodyFile, base });
  } catch (error) {
    return fail(firstLine(error));
  }
  out(`spiral-review: opened PR #${String(pr.number)}: ${pr.url}`);
  if (capped !== undefined)
    out(
      `spiral-review: ${capped}; the PR is open with needs-human for a human to decide`,
    );
  return postOutcome(pr, outcome, run, nitCapOf(loaded));
}

const failWith =
  (prefix: string, err: (text: string) => void) => (line: string) => {
    err(`${prefix}: ${line}`);
    return 1;
  };

async function setup(
  cwd: string,
  gh: GhRunner | undefined,
  deps: Partial<ReviewDeps>,
) {
  const git = deps.git ?? runGit;
  const root = await git(["rev-parse", "--show-toplevel"], cwd).then(
    (b) => b.toString().trim(),
    () => cwd,
  );
  const github = createGithub(gh ?? createGhRunner({ cwd: root }));
  return { git, root, github };
}

/** `pr` on an open PR: `HEAD` must be its head SHA. */
async function openPr(
  pr: Pr,
  run: PrRun,
  git: GitRunner,
  fail: (line: string) => number,
): Promise<number> {
  const head = await git(["rev-parse", "HEAD"], run.root).then(
    (b) => b.toString().trim(),
    () => "",
  );
  if (head !== pr.headSha)
    return fail(
      `local HEAD ${head.slice(0, 7) || "(none)"} is not PR #${String(pr.number)}'s head ${pr.headSha.slice(0, 7)}: push or pull first`,
    );
  return reviewPr(pr, run);
}

interface PrRun {
  readonly root: string;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  readonly signal: AbortSignal | undefined;
  readonly github: Github;
  readonly deps: Partial<ReviewDeps>;
}

/** Loaded once, for the nit cap and round cap too; a config error still fails the review open. */
const loadOnce = async (
  root: string,
  deps: Partial<ReviewDeps>,
): Promise<LoadedConfig | Error> =>
  (deps.loadConfig ?? loadConfigFile)(root).catch((e: unknown) =>
    e instanceof Error ? e : new Error(String(e)),
  );
const configOf = (loaded: LoadedConfig | Error) =>
  loaded instanceof Error ? parseConfig("") : loaded.config;
const nitCapOf = (loaded: LoadedConfig | Error) =>
  configOf(loaded).review.nitCap;

const reviewDeps = (
  deps: Partial<ReviewDeps>,
  loaded: LoadedConfig | Error,
): ReviewDeps => ({
  createReviewer: (config) =>
    createOpencodeReviewer({
      maxSteps: config.review.maxSteps,
      timeoutMs: config.review.timeoutMs,
    }),
  ...deps,
  loadConfig: () =>
    loaded instanceof Error ? Promise.reject(loaded) : Promise.resolve(loaded),
});

const verdictStatus = (
  github: Github,
  sha: string,
  state: StatusState,
  description: string,
  targetUrl?: string,
) =>
  github.postStatus(sha, {
    context: VERDICT_CONTEXT,
    state,
    description,
    ...(targetUrl === undefined ? {} : { targetUrl }),
  });

/** After a status: leave no pending one behind. */
async function abandon(pr: Pr, run: PrRun, line: string): Promise<number> {
  await verdictStatus(
    run.github,
    pr.headSha,
    "error",
    `spiral-review pr failed: ${line}`,
  ).catch(() => undefined);
  run.err(`spiral-review pr: ${line}`);
  return 1;
}

/** Reviews `HEAD`, which is `pr`'s head SHA, and posts the results on the PR. */
export async function reviewPr(pr: Pr, run: PrRun): Promise<number> {
  const { root, signal, github, deps } = run;
  try {
    await verdictStatus(github, pr.headSha, "pending", "reviewing", pr.url);
  } catch (error) {
    run.err(`spiral-review pr: ${firstLine(error)}`);
    return 1;
  }
  const loaded = await loadOnce(root, deps);
  const outcome = await runReview(
    {
      cwd: root,
      base: `${REMOTE}/${pr.base}`,
      ...(signal === undefined ? {} : { signal }),
    },
    reviewDeps(deps, loaded),
  );
  if (signal?.aborted) {
    await abandon(pr, run, "interrupted");
    return interruptedCode(signal);
  }
  return postOutcome(pr, outcome, run, nitCapOf(loaded));
}

/** Posts a review of `pr`'s head SHA: digest, label when due, both statuses. */
async function postOutcome(
  pr: Pr,
  reviewed: ReviewOutcome,
  run: PrRun,
  nitCap: number,
): Promise<number> {
  const { github, out } = run;
  const sha = pr.headSha;
  let outcome = reviewed;
  if (outcome.head !== undefined && outcome.head !== sha)
    outcome = {
      ...outcome,
      verdict: "error",
      error: `HEAD moved during the review (${outcome.head.slice(0, 7)})`,
    };
  outcome = forPr(outcome);
  const needsHuman = outcome.classification?.needsHuman ?? true;

  try {
    const url = await github.upsertDigest(
      pr.number,
      renderDigest(outcome, { nitCap }),
    );
    if (needsHuman) await github.addLabel(pr.number);
    await github.postStatus(sha, {
      context: CLASSIFICATION_CONTEXT,
      state: "success",
      description: classificationLine(outcome),
      targetUrl: url,
    });
    await verdictStatus(
      github,
      sha,
      STATE[outcome.verdict],
      verdictLine(outcome),
      url,
    );
    out(formatOutcome(outcome));
    out(`spiral-review: posted to PR #${String(pr.number)}: ${url}`);
  } catch (error) {
    return abandon(pr, run, firstLine(error));
  }
  return outcome.verdict === "blocking" ? 1 : 0;
}

/** `pr`'s extra `needs-human` causes: partial code coverage (ADR-003 D6) and a failed-open review. */
export function forPr(o: ReviewOutcome): ReviewOutcome {
  let c = o.classification;
  if (c === undefined) return o;
  const code = o.selection?.code;
  if (o.verdict !== "error" && o.reviewer.ran && code?.partial)
    c = withNeedsHuman(c, `partial coverage: ${formatCoverage(code)}`);
  const why = o.error ?? "unknown error";
  if (
    o.verdict === "error" &&
    !c.reasons.some((r) => r.text === `needs-human: ${why}`)
  )
    c = withNeedsHuman(c, why);
  return { ...o, classification: c };
}

/** E.g. `docs · feature · standard · needs-human`. */
export function classificationLine(o: ReviewOutcome): string {
  const c = o.classification;
  if (c === undefined) return "unclassified · needs-human";
  return [
    c.kind,
    c.loop,
    c.tier,
    ...(c.needsHuman ? ["needs-human"] : []),
  ].join(" · ");
}

/** E.g. `2 open · 1 dismissed · reviewed 14/22 files`; a failed-open review leads with its error. */
export function verdictLine(o: ReviewOutcome): string {
  const parts: string[] = [];
  if (o.verdict === "error")
    parts.push(`failed open: ${o.error ?? "unknown error"}`);
  if (o.gates?.ok === false) parts.push(`gate failed: ${o.gates.command}`);
  parts.push(
    `${String(o.findings.filter((f) => f.blocking).length)} open`,
    `${String(o.rejected.length)} dismissed`,
  );
  const s = o.selection;
  if (s && s.code.total > 0)
    parts.push(
      o.reviewer.ran && o.verdict !== "error"
        ? formatCoverage(s.code)
        : "code: not reviewed",
    );
  if (s && s.docs.length > 0) parts.push("docs: not reviewed");
  return parts.join(" · ");
}
