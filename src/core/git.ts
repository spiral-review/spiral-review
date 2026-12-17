// The branch diff under review: committed changes from the merge base with the base to `HEAD`.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";

/** Runs `git` with `args` in `cwd`; resolves stdout, rejects a `GitError` on a non-zero exit. */
export type GitRunner = (
  args: readonly string[],
  cwd: string,
  input?: string,
  env?: NodeJS.ProcessEnv,
) => Promise<Buffer>;

export class GitError extends Error {
  override readonly name = "GitError";
}

export const REMOTE = "origin";

export type FileStatus = "added" | "modified" | "deleted" | "renamed";

export interface ChangedFile {
  /** Repo-relative path at `HEAD`; the old path for a deleted file. */
  readonly path: string;
  /** Path at the merge base; renamed files only. */
  readonly oldPath?: string;
  readonly status: FileStatus;
  /** Lines added and removed; 0 for a binary file. */
  readonly added: number;
  readonly removed: number;
  readonly binary: boolean;
  /** Text at the merge base; null when added, binary or a submodule. */
  readonly before: string | null;
  /** Text at `HEAD`; null when deleted, binary or a submodule. */
  readonly after: string | null;
  /** This file's unified diff, `a/`/`b/` prefixes. */
  readonly diff: string;
}

export interface BranchDiff {
  /** The base ref as given or resolved, e.g. `origin/main`. */
  readonly base: string;
  readonly mergeBase: string;
  readonly head: string;
  /** Sorted by path. */
  readonly files: readonly ChangedFile[];
  /** The whole unified diff: the files' diffs in order. */
  readonly diff: string;
  /** SHA-256 of `diff`; independent of the base commit and the user's git config. */
  readonly hash: string;
  /** Paths with uncommitted changes, untracked included, left out of the diff. Sorted. */
  readonly uncommitted: readonly string[];
}

export interface BranchDiffOptions {
  /** Base ref; the remote's default branch when unset. */
  readonly base?: string;
  readonly git?: GitRunner;
}

// Settings that would change the diff's text, pinned so output and hash ignore the user's config.
const CONFIG = [
  "-c",
  "core.quotePath=true",
  "-c",
  "color.ui=never",
  "-c",
  "diff.noprefix=false",
  "-c",
  "diff.mnemonicPrefix=false",
  "-c",
  "diff.renames=true",
  "-c",
  "diff.suppressBlankEmpty=false",
];
const DIFF = [
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--no-relative",
  "--find-renames",
  "--diff-algorithm=myers",
  "--indent-heuristic",
];
// `--unified` implies `--patch`, so only the patch takes it.
const PATCH = [
  "--patch",
  "--unified=3",
  "--inter-hunk-context=0",
  "--full-index",
  "--src-prefix=a/",
  "--dst-prefix=b/",
];

export const runGit: GitRunner = (
  args,
  cwd,
  input,
  environment = process.env,
) =>
  new Promise((resolve, reject) => {
    const env = { ...environment };
    delete env.GIT_EXTERNAL_DIFF;
    delete env.GIT_DIFF_OPTS;
    const proc = spawn("git", [...CONFIG, ...args], { cwd, env });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    proc.stdout.on("data", (b: Buffer) => out.push(b));
    proc.stderr.on("data", (b: Buffer) => err.push(b));
    proc.on("error", (e) => {
      reject(new GitError(`git: ${e.message}`));
    });
    proc.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(out));
      else {
        const line = Buffer.concat(err).toString().trim().split("\n")[0] ?? "";
        const why = line === "" ? `exit ${String(code)}` : line;
        reject(new GitError(`git ${args[0] ?? ""}: ${why}`));
      }
    });
    proc.stdin.end(input);
  });

/** Discover the repository and index from cwd while keeping the caller's replacement-ref policy. */
export async function gitForWorktree(
  cwd: string,
  git: GitRunner = runGit,
): Promise<GitRunner> {
  const environment = { ...process.env };
  // Only `git config` would consult this file; object reads use the normal config stack.
  delete environment.GIT_CONFIG;
  const [local, replaceRefs] = await Promise.all([
    git(["rev-parse", "--local-env-vars"], cwd),
    git(
      [
        "config",
        "--type=bool",
        "--default=true",
        "--get",
        "core.useReplaceRefs",
      ],
      cwd,
      undefined,
      environment,
    ),
  ]);
  const localVars = new Set(local.toString().trim().split(/\r?\n/));
  localVars.delete("GIT_NO_REPLACE_OBJECTS");
  localVars.delete("GIT_REPLACE_REF_BASE");
  const env = Object.fromEntries(
    Object.entries(environment).filter(
      ([key]) => !localVars.has(key.toUpperCase()),
    ),
  );
  const config = `core.useReplaceRefs=${replaceRefs.toString().trim()}`;
  return (args, directory, input) =>
    git(["-c", config, ...args], directory, input, env);
}

