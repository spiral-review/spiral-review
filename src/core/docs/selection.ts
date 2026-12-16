import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, relative, sep } from "node:path";
import { ConfigError, DEFAULT_INSTRUCTIONS, type Config } from "../config.js";
import { isRepoPath } from "../findings.js";
import { runGit, type BranchDiff, type GitRunner } from "../git.js";
import {
  ADRS,
  DECISION_LOG,
  loops,
  matchesAny,
  PLANS,
  PRDS,
  type FileLoop,
  type Loop,
} from "../loops.js";
import type { ReviewRequest } from "../reviewer.js";
import type { CodeCoverage, LeftOutReason, SelectFile } from "../selection.js";
import { isGenerated, isLockfile, isSkipped } from "../tiers.js";
import { DOCS_EVIDENCE, DOCS_LENSES } from "./lenses.js";
import { parseMarkdown } from "./markdown.js";

const priority = [...loops].reverse();

export interface DocsSelection {
  readonly diff: string;
  readonly bytes: number;
  readonly included: readonly { path: string; loop: Loop }[];
  readonly omitted: readonly { path: string; reason: LeftOutReason }[];
  /** Counts model-eligible docs; exemptions and configured skips are outside the total. */
  readonly coverage: CodeCoverage;
}

/** Selects whole docs patches using the per-file facts from `kindAndLoop`. */
export function selectDocs(
  files: readonly SelectFile[],
  classified: readonly FileLoop[],
  config: Pick<Config, "review" | "skip">,
): DocsSelection {
  const patches = new Map(files.map((file) => [file.path, file.diff]));
  const omitted: { path: string; reason: LeftOutReason }[] = [];
  const candidates = classified.flatMap(
    ({ path, oldPath, docs, boxOnly, agentRowsOnly, loop }) => {
      if (!docs || boxOnly || agentRowsOnly) return [];
      const paths = oldPath === undefined ? [path] : [path, oldPath];
      const reason = paths.every(isLockfile)
        ? "lockfile"
        : paths.every(isGenerated)
          ? "generated"
          : paths.every((p) => isSkipped(p, config.skip))
            ? "skipped"
            : undefined;
      if (reason !== undefined) {
        omitted.push({ path, reason });
        return [];
      }
      const diff = patches.get(path);
      if (diff === undefined) throw new Error(`missing docs patch: ${path}`);
      return [{ path, loop, diff, bytes: Buffer.byteLength(diff, "utf8") }];
    },
  );
  const max = config.review.maxDiffBytes;
  const whole = candidates.reduce((n, file) => n + file.bytes, 0) <= max;
  const ordered = whole
    ? candidates
    : priority.flatMap((loop) => candidates.filter((f) => f.loop === loop));
  const included: { path: string; loop: Loop }[] = [];
  const patchesInOrder: string[] = [];
  let bytes = 0;
  for (const file of ordered) {
    if (bytes + file.bytes > max) {
      omitted.push({ path: file.path, reason: "over max_diff_bytes" });
      continue;
    }
    included.push({ path: file.path, loop: file.loop });
    patchesInOrder.push(file.diff);
    bytes += file.bytes;
  }
  return {
    diff: patchesInOrder.join(""),
    bytes,
    included,
    omitted,
    coverage: {
      reviewed: included.length,
      total: candidates.length,
      partial: included.length < candidates.length,
    },
  };
}

const CONTEXT = [
  ADRS,
  DECISION_LOG,
  "**/AGENTS.md",
  "**/ROADMAP.md",
  "**/STRATEGY.md",
];

