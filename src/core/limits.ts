// Token caps per review and per branch (plan 003; roadmap R6).
import type { Config } from "./config.js";

/** The cap that binds a run. */
export interface RunCap {
  readonly maxTokens: number;
  readonly cap: "review" | "branch";
}

type Limits = Pick<Config["review"], "maxTokens" | "maxBranchTokens">;

/**
 * A run's cap: the lesser of `max_tokens` and what the branch has left.
 * `spent` is the branch total, undefined when the branch keeps none (detached `HEAD`).
 * Undefined when the branch is at its cap.
 */
export function runCap(
  review: Limits,
  spent: number | undefined,
): RunCap | undefined {
  if (spent === undefined)
    return { maxTokens: review.maxTokens, cap: "review" };
  const left = review.maxBranchTokens - spent;
  if (left <= 0) return undefined;
  return left < review.maxTokens
    ? { maxTokens: left, cap: "branch" }
    : { maxTokens: review.maxTokens, cap: "review" };
}

/** One line: the branch is at its cap, so no reviewer runs. */
export function branchCapLine(review: Limits, spent: number): string {
  return `token cap: branch at max_branch_tokens (${String(review.maxBranchTokens)}), ${String(spent)} spent; not reviewed`;
}

/** One line: a run stopped over its cap. */
export function cappedLine(review: Limits, cap: RunCap): string {
  return cap.cap === "review"
    ? `token cap: review stopped over max_tokens (${String(review.maxTokens)})`
    : `token cap: review stopped over max_branch_tokens (${String(review.maxBranchTokens)}), ${String(cap.maxTokens)} left on the branch`;
}