const text = async (git: GitRunner, cwd: string, ...args: string[]) =>
  (await git(args, cwd)).toString().trim();

const commitOf = (git: GitRunner, cwd: string, ref: string) =>
  text(
    git,
    cwd,
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${ref}^{commit}`,
  ).catch(() => null);

/** The remote's default branch, e.g. `origin/main`: `origin/HEAD`, else `origin/main` or `origin/master`. */
export async function defaultBase(
  cwd: string,
  git: GitRunner = runGit,
): Promise<string> {
  const head = await text(
    git,
    cwd,
    "symbolic-ref",
    "--quiet",
    `refs/remotes/${REMOTE}/HEAD`,
  ).catch(() => "");
  if (head.startsWith("refs/remotes/"))
    return head.slice("refs/remotes/".length);
  for (const name of ["main", "master"]) {
    const ref = `${REMOTE}/${name}`;
    if ((await commitOf(git, cwd, ref)) !== null) return ref;
  }
  throw new GitError(
    `no default branch for ${REMOTE}: run \`git remote set-head ${REMOTE} --auto\` or pass --base`,
  );
}

interface RawEntry {
  status: FileStatus;
  path: string;
  oldPath?: string;
  oldBlob: string | null;
  newBlob: string | null;
}

const NULL_SHA = /^0+$/;
const GITLINK = "160000";

function parseRaw(out: string): RawEntry[] {
  const t = out.split("\0");
  const entries: RawEntry[] = [];
  for (let i = 0; i + 1 < t.length;) {
    const [oldMode, newMode, oldSha, newSha, code] = (t[i++] ?? "")
      .slice(1)
      .split(" ");
    const blob = (mode?: string, sha?: string) =>
      !sha || NULL_SHA.test(sha) || mode === GITLINK ? null : sha;
    const oldBlob = blob(oldMode, oldSha);
    const newBlob = blob(newMode, newSha);
    const p = t[i++] ?? "";
    switch (code?.[0]) {
      case "A":
        entries.push({ status: "added", path: p, oldBlob, newBlob });
        break;
      case "D":
        entries.push({ status: "deleted", path: p, oldBlob, newBlob });
        break;
      case "R":
        entries.push({
          status: "renamed",
          path: t[i++] ?? "",
          oldPath: p,
          oldBlob,
          newBlob,
        });
        break;
      case "C":
        // Copies are off (--find-renames only); seen anyway, a copy is an added file.
        entries.push({
          status: "added",
          path: t[i++] ?? "",
          oldBlob: null,
          newBlob,
        });
        break;
      default: // M, T
        entries.push({ status: "modified", path: p, oldBlob, newBlob });
    }
  }
  return entries;
}

function parseNumstat(
  out: string,
): { added: number; removed: number; binary: boolean }[] {
  const t = out.split("\0");
  const counts = [];
  for (let i = 0; i + 1 < t.length;) {
    const [a = "", r = "", p = ""] = (t[i++] ?? "").split("\t");
    if (p === "") i += 2; // rename: old and new path follow
    const binary = a === "-";
    counts.push({
      added: binary ? 0 : Number(a),
      removed: binary ? 0 : Number(r),
      binary,
    });
  }
  return counts;
}

/**
 * Splits a patch at its `diff --git` headers; content lines never start with one.
 * A type change prints two sections (delete, add) under one header: they join.
 */
function splitPatch(patch: string): string[] {
  const sections: string[] = [];
  let header: string | undefined;
  for (const section of patch === "" ? [] : patch.split(/^(?=diff --git )/m)) {
    const first = section.slice(0, section.indexOf("\n"));
    const last = sections.pop();
    if (last === undefined) sections.push(section);
    else if (first === header) sections.push(last + section);
    else sections.push(last, section);
    header = first;
  }
  return sections;
}

