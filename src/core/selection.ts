// The reviewer's diff (ADR-003 D6; decision log, docs paths): docs and dropped paths left out, the rest fit to `max_diff_bytes`.
import { DEFAULT_INSTRUCTIONS, type Config } from "./config.js";
import type { ChangedFile } from "./git.js";
import { DEFAULT_DOCS, isDocs } from "./loops.js";
import {
  isGenerated,
  isLockfile,
  isSensitive,
  isSkipped,
  isTest,
} from "./tiers.js";

export type SelectFile = Pick<ChangedFile, "path" | "oldPath" | "diff">;

/** Highest first. */
export const priorities = ["sensitive", "source", "test"] as const;
export type Priority = (typeof priorities)[number];

export type LeftOutReason =
  "lockfile" | "generated" | "skipped" | "over max_diff_bytes";

export interface CodeCoverage {
  /** Code files in the reviewer's diff. */
  readonly reviewed: number;
  /** Code files: neither docs nor lockfile, generated or skipped. */
  readonly total: number;
  /** Some code file was over `max_diff_bytes`. */
  readonly partial: boolean;
}

export interface Selection {
  /** The reviewer's diff: the included files' diffs. */
  readonly diff: string;
  /** UTF-8 bytes of `diff`. */
  readonly bytes: number;
  /** In `diff` order. */
  readonly included: readonly { path: string; priority: Priority }[];
  /** Code files not sent, docs excepted. */
  readonly leftOut: readonly { path: string; reason: LeftOutReason }[];
  readonly code: CodeCoverage;
  /** Docs paths, never sent to the code reviewer and apart from code coverage. */
  readonly docs: readonly string[];
}

const pathsOf = (f: SelectFile) =>
  f.oldPath === undefined ? [f.path] : [f.path, f.oldPath];
const bytesOf = (s: string) => Buffer.byteLength(s, "utf8");

/** "reviewed n/m files". */
export const formatCoverage = (c: CodeCoverage) =>
  `reviewed ${String(c.reviewed)}/${String(c.total)} files`;

/** Selects the reviewer's diff from a branch diff's files, in their order. */
export function selectDiff(
  files: readonly SelectFile[],
  config: Pick<Config, "tiers" | "skip" | "review" | "instructions">,
): Selection {
  const docsGlobs = [...DEFAULT_DOCS, ...config.tiers.docs];
  const instructions = config.instructions ?? DEFAULT_INSTRUCTIONS;
  const docs: string[] = [];
  const leftOut: { path: string; reason: LeftOutReason }[] = [];
  const code: { file: SelectFile; priority: Priority; bytes: number }[] = [];

  for (const file of files) {
    if (isDocs(file, docsGlobs)) {
      docs.push(file.path);
      continue;
    }
    const all = (is: (p: string) => boolean) => pathsOf(file).every(is);
    const dropped: LeftOutReason | undefined = all(isLockfile)
      ? "lockfile"
      : all(isGenerated)
        ? "generated"
        : all((p) => isSkipped(p, config.skip))
          ? "skipped"
          : undefined;
    if (dropped !== undefined) {
      leftOut.push({ path: file.path, reason: dropped });
      continue;
    }
    const priority: Priority = pathsOf(file).some((p) =>
      isSensitive(p, config.tiers.sensitive, instructions),
    )
      ? "sensitive"
      : isTest(file.path)
        ? "test"
        : "source";
    code.push({ file, priority, bytes: bytesOf(file.diff) });
  }

  const max = config.review.maxDiffBytes;
  const whole = code.reduce((n, c) => n + c.bytes, 0) <= max;
  const ordered = whole
    ? code
    : priorities.flatMap((p) => code.filter((c) => c.priority === p));
  const included: typeof code = [];
  let bytes = 0;
  for (const c of ordered) {
    if (bytes + c.bytes <= max) {
      included.push(c);
      bytes += c.bytes;
    } else leftOut.push({ path: c.file.path, reason: "over max_diff_bytes" });
  }

  return {
    diff: included.map((c) => c.file.diff).join(""),
    bytes,
    included: included.map((c) => ({
      path: c.file.path,
      priority: c.priority,
    })),
    leftOut,
    code: {
      reviewed: included.length,
      total: code.length,
      partial: included.length < code.length,
    },
    docs,
  };
}
