// `runReview`: a branch diff's verdict. Gates, classification, the reviewer; fails open (R7).
import { createHash } from "node:crypto";
import { z } from "zod";
import { classify, withNeedsHuman, type Classification } from "./classify.js";
import {
  CONFIG_FILE,
  loadConfig as loadConfigFile,
  type Config,
  type LoadedConfig,
} from "./config.js";
import {
  decisionSchema,
  isRepoPath,
  resolveFindings,
  reviewerFindingSchema,
  reviewOutputSchema,
  type Decision,
  type Finding,
} from "./findings.js";
import { runGates as runGateCommands, type GateResult } from "./gates.js";
import {
  branchDiff as gitBranchDiff,
  currentBranch as gitCurrentBranch,
  runGit,
  type BranchDiff,
  type GitRunner,
} from "./git.js";
import { branchCapLine, cappedLine, runCap } from "./limits.js";
import {
  emptyUsage,
  ReviewerError,
  totalTokens,
  type Reviewer,
  type Usage,
} from "./reviewer.js";
import { selectDiff, type Selection } from "./selection.js";
import { openState, type Dismissal, type State } from "./state.js";

export type Verdict = "clear" | "blocking" | "error";

/** A finding the coding agent dismissed (ADR-003 D5). */
export interface RejectedFinding extends Finding {
  readonly reason: string;
}

export interface ReviewOutcome {
  readonly verdict: Verdict;
  /** One line; set for verdict `error`. */
  readonly error?: string;
  /** From the branch diff; unset when it could not be taken. */
  readonly base?: string;
  readonly mergeBase?: string;
  readonly head?: string;
  readonly hash?: string;
  /** Whose saved state applies; unset on a detached `HEAD`, which keeps none. */
  readonly branch?: string;
  /** Gates and reviewer result reused from a run on the same diff and config (R8). */
  readonly reused: boolean;
  /** Paths left out of the diff as uncommitted. */
  readonly uncommitted: readonly string[];
  readonly classification?: Classification;
  readonly selection?: Selection;
  /** Unset when the gates did not run. */
  readonly gates?: GateResult;
  /** Whether a reviewer run was started, or why not; the saved one's when `reused`. */
  readonly reviewer:
    { readonly ran: true } | { readonly ran: false; readonly why: string };
  /** Resolved and not dismissed. */
  readonly findings: readonly Finding[];
  /** Dismissed on this branch, with the reason. */
  readonly rejected: readonly RejectedFinding[];
  /** Each sets `classification.needsHuman`. */
  readonly decisions: readonly Decision[];
  /** Spent by this run's reviewer, a failed run included; added to the branch total. */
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
  /** Reads files outside the diff at `HEAD`, and backs the default `branchDiff` and `currentBranch`. */
  readonly git?: GitRunner;
  /** Undefined on a detached `HEAD`. */
  readonly currentBranch?: (cwd: string) => Promise<string | undefined>;
  /** Saved results and dismissals; `openState(cwd)` when unset. */
  readonly state?: State;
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
    reused: false,
    uncommitted: [],
    reviewer: { ran: false, why: "failed" },
    findings: [],
    rejected: [],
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
  const branch = await (
    deps.currentBranch ?? ((dir) => gitCurrentBranch(dir, git))
  )(cwd);
  const outcome = progress({
    verdict: "error",
    base: diff.base,
    mergeBase: diff.mergeBase,
    head: diff.head,
    hash: diff.hash,
    ...(branch === undefined ? {} : { branch }),
    reused: false,
    uncommitted: diff.uncommitted,
    classification,
    selection,
    reviewer: { ran: false, why: "failed" },
    findings: [],
    rejected: [],
    decisions: [],
    usage: emptyUsage,
  });

  const state =
    branch === undefined ? undefined : (deps.state ?? openState(cwd));
  const run: Run = {
    cwd,
    signal,
    loaded,
    diff,
    classification,
    selection,
    deps,
    git,
    progress,
    ledger: state && branch !== undefined ? { state, branch } : undefined,
  };

  if (state === undefined || branch === undefined)
    return finish(await check(outcome, run), []);
  const key = resultKey(diff.hash, loaded);
  const saved = await state.readResult(branch, key, savedSchema);
  let result: ReviewOutcome;
  if (saved) {
    result = progress({
      ...outcome,
      ...saved,
      verdict: saved.gates.ok ? verdictOf(saved.findings) : "blocking",
      reused: true,
    });
  } else {
    result = await check(outcome, run);
    // An error is no review result, and may be transient: never saved.
    if (result.verdict !== "error" && result.gates !== undefined) {
      const toSave: Saved = {
        gates: result.gates,
        reviewer: result.reviewer,
        findings: result.findings,
        decisions: result.decisions,
      };
      // A cache: failing to save must not lose the review.
      await state.saveResult(branch, key, toSave).catch(() => undefined);
    }
  }
  return finish(result, await state.readDismissals(branch));
}