/** Reads blobs in one `git cat-file --batch`; a missing one reads as null. */
async function readBlobs(
  git: GitRunner,
  cwd: string,
  shas: readonly string[],
): Promise<Map<string, string | null>> {
  const blobs = new Map<string, string | null>();
  const unique = [...new Set(shas)];
  if (unique.length === 0) return blobs;
  const out = await git(["cat-file", "--batch"], cwd, unique.join("\n") + "\n");
  let at = 0;
  for (const sha of unique) {
    const nl = out.indexOf(0x0a, at);
    const header = out.subarray(at, nl).toString();
    at = nl + 1;
    const size = /^\S+ blob (\d+)$/.exec(header)?.[1];
    if (size === undefined) {
      blobs.set(sha, null);
      continue;
    }
    blobs.set(sha, out.subarray(at, at + Number(size)).toString());
    at += Number(size) + 1;
  }
  return blobs;
}

async function uncommitted(git: GitRunner, cwd: string): Promise<string[]> {
  const out = (
    await git(
      [
        "status",
        "--porcelain=v1",
        "-z",
        "--no-renames",
        "--untracked-files=all",
      ],
      cwd,
    )
  ).toString();
  const paths = out
    .split("\0")
    .filter((e) => e.length > 3)
    .map((e) => e.slice(3));
  return [...new Set(paths)].sort();
}

/** The branch's committed diff from its merge base with `base` to `HEAD`. Throws `GitError`. */
export async function branchDiff(
  cwd: string,
  options: BranchDiffOptions = {},
): Promise<BranchDiff> {
  const git = options.git ?? runGit;
  const base = options.base ?? (await defaultBase(cwd, git));
  const baseSha = await commitOf(git, cwd, base);
  if (baseSha === null) throw new GitError(`base ${base} is not a commit`);
  const head = await commitOf(git, cwd, "HEAD");
  if (head === null) throw new GitError("HEAD is not a commit");
  const mergeBase = await text(git, cwd, "merge-base", baseSha, head).catch(
    () => {
      throw new GitError(`no merge base with ${base}`);
    },
  );

  const range = [mergeBase, head, "--"];
  const [raw, numstat, patch, dirty] = await Promise.all([
    git(["diff", ...DIFF, "--raw", "-z", "--no-abbrev", ...range], cwd),
    git(["diff", ...DIFF, "--numstat", "-z", ...range], cwd),
    git(["diff", ...DIFF, ...PATCH, ...range], cwd),
    uncommitted(git, cwd),
  ]);
  const entries = parseRaw(raw.toString());
  const counts = parseNumstat(numstat.toString());
  const diffs = splitPatch(patch.toString());
  if (counts.length !== entries.length || diffs.length !== entries.length)
    throw new GitError("git diff: unexpected output");

  const blobs = await readBlobs(
    git,
    cwd,
    entries.flatMap((e, i) =>
      counts[i]?.binary ? [] : [e.oldBlob, e.newBlob].filter((s) => s !== null),
    ),
  );
  const read = (sha: string | null, binary: boolean) =>
    sha === null || binary ? null : (blobs.get(sha) ?? null);

  const files: ChangedFile[] = entries
    .map((e, i) => {
      const c = counts[i] ?? { added: 0, removed: 0, binary: false };
      return {
        path: e.path,
        ...(e.oldPath === undefined ? {} : { oldPath: e.oldPath }),
        status: e.status,
        ...c,
        before: read(e.oldBlob, c.binary),
        after: read(e.newBlob, c.binary),
        diff: diffs[i] ?? "",
      };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const diff = files.map((f) => f.diff).join("");
  return {
    base,
    mergeBase,
    head,
    files,
    diff,
    hash: createHash("sha256").update(diff).digest("hex"),
    uncommitted: dirty,
  };
}

/** The checked-out branch, e.g. `feat/x`; undefined on a detached `HEAD` (`symbolic-ref` fails only then). */
export async function currentBranch(
  cwd: string,
  git: GitRunner = runGit,
): Promise<string | undefined> {
  const ref = await text(git, cwd, "symbolic-ref", "--quiet", "HEAD").catch(
    () => undefined,
  );
  return ref?.startsWith("refs/heads/")
    ? ref.slice("refs/heads/".length)
    : undefined;
}
