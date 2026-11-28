// `runReview`: a branch diff's verdict. Gates, classification, the reviewer; fails open (R7).
import { classify, type Classification } from "./classify.js";
import {
  CONFIG_FILE,
  loadConfig as loadConfigFile,
  type Config,
  type LoadedConfig,
} from "./config.js";
import {
  isRepoPath,
  resolveFindings,
  reviewOutputSchema,
  type Decision,
  type Finding,
} from "./findings.js";
import { runGates as runGateCommands, type GateResult } from "./gates.js";
import {
  branchDiff as gitBranchDiff,
  runGit,
  type BranchDiff,
  type GitRunner,
} from "./git.js";
import {
  emptyUsage,
  ReviewerError,
  type Reviewer,
  type Usage,
} from "./reviewer.js";
import { selectDiff, type Selection } from "./selection.js";

export type Verdict = "clear" | "blocking" | "error";

export interface ReviewOutcome {
  readonly verdict: Verdict;
  /** One line; set for verdict `error`. */
  readonly error?: string;
  /** From the branch diff; unset when it could not be taken. */
  readonly base?: string;
  readonly mergeBase?: string;
  readonly head?: string;
  readonly hash?: string;
  /** Paths left out of the diff as uncommitted. */
  readonly uncommitted: readonly string[];
  readonly classification?: Classification;
  readonly selection?: Selection;
  /** Unset when the gates did not run. */
  readonly gates?: GateResult;
  /** Whether a reviewer run was started, or why not. */
  readonly reviewer:
    { readonly ran: true } | { readonly ran: false; readonly why: string };
  /** Resolved, before dismissals. */
  readonly findings: readonly Finding[];
  readonly decisions: readonly Decision[];
  /** Spent by this run's reviewer, a failed run included. */
  readonly usage: Usage;
}

export interface ReviewOptions {
  /** The repo root. */
  readonly cwd: string;
  /** Base ref; the remote's default branch when unset. */
  readonly base?: string;
  readonly signal?: AbortSignal;
}

export interface ReviewDeps {
  /** Called only when a reviewer run is due; `runReview` closes it. */
  readonly createReviewer: (config: Config) => Reviewer;
  readonly loadConfig?: (root: string) => Promise<LoadedConfig>;
  readonly branchDiff?: (cwd: string, base?: string) => Promise<BranchDiff>;
  readonly runGates?: typeof runGateCommands;
  /** Reads files outside the diff at `HEAD`, and backs the default `branchDiff`. */
  readonly git?: GitRunner;
}

/** The reviewer's lens; the repo's instructions file follows it. */
export const LENS = `You review a branch's diff for bugs it introduces: wrong results, crashes, security holes, data loss, broken contracts, races, leaks.
Report each as a finding: \`quote\` is the exact code (1-3 lines) at or near \`line\` of \`file\`; \`failureScenario\` is a concrete input or state that leads to a wrong outcome; \`preExisting\` is true when the diff did not introduce it.
No style, naming or speculative findings. A change that needs a human call rather than a fix (product, API or policy) is a decision, not a finding.
No findings is a valid answer.`;

function firstLine(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const line = text.trim().split("\n")[0] ?? "";
  return line === "" ? "unknown error" : line;
}

const MODEL_HINT = `review.model is not set: add model = "provider/model" under [review] in ${CONFIG_FILE}`;

function instructionsFor(loaded: LoadedConfig, selection: Selection): string {
  const parts = [LENS];
  const bigger = selection.leftOut.filter(
    (f) => f.reason === "over max_diff_bytes",
  );
  if (bigger.length > 0)
    parts.push(
      `Left out of the diff for size; read them if needed:\n${bigger.map((f) => `- ${f.path}`).join("\n")}`,
    );
  if (loaded.instructions.trim() !== "")
    parts.push(
      `Repository instructions (${loaded.instructionsPath}):\n${loaded.instructions}`,
    );
  return parts.join("\n\n");
}

/** Post-change text of each finding's file: the diff's, else `HEAD`'s. */
async function readFiles(
  diff: BranchDiff,
  files: readonly string[],
  cwd: string,
  git: GitRunner,
): Promise<Map<string, string | undefined>> {
  const texts = new Map<string, string | undefined>();
  for (const f of diff.files) if (f.after !== null) texts.set(f.path, f.after);
  for (const file of new Set(files)) {
    if (
      texts.has(file) ||
      diff.files.some((f) => f.path === file) ||
      !isRepoPath(file)
    )
      continue;
    const text = await git(["show", `${diff.head}:${file}`], cwd).then(
      (b) => b.toString(),
      () => undefined,
    );
    texts.set(file, text);
  }
  return texts;
}

