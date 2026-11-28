// Programmatic API (ADR-001 D7). The CLI and coding-agent integrations are thin wrappers around it.
import { readFileSync } from "node:fs";

const pkg = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string };

export const VERSION: string = pkg.version;

export * from "./core/reviewer.js";
export * from "./core/findings.js";
export * from "./core/config.js";
export * from "./core/review.js";
export * from "./core/limits.js";
export * from "./core/classify.js";
export * from "./core/selection.js";
export * from "./core/state.js";
export * from "./core/github.js";
export * from "./core/digest.js";
export * from "./core/gates.js";
export * from "./core/git.js";
export type { Kind, Loop, Reason } from "./core/loops.js";
export type { Tier } from "./core/tiers.js";
export {
  createOpencodeReviewer,
  type OpencodeReviewerOptions,
} from "./adapters/opencode/reviewer.js";
