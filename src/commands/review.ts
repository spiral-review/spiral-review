// `spiral-review review`: the branch's verdict for the coding agent; exit 1 only on blocking (R7).
import { createOpencodeReviewer } from "../adapters/opencode/reviewer.js";
import type { Finding } from "../core/findings.js";
import { runGit } from "../core/git.js";
import {
  runReview,
  type ReviewDeps,
  type ReviewOutcome,
} from "../core/review.js";
import { formatCoverage } from "../core/selection.js";
import { interruptedCode } from "./signals.js";

export interface ReviewCommandOptions {
  readonly base?: string;
  readonly json?: boolean;
}

export interface ReviewCommandDeps extends Partial<ReviewDeps> {
  /** Any directory in the repo; the review runs at its top level. */
  readonly cwd: string;
  /** Writes one line or block to stdout; `\n` is added. */
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  readonly signal?: AbortSignal;
}

/** Returns the exit code: 1 on blocking, else 0; 128 + the signal's number when interrupted. */
export async function reviewCommand(
  options: ReviewCommandOptions,
  { cwd, out, err, signal, ...deps }: ReviewCommandDeps,
): Promise<number> {
  const git = deps.git ?? runGit;
  const root = await git(["rev-parse", "--show-toplevel"], cwd).then(
    (b) => b.toString().trim(),
    () => cwd,
  );
  const outcome = await runReview(
    {
      cwd: root,
      ...(options.base === undefined ? {} : { base: options.base }),
      ...(signal === undefined ? {} : { signal }),
    },
    {
      createReviewer: (config) =>
        createOpencodeReviewer({
          maxSteps: config.review.maxSteps,
          timeoutMs: config.review.timeoutMs,
        }),
      ...deps,
    },
  );
  if (signal?.aborted) {
    err("spiral-review: interrupted");
    return interruptedCode(signal);
  }
  if (options.json) out(JSON.stringify(outcome, null, 2));
  else out(formatOutcome(outcome));
  return outcome.verdict === "blocking" ? 1 : 0;
}

/** Control characters out, one line: reviewer text must not drive the terminal. */
const oneLine = (text: string) =>
  text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .trim();

const plural = (n: number, word: string) =>
  `${String(n)} ${word}${n === 1 ? "" : "s"}`;

const place = (f: Finding) =>
  f.line > 0 ? `${f.file}:${String(f.line)}` : f.file;

/** The text output: the uncommitted note, then one status line or the blocking findings; `again` is the command to rerun. */
export function formatOutcome(
  o: ReviewOutcome,
  again = "spiral-review review",
): string {
  const lines: string[] = [];
  if (o.uncommitted.length > 0) {
    const shown = o.uncommitted.slice(0, 3).map(oneLine).join(", ");
    const more = o.uncommitted.length > 3 ? ", …" : "";
    lines.push(
      `spiral-review: ${plural(o.uncommitted.length, "uncommitted file")} left out (commit to review): ${shown}${more}`,
    );
  }
  if (o.verdict === "error") {
    lines.push(
      `spiral-review: error, not blocking: ${oneLine(o.error ?? "unknown error")}`,
    );
    return lines.join("\n");
  }

  const c = o.classification;
  const parts: string[] = [o.verdict];
  if (c)
    parts.push(
      c.kind,
      c.loop,
      c.tier,
      ...(c.needsHuman ? ["needs-human"] : []),
    );
  if (o.reviewer.ran && o.selection)
    parts.push(formatCoverage(o.selection.code));
  else if (!o.reviewer.ran && o.gates?.ok !== false)
    parts.push(`no reviewer run: ${o.reviewer.why}`);
  if (o.selection && o.selection.docs.length > 0)
    parts.push("docs: not reviewed");
  const blocking = o.findings.filter((f) => f.blocking);
  const other = o.findings.length - blocking.length;
  if (other > 0) parts.push(`${String(other)} non-blocking`);
  if (o.rejected.length > 0)
    parts.push(`${String(o.rejected.length)} dismissed`);
  if (o.reused) parts.push("reused");
  lines.push(`spiral-review: ${parts.join(" · ")}`);
  if (o.verdict !== "blocking") return lines.join("\n");

  if (o.gates && !o.gates.ok) {
    const why = o.gates.timedOut
      ? "timed out"
      : `exit ${String(o.gates.exitCode)}`;
    lines.push(`Gate failed: ${o.gates.command} (${why})`);
    if (o.gates.tail.trim() !== "") lines.push(o.gates.tail.trimEnd());
    lines.push(`Fix it, commit and run \`${again}\` again.`);
    return lines.join("\n");
  }
  lines.push(`${plural(blocking.length, "blocking finding")}:`);
  for (const f of blocking) {
    lines.push(`${f.id} ${oneLine(place(f))}: ${oneLine(f.title)}`);
    lines.push(`  Failure: ${oneLine(f.failureScenario ?? "")}`);
  }
  lines.push(
    `Verify each finding in the code. Fix a real one, commit and run \`${again}\` again; dismiss a wrong one with \`spiral-review dismiss <id> "<reason>"\`.`,
  );
  return lines.join("\n");
}