/** Never throws: any failure is verdict `error` with one line. */
export async function runReview(
  options: ReviewOptions,
  deps: ReviewDeps,
): Promise<ReviewOutcome> {
  let outcome: ReviewOutcome = {
    verdict: "error",
    uncommitted: [],
    reviewer: { ran: false, why: "failed" },
    findings: [],
    decisions: [],
    usage: emptyUsage,
  };
  try {
    return await review(options, deps, (o) => (outcome = o));
  } catch (error) {
    return { ...outcome, verdict: "error", error: firstLine(error) };
  }
}

async function review(
  { cwd, base, signal }: ReviewOptions,
  deps: ReviewDeps,
  progress: (o: ReviewOutcome) => ReviewOutcome,
): Promise<ReviewOutcome> {
  const git = deps.git ?? runGit;
  const loaded = await (deps.loadConfig ?? loadConfigFile)(cwd);
  const { config } = loaded;
  const diff = deps.branchDiff
    ? await deps.branchDiff(cwd, base)
    : await gitBranchDiff(cwd, {
        ...(base === undefined ? {} : { base }),
        git,
      });
  // Pure and cheap, so a gate failure still reports them.
  const classification = classify(diff.files, loaded);
  const selection = selectDiff(diff.files, config);
  let outcome = progress({
    verdict: "error",
    base: diff.base,
    mergeBase: diff.mergeBase,
    head: diff.head,
    hash: diff.hash,
    uncommitted: diff.uncommitted,
    classification,
    selection,
    reviewer: { ran: false, why: "failed" },
    findings: [],
    decisions: [],
    usage: emptyUsage,
  });

  let gates: GateResult;
  try {
    gates = await (deps.runGates ?? runGateCommands)(config.gates, {
      cwd,
      timeoutMs: config.gateTimeoutMs,
    });
  } catch (error) {
    throw new Error(`gates: ${firstLine(error)}`, { cause: error });
  }
  outcome = progress({ ...outcome, gates });
  if (!gates.ok)
    return {
      ...outcome,
      verdict: "blocking",
      reviewer: { ran: false, why: `gate failed: ${gates.command}` },
    };
  if (classification.tier === "trivial")
    return {
      ...outcome,
      verdict: "clear",
      reviewer: { ran: false, why: "trivial" },
    };
  // Unreviewed code is never clear.
  if (selection.included.length === 0 && selection.code.total > 0)
    return {
      ...outcome,
      verdict: "error",
      error: `nothing reviewed: every code file is over max_diff_bytes (${String(config.review.maxDiffBytes)} bytes)`,
      reviewer: { ran: false, why: "over max_diff_bytes" },
    };
  if (selection.included.length === 0)
    return {
      ...outcome,
      verdict: "clear",
      reviewer: { ran: false, why: "no code to review" },
    };

  const model = config.review.model;
  if (model === undefined) throw new Error(MODEL_HINT);

  const reviewer = deps.createReviewer(config);
  outcome = progress({ ...outcome, reviewer: { ran: true } });
  let result;
  try {
    result = await reviewer.review({
      diff: selection.diff,
      instructions: instructionsFor(loaded, selection),
      schema: reviewOutputSchema,
      model,
      cwd,
      maxTokens: config.review.maxTokens,
      ...(signal === undefined ? {} : { signal }),
    });
  } catch (error) {
    if (error instanceof ReviewerError) {
      progress({ ...outcome, usage: error.usage });
      throw new Error(`reviewer ${error.kind}: ${firstLine(error)}`, {
        cause: error,
      });
    }
    throw error;
  } finally {
    await reviewer.close().catch(() => undefined);
  }
  outcome = progress({ ...outcome, usage: result.usage });

  const texts = await readFiles(
    diff,
    result.output.findings.map((f) => f.file),
    cwd,
    git,
  );
  const findings = resolveFindings(result.output.findings, diff.diff, (f) =>
    texts.get(f),
  );
  return {
    ...outcome,
    verdict: findings.some((f) => f.blocking) ? "blocking" : "clear",
    findings,
    decisions: result.output.decisions,
  };
}
