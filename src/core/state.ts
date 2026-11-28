// Per-branch state under `.spiral-review/` in the worktree root, git-excluded (R13).
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFile,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { addUsage, emptyUsage, type Usage } from "./reviewer.js";

export const STATE_DIR = ".spiral-review";

export interface Dismissal {
  readonly id: string;
  readonly reason: string;
}

export interface State {
  /** The saved result when its key (diff hash and config) matches; `schema` validates it. */
  readResult<T>(
    branch: string,
    key: string,
    schema: z.ZodType<T>,
  ): Promise<T | undefined>;
  /** Replaces the branch's saved result. */
  saveResult(branch: string, key: string, result: unknown): Promise<void>;
  readRounds(branch: string): Promise<number>;
  /** Returns the new count. */
  addRound(branch: string): Promise<number>;
  readDismissals(branch: string): Promise<readonly Dismissal[]>;
  /** A dismissed ID keeps its latest reason. */
  addDismissal(branch: string, dismissal: Dismissal): Promise<void>;
  readUsage(branch: string): Promise<Usage>;
  /** Returns the new branch total. */
  addUsage(branch: string, usage: Usage): Promise<Usage>;
}

const count = z.int().nonnegative();
const resultFile = z.object({ key: z.string(), result: z.unknown() });
const dismissalsFile = z.array(
  z.object({ id: z.string().min(1), reason: z.string().min(1) }),
);
const usageFile = z.object({
  tokens: z.object({
    input: count,
    output: count,
    reasoning: count,
    cacheRead: count,
    cacheWrite: count,
  }),
  cost: z.number().nonnegative(),
  steps: count,
  attempts: count,
});

const run = promisify(execFile);

/** State of the worktree whose top-level directory is `root`. */
export function openState(root: string): State {
  let excluded: Promise<void> | undefined;
  const branchDir = (branch: string) =>
    join(root, STATE_DIR, "branches", encodeURIComponent(branch));

  /** Missing, unreadable or invalid reads as `undefined`. */
  async function read<T>(
    branch: string,
    file: string,
    schema: z.ZodType<T>,
  ): Promise<T | undefined> {
    try {
      const text = await readFile(join(branchDir(branch), file), "utf8");
      const parsed = schema.safeParse(JSON.parse(text));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  async function write(
    branch: string,
    file: string,
    value: unknown,
  ): Promise<void> {
    excluded ??= exclude(root);
    try {
      await excluded;
    } catch (error) {
      excluded = undefined;
      throw error;
    }
    const dir = branchDir(branch);
    await mkdir(dir, { recursive: true });
    const path = join(dir, file);
    const temp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`);
      await rename(temp, path);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }

  const readRounds = async (branch: string) =>
    (await read(branch, "rounds.json", count)) ?? 0;
  const readDismissals = async (branch: string) =>
    (await read(branch, "dismissals.json", dismissalsFile)) ?? [];
  const readUsage = async (branch: string) =>
    (await read(branch, "usage.json", usageFile)) ?? emptyUsage;

  return {
    async readResult(branch, key, schema) {
      const saved = await read(branch, "result.json", resultFile);
      if (saved?.key !== key) return undefined;
      const parsed = schema.safeParse(saved.result);
      return parsed.success ? parsed.data : undefined;
    },
    async saveResult(branch, key, result) {
      await write(branch, "result.json", { key, result });
    },
    readRounds,
    async addRound(branch) {
      const rounds = (await readRounds(branch)) + 1;
      await write(branch, "rounds.json", rounds);
      return rounds;
    },
    readDismissals,
    async addDismissal(branch, { id, reason }) {
      const rest = (await readDismissals(branch)).filter((d) => d.id !== id);
      const all = [...rest, { id, reason }].sort((a, b) =>
        a.id.localeCompare(b.id),
      );
      await write(branch, "dismissals.json", all);
    },
    readUsage,
    async addUsage(branch, usage) {
      const total = addUsage(await readUsage(branch), usage);
      await write(branch, "usage.json", total);
      return total;
    },
  };
}

/** Adds `.spiral-review/` once to `info/exclude` of the git common dir, shared by linked worktrees. */
async function exclude(root: string): Promise<void> {
  const { stdout } = await run(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: root },
  );
  const info = join(stdout.trim(), "info");
  const file = join(info, "exclude");
  let text = "";
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const patterns = new Set([STATE_DIR, `${STATE_DIR}/`, `/${STATE_DIR}/`]);
  if (text.split(/\r?\n/).some((line) => patterns.has(line.trim()))) return;
  await mkdir(info, { recursive: true });
  const separator = text === "" || text.endsWith("\n") ? "" : "\n";
  await appendFile(file, `${separator}${STATE_DIR}/\n`);
}