function parentPrds(
  branch: Pick<BranchDiff, "files">,
  selection: DocsSelection,
): Set<string> {
  const included = new Set(selection.included.map((f) => f.path));
  const parents = new Set<string>();
  for (const file of branch.files) {
    if (!included.has(file.path)) continue;
    for (const [path, text] of [
      [file.oldPath ?? file.path, file.before],
      [file.path, file.after],
    ] as const) {
      if (text === null || !matchesAny(path, [PLANS])) continue;
      for (const link of parseMarkdown(text).links) {
        if (link.image) continue;
        const urlPath = link.url.split(/[?#]/, 1)[0] ?? "";
        let decoded: string;
        try {
          decoded = decodeURIComponent(urlPath);
        } catch {
          continue;
        }
        const target = decoded.startsWith("/")
          ? posix.normalize(decoded.slice(1))
          : posix.join(posix.dirname(path), decoded);
        if (isRepoPath(target) && matchesAny(target, [PRDS]))
          parents.add(target);
      }
    }
  }
  return parents;
}

async function committedInstructions(
  snapshot: string,
  head: string,
  tracked: ReadonlySet<string>,
  config: Pick<Config, "instructions">,
  git: GitRunner,
): Promise<string> {
  const path = posix.normalize(config.instructions ?? DEFAULT_INSTRUCTIONS);
  if (tracked.has(path)) {
    const resolved = relative(snapshot, await realpath(join(snapshot, path)))
      .split(sep)
      .join("/");
    if (isRepoPath(resolved) && tracked.has(resolved))
      return (await git(["show", `${head}:${resolved}`], snapshot)).toString();
    throw new ConfigError(
      `instructions file ${path} must resolve to a committed file in the repo`,
    );
  }
  if (config.instructions !== undefined)
    throw new ConfigError(
      `instructions file ${path} is missing at the reviewed commit`,
    );
  return "";
}

type DocsInput = Pick<
  ReviewRequest<unknown>,
  "cwd" | "diff" | "instructions" | "model"
>;

/** Gives a reviewer a temporary checkout of the captured head, even when the branch moves. */
export async function withDocsReviewInput<T>(
  cwd: string,
  branch: Pick<BranchDiff, "head" | "files">,
  selection: DocsSelection,
  config: Pick<Config, "instructions" | "review">,
  review: (input: DocsInput) => Promise<T>,
  git: GitRunner = runGit,
): Promise<T> {
  const model = config.review.model;
  if (model === undefined) throw new ConfigError("review.model is not set");
  const temp = await mkdtemp(join(tmpdir(), "spiral-docs-"));
  try {
    const snapshot = join(await realpath(temp), "head");
    await git(
      ["worktree", "add", "--detach", "--", snapshot, branch.head],
      cwd,
    );
    try {
      const tracked = new Set(
        (await git(["ls-tree", "-r", "--name-only", "-z", branch.head], cwd))
          .toString()
          .split("\0")
          .filter(Boolean),
      );
      const parents = parentPrds(branch, selection);
      const context = [...tracked].filter(
        (path) => parents.has(path) || matchesAny(path, CONTEXT),
      );
      const activeLoops = new Set(selection.included.map((f) => f.loop));
      const parts = [
        DOCS_EVIDENCE,
        ...priority
          .filter((loop) => activeLoops.has(loop))
          .map((loop) => DOCS_LENSES[loop]),
      ];
      if (selection.omitted.length > 0)
        parts.push(
          `Omitted from review:\n${selection.omitted
            .map(({ path, reason }) => `- ${JSON.stringify(path)} (${reason})`)
            .join("\n")}`,
        );
      if (context.length > 0)
        parts.push(
          `Consult these committed repository files for context:\n${context
            .map((path) => `- ${JSON.stringify(path)}`)
            .join("\n")}`,
        );
      const instructions = await committedInstructions(
        snapshot,
        branch.head,
        tracked,
        config,
        git,
      );
      if (instructions.trim() !== "")
        parts.push(
          `Repository instructions (${config.instructions ?? DEFAULT_INSTRUCTIONS}):\n${instructions}`,
        );
      return await review({
        cwd: snapshot,
        diff: selection.diff,
        instructions: parts.join("\n\n"),
        model,
      });
    } finally {
      // Cleanup must not discard the result or a ReviewerError carrying usage.
      await git(["worktree", "remove", "--force", "--", snapshot], cwd).catch(
        () => undefined,
      );
    }
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined);
  }
}
