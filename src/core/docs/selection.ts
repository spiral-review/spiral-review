import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix, relative, sep } from "node:path";
import { ConfigError, DEFAULT_INSTRUCTIONS, type Config } from "../config.js";
import { isRepoPath } from "../findings.js";
import {
  GitError,
  gitForWorktree,
  runGit,
  type BranchDiff,
  type ChangedFile,
  type GitRunner,
} from "../git.js";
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
  readonly parentPrds: readonly string[];
  /** Counts model-eligible docs; exemptions and configured skips are outside the total. */
  readonly coverage: CodeCoverage;
}

type DocsFile = SelectFile & Pick<ChangedFile, "before" | "after">;

/** Selects whole docs patches using `kindAndLoop` facts for the same files, in input order. */
export function selectDocs(
  files: readonly DocsFile[],
  classified: readonly FileLoop[],
  config: Pick<Config, "review" | "skip">,
): DocsSelection {
  if (files.length !== classified.length)
    throw new Error("docs patches and classifications have different lengths");
  const omitted: { path: string; reason: LeftOutReason }[] = [];
  const candidates = files.flatMap((file, index) => {
    const { path, oldPath, diff } = file;
    const facts = classified[index];
    if (facts?.path !== path || facts.oldPath !== oldPath)
      throw new Error(`missing or out-of-order docs classification: ${path}`);
    const { docs, boxOnly, agentRowsOnly, loop } = facts;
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
    return [{ file, loop, bytes: Buffer.byteLength(diff, "utf8") }];
  });
  const max = config.review.maxDiffBytes;
  const whole = candidates.reduce((n, file) => n + file.bytes, 0) <= max;
  const ordered = whole
    ? candidates
    : priority.flatMap((loop) => candidates.filter((f) => f.loop === loop));
  const included: typeof candidates = [];
  let bytes = 0;
  for (const candidate of ordered) {
    if (bytes + candidate.bytes > max) {
      omitted.push({
        path: candidate.file.path,
        reason: "over max_diff_bytes",
      });
      continue;
    }
    included.push(candidate);
    bytes += candidate.bytes;
  }
  return {
    diff: included.map(({ file }) => file.diff).join(""),
    bytes,
    included: included.map(({ file, loop }) => ({ path: file.path, loop })),
    omitted,
    parentPrds: parentPrds(included.map(({ file }) => file)),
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

/** Git tree paths use slashes. Backslashes and colons also affect path resolution on Windows. */
function isSnapshotPath(path: string): boolean {
  return (
    (sep === "/" || !/[:\\]/.test(path)) &&
    path
      .split("/")
      .every(
        (part) =>
          part !== "" && part !== "." && part !== ".." && !part.includes("\0"),
      )
  );
}

function parentPrds(files: readonly DocsFile[]): string[] {
  const parents = new Set<string>();
  for (const file of files) {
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
  return [...parents];
}

async function committedInstructions(
  snapshot: string,
  tracked: ReadonlyMap<string, string>,
  config: Pick<Config, "instructions">,
): Promise<string> {
  const path = posix.normalize(config.instructions ?? DEFAULT_INSTRUCTIONS);
  let real: Buffer;
  try {
    real = await realpath(join(snapshot, path), { encoding: "buffer" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    if (config.instructions === undefined) return "";
    throw new ConfigError(
      `instructions file ${path} is missing at the reviewed commit`,
      { cause: error },
    );
  }
  const resolved = committedFilePath(snapshot, real, tracked);
  if (resolved === undefined)
    throw new ConfigError(
      `instructions file ${path} must resolve to a committed file in the repo`,
    );
  return readFile(join(snapshot, resolved), "utf8");
}

function committedFilePath(
  snapshot: string,
  real: Buffer,
  tracked: ReadonlyMap<string, string>,
): string | undefined {
  const path = real.toString();
  if (!Buffer.from(path).equals(real)) return undefined;
  const resolved = relative(snapshot, path).split(sep).join("/");
  const mode = tracked.get(resolved);
  return isSnapshotPath(resolved) && mode !== undefined && mode !== "120000"
    ? resolved
    : undefined;
}

async function contextEntry(
  snapshot: string,
  path: string,
  mode: string,
  tracked: ReadonlyMap<string, string>,
): Promise<string | undefined> {
  if (mode !== "120000") return `- ${JSON.stringify(path)}`;
  let real: Buffer;
  try {
    real = await realpath(join(snapshot, path), { encoding: "buffer" });
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP")
      return undefined;
    throw error;
  }
  const resolved = committedFilePath(snapshot, real, tracked);
  // The adapter denies reads through symlinks; point it at the committed file.
  return resolved === undefined
    ? undefined
    : `- ${JSON.stringify(resolved)} (from ${JSON.stringify(path)})`;
}

interface SnapshotBlob {
  path: Buffer;
  mode: string;
  oid: string;
  size: number;
}

async function writeBlobs(
  snapshot: string,
  blobs: readonly SnapshotBlob[],
  git: GitRunner,
): Promise<void> {
  if (blobs.length === 0) return;
  const contents = await git(
    ["cat-file", "--batch"],
    snapshot,
    blobs.map((blob) => `${blob.oid}\n`).join(""),
  );
  let offset = 0;
  for (const { path, mode, size, oid } of blobs) {
    const header = `${oid} blob ${String(size)}\n`;
    const start = offset + header.length;
    const end = start + size;
    if (
      contents.toString("ascii", offset, start) !== header ||
      contents[end] !== 0x0a
    )
      throw new GitError(`cannot read committed blob for ${path.toString()}`);
    const target =
      sep === "/"
        ? Buffer.concat([Buffer.from(`${snapshot}/`), path])
        : join(snapshot, path.toString());
    const directory =
      typeof target === "string"
        ? dirname(target)
        : target.subarray(0, target.lastIndexOf(0x2f));
    await mkdir(directory, { recursive: true });
    const data = contents.subarray(start, end);
    if (mode === "120000") await symlink(data, target);
    else
      await writeFile(target, data, {
        mode: mode === "100755" ? 0o755 : 0o644,
        flag: "wx",
      });
    offset = end + 1;
  }
}

/** Populate the index for the adapter, then write raw blobs without checkout transformations. */
async function populateSnapshot(
  snapshot: string,
  head: string,
  git: GitRunner,
): Promise<Map<string, string>> {
  await git(["read-tree", head], snapshot);
  const entries = await git(["ls-tree", "-rlz", head], snapshot);
  const tracked = new Map<string, string>();
  const batchBytes = 8 * 1024 * 1024;
  let batch: SnapshotBlob[] = [];
  let bytes = 0;
  let offset = 0;
  while (offset < entries.length) {
    const end = entries.indexOf(0, offset);
    const tab = entries.indexOf(0x09, offset);
    if (end === -1 || tab === -1 || tab >= end)
      throw new GitError("unexpected committed tree output");
    const [mode, type, oid, length] = entries
      .toString("ascii", offset, tab)
      .split(/ +/);
    const path = entries.subarray(tab + 1, end);
    offset = end + 1;
    if (type === "commit") continue; // Submodule contents are not in this tree.
    const text = path.toString();
    const utf8 = Buffer.from(text).equals(path);
    if (
      !mode ||
      type !== "blob" ||
      !oid ||
      !length ||
      !isSnapshotPath(text) ||
      (sep !== "/" && !utf8)
    )
      throw new GitError(`unexpected committed tree entry: ${text}`);
    const size = Number(length);
    if (bytes + size > batchBytes || batch.length >= 1000) {
      await writeBlobs(snapshot, batch, git);
      batch = [];
      bytes = 0;
    }
    batch.push({ path, mode, oid, size });
    bytes += size;
    if (utf8) tracked.set(text, mode);
  }
  await writeBlobs(snapshot, batch, git);
  return tracked;
}

type DocsInput = Pick<
  ReviewRequest<unknown>,
  "cwd" | "diff" | "instructions" | "model"
>;

/** Gives a reviewer a temporary checkout of the captured head, even when the branch moves. */
export async function withDocsReviewInput<T>(
  cwd: string,
  branch: Pick<BranchDiff, "head">,
  selection: DocsSelection,
  config: Pick<Config, "instructions" | "review">,
  review: (input: DocsInput) => Promise<T>,
  git: GitRunner = runGit,
): Promise<T> {
  const model = config.review.model;
  if (model === undefined) throw new ConfigError("review.model is not set");
  const snapshotGit = await gitForWorktree(cwd, git);
  const temp = await mkdtemp(join(tmpdir(), "spiral-docs-"));
  try {
    const snapshot = join(await realpath(temp), "head");
    await snapshotGit(
      [
        "worktree",
        "add",
        "--detach",
        "--no-checkout",
        "--",
        snapshot,
        branch.head,
      ],
      cwd,
    );
    try {
      const tracked = await populateSnapshot(
        snapshot,
        branch.head,
        snapshotGit,
      );
      const parents = new Set(selection.parentPrds);
      const context = await Promise.all(
        [...tracked]
          .filter(([path]) => parents.has(path) || matchesAny(path, CONTEXT))
          .map(([path, mode]) => contextEntry(snapshot, path, mode, tracked)),
      );
      const contextLines = context.filter((entry) => entry !== undefined);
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
      if (contextLines.length > 0)
        parts.push(
          `Consult these committed repository files for context:\n${contextLines.join("\n")}`,
        );
      const instructions = await committedInstructions(
        snapshot,
        tracked,
        config,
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
      await snapshotGit(
        ["worktree", "remove", "--force", "--", snapshot],
        cwd,
      ).catch(() => undefined);
    }
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined);
  }
}