const savedSchema = z.object({
  gates: z.union([
    z.object({ ok: z.literal(true) }),
    z.object({
      ok: z.literal(false),
      command: z.string(),
      exitCode: z.int().nullable(),
      timedOut: z.boolean(),
      tail: z.string(),
    }),
  ]),
  reviewer: z.union([
    z.object({ ran: z.literal(true) }),
    z.object({ ran: z.literal(false), why: z.string() }),
  ]),
  findings: z.array(
    reviewerFindingSchema.extend({
      id: z.string(),
      cited: z.boolean(),
      blocking: z.boolean(),
    }),
  ),
  decisions: z.array(decisionSchema),
});
type Saved = Required<
  Pick<ReviewOutcome, "gates" | "reviewer" | "findings" | "decisions">
>;

/** Diff hash, effective config, instructions file and lens: everything a review's result depends on. */
function resultKey(hash: string, loaded: LoadedConfig): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        hash,
        loaded.config,
        loaded.instructionsPath,
        loaded.instructions,
        LENS,
      ]),
    )
    .digest("hex");
}

const verdictOf = (findings: readonly Finding[]): Verdict =>
  findings.some((f) => f.blocking) ? "blocking" : "clear";

/** Applies dismissals and decisions to a result; gate failures and errors pass through. */
function finish(
  result: ReviewOutcome,
  dismissals: readonly Dismissal[],
): ReviewOutcome {
  if (result.verdict === "error" || result.gates?.ok !== true) return result;
  const reasons = new Map(dismissals.map((d) => [d.id, d.reason]));
  const findings: Finding[] = [];
  const rejected: RejectedFinding[] = [];
  for (const f of result.findings) {
    const reason = reasons.get(f.id);
    if (reason === undefined) findings.push(f);
    else rejected.push({ ...f, reason });
  }
  const classification = result.decisions.reduce<Classification | undefined>(
    (c, d) => c && withNeedsHuman(c, `decision: ${d.title}`),
    result.classification,
  );
  return {
    ...result,
    verdict: verdictOf(findings),
    findings,
    rejected,
    ...(classification === undefined ? {} : { classification }),
  };
}

interface Run {
  readonly cwd: string;
  readonly signal: AbortSignal | undefined;
  readonly loaded: LoadedConfig;
  readonly diff: BranchDiff;
  readonly classification: Classification;
  readonly selection: Selection;
  readonly deps: ReviewDeps;
  readonly git: GitRunner;
  readonly progress: (o: ReviewOutcome) => ReviewOutcome;
  /** The branch's token total; unset on a detached `HEAD`. */
  readonly ledger:
    { readonly state: State; readonly branch: string } | undefined;
}

/** Verdict `error` and `needsHuman`, with `line` as the error. */
function capped(
  outcome: ReviewOutcome,
  classification: Classification,
  line: string,
  reviewer: ReviewOutcome["reviewer"],
): ReviewOutcome {
  return {
    ...outcome,
    verdict: "error",
    error: line,
    reviewer,
    classification: withNeedsHuman(classification, line),
  };
}

/** Gates, then the reviewer when due. Findings before dismissals. */
async function check(
  start: ReviewOutcome,
  {
    cwd,
    signal,
    loaded,
    diff,
    classification,
    selection,
    deps,
    git,
    progress,
    ledger,
  }: Run,
): Promise<ReviewOutcome> {
  let outcome = start;
  const { config } = loaded;

  let gates: GateResult;
  try {
    gates = await (deps.runGates ?? runGateCommands)(config.gates, {
      cwd,
      timeoutMs: config.gateTimeoutMs,
      ...(signal === undefined ? {} : { signal }),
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

  const spent = ledger
    ? totalTokens((await ledger.state.readUsage(ledger.branch)).tokens)
    : undefined;
  const cap = runCap(config.review, spent);
  if (cap === undefined)
    return capped(
      outcome,
      classification,
      branchCapLine(config.review, spent ?? 0),
      {
        ran: false,
        why: "over max_branch_tokens",
      },
    );
  // A failed write must not lose the review.
  const record = async (usage: Usage) => {
    if (ledger)
      await ledger.state.addUsage(ledger.branch, usage).catch(() => undefined);
  };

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
      maxTokens: cap.maxTokens,
      ...(signal === undefined ? {} : { signal }),
    });
  } catch (error) {
    if (error instanceof ReviewerError) {
      outcome = progress({ ...outcome, usage: error.usage });
      await record(error.usage);
      if (error.kind === "token-cap")
        return capped(outcome, classification, cappedLine(config.review, cap), {
          ran: true,
        });
      throw new Error(`reviewer ${error.kind}: ${firstLine(error)}`, {
        cause: error,
      });
    }
    throw error;
  } finally {
    await reviewer.close().catch(() => undefined);
  }
  outcome = progress({ ...outcome, usage: result.usage });
  await record(result.usage);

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
