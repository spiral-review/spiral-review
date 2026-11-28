// `spiral-review pr`: review the branch of an open PR, then post the digest, the `needs-human` label and both commit statuses.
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
import { currentBranch, REMOTE, runGit } from "../core/git.js";
import {
  runReview,
  type ReviewDeps,
  type ReviewOutcome,
  type Verdict,
} from "../core/review.js";
import { formatCoverage } from "../core/selection.js";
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
  const fail = (line: string) => {
    err(`spiral-review pr: ${line}`);
    return 1;
  };
  const git = deps.git ?? runGit;
  const root = await git(["rev-parse", "--show-toplevel"], cwd).then(
    (b) => b.toString().trim(),
    () => cwd,
  );
  const github = createGithub(gh ?? createGhRunner({ cwd: root }));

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
  const head = await git(["rev-parse", "HEAD"], root).then(
    (b) => b.toString().trim(),
    () => "",
  );
  if (head !== pr.headSha)
    return fail(
      `local HEAD ${head.slice(0, 7) || "(none)"} is not PR #${String(pr.number)}'s head ${pr.headSha.slice(0, 7)}: push or pull first`,
    );
  return reviewPr(pr, { root, out, err, signal, github, deps });
}

interface PrRun {
  readonly root: string;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  readonly signal: AbortSignal | undefined;
  readonly github: Github;
  readonly deps: Partial<ReviewDeps>;
}

/** Reviews `HEAD`, which is `pr`'s head SHA, and posts the results on the PR; `pr --create` reuses it. */
export async function reviewPr(
  pr: Pr,
  { root, out, err, signal, github, deps }: PrRun,
): Promise<number> {
  const sha = pr.headSha;
  const verdictStatus = (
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
  /** After `pending`: leave no pending status behind. */
  const abandon = async (line: string) => {
    await verdictStatus("error", `spiral-review pr failed: ${line}`).catch(
      () => undefined,
    );
    err(`spiral-review pr: ${line}`);
    return 1;
  };

  try {
    await verdictStatus("pending", "reviewing", pr.url);
  } catch (error) {
    err(`spiral-review pr: ${firstLine(error)}`);
    return 1;
  }

  // Loaded once, for the nit cap too; a config error still fails the review open.
  const load = deps.loadConfig ?? loadConfigFile;
  const loaded: LoadedConfig | Error = await load(root).catch((e: unknown) =>
    e instanceof Error ? e : new Error(String(e)),
  );
  let outcome = await runReview(
    {
      cwd: root,
      base: `${REMOTE}/${pr.base}`,
      ...(signal === undefined ? {} : { signal }),
    },
    {
      createReviewer: (config) =>
        createOpencodeReviewer({
          maxSteps: config.review.maxSteps,
          timeoutMs: config.review.timeoutMs,
        }),
      ...deps,
      loadConfig: () =>
        loaded instanceof Error
          ? Promise.reject(loaded)
          : Promise.resolve(loaded),
    },
  );
  if (signal?.aborted) {
    await abandon("interrupted");
    return interruptedCode(signal);
  }
  if (outcome.head !== undefined && outcome.head !== sha)
    outcome = {
      ...outcome,
      verdict: "error",
      error: `HEAD moved during the review (${outcome.head.slice(0, 7)})`,
    };
  outcome = forPr(outcome);
  const needsHuman = outcome.classification?.needsHuman ?? true;
  const nitCap = (loaded instanceof Error ? parseConfig("") : loaded.config)
    .review.nitCap;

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
    await verdictStatus(STATE[outcome.verdict], verdictLine(outcome), url);
    out(formatOutcome(outcome));
    out(`spiral-review: posted to PR #${String(pr.number)}: ${url}`);
  } catch (error) {
    return abandon(firstLine(error));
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
