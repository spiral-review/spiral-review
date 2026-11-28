import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { emptyUsage, type Usage } from "./reviewer.js";
import { openState, STATE_DIR } from "./state.js";

const run = promisify(execFile);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await run("git", args, { cwd });
  return stdout.trim();
}

const usage = (input: number): Usage => ({
  tokens: { input, output: 2, reasoning: 3, cacheRead: 4, cacheWrite: 5 },
  cost: 0.5,
  steps: 1,
  attempts: 1,
});

const resultSchema = z.object({ verdict: z.string() });

let dir: string;
let repo: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "spiral-state-"));
  repo = join(dir, "repo");
  await mkdir(repo);
  await git(repo, "init", "-q", "-b", "main");
  await git(repo, "config", "user.email", "t@example.com");
  await git(repo, "config", "user.name", "t");
  await git(repo, "config", "commit.gpgsign", "false");
  await git(repo, "commit", "-q", "--allow-empty", "-m", "init");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const exclude = () => readFile(join(repo, ".git", "info", "exclude"), "utf8");
const lines = (text: string) =>
  text.split("\n").filter((line) => line === `${STATE_DIR}/`);

describe("openState", () => {
  it("reads empty state for a new branch", async () => {
    const state = openState(repo);
    expect(await state.readResult("main", "k", resultSchema)).toBeUndefined();
    expect(await state.readRounds("main")).toBe(0);
    expect(await state.readDismissals("main")).toStrictEqual([]);
    expect(await state.readUsage("main")).toStrictEqual(emptyUsage);
  });

  it("reads back the saved result for its key only", async () => {
    const state = openState(repo);
    await state.saveResult("main", "hash-1", { verdict: "clear" });
    expect(
      await state.readResult("main", "hash-1", resultSchema),
    ).toStrictEqual({ verdict: "clear" });
    expect(
      await state.readResult("main", "hash-2", resultSchema),
    ).toBeUndefined();
    await state.saveResult("main", "hash-2", { verdict: "blocking" });
    expect(
      await state.readResult("main", "hash-2", resultSchema),
    ).toStrictEqual({ verdict: "blocking" });
    expect(
      await state.readResult("main", "hash-1", resultSchema),
    ).toBeUndefined();
  });

  it("reads a result failing the caller's schema as none", async () => {
    const state = openState(repo);
    await state.saveResult("main", "k", { verdict: 1 });
    expect(await state.readResult("main", "k", resultSchema)).toBeUndefined();
  });

  it("counts rounds", async () => {
    const state = openState(repo);
    expect(await state.addRound("main")).toBe(1);
    expect(await state.addRound("main")).toBe(2);
    expect(await openState(repo).readRounds("main")).toBe(2);
  });

  it("keeps dismissals with their reasons, the latest reason per ID", async () => {
    const state = openState(repo);
    await state.addDismissal("main", { id: "F-aaaaaa", reason: "not a bug" });
    await state.addDismissal("main", { id: "F-bbbbbb", reason: "intended" });
    await state.addDismissal("main", { id: "F-aaaaaa", reason: "by design" });
    expect(await openState(repo).readDismissals("main")).toStrictEqual([
      { id: "F-aaaaaa", reason: "by design" },
      { id: "F-bbbbbb", reason: "intended" },
    ]);
  });

  it("adds usage to the branch total", async () => {
    const state = openState(repo);
    await state.addUsage("main", usage(10));
    const total = await state.addUsage("main", usage(20));
    expect(total).toStrictEqual({
      tokens: {
        input: 30,
        output: 4,
        reasoning: 6,
        cacheRead: 8,
        cacheWrite: 10,
      },
      cost: 1,
      steps: 2,
      attempts: 2,
    });
    expect(await openState(repo).readUsage("main")).toStrictEqual(total);
  });

  it("keeps each branch apart, `/` in branch names included", async () => {
    const state = openState(repo);
    const branches = ["main", "feat/x", "feat/x/y", "feat%2Fx", "feat"];
    for (const [i, branch] of branches.entries()) {
      await state.saveResult(branch, "k", { verdict: branch });
      for (let r = 0; r <= i; r++) await state.addRound(branch);
      await state.addDismissal(branch, { id: "F-000000", reason: branch });
      await state.addUsage(branch, usage(i + 1));
    }
    const reread = openState(repo);
    for (const [i, branch] of branches.entries()) {
      expect(await reread.readResult(branch, "k", resultSchema)).toStrictEqual({
        verdict: branch,
      });
      expect(await reread.readRounds(branch)).toBe(i + 1);
      expect(await reread.readDismissals(branch)).toStrictEqual([
        { id: "F-000000", reason: branch },
      ]);
      expect((await reread.readUsage(branch)).tokens.input).toBe(i + 1);
    }
  });

  it("reads an unreadable state file as empty", async () => {
    const state = openState(repo);
    await state.saveResult("feat/x", "k", { verdict: "clear" });
    await state.addRound("feat/x");
    await state.addDismissal("feat/x", { id: "F-aaaaaa", reason: "r" });
    await state.addUsage("feat/x", usage(1));
    const branchDir = join(repo, STATE_DIR, "branches", "feat%2Fx");
    for (const file of [
      "result.json",
      "rounds.json",
      "dismissals.json",
      "usage.json",
    ]) {
      await writeFile(join(branchDir, file), "{not json");
    }
    expect(await state.readResult("feat/x", "k", resultSchema)).toBeUndefined();
    expect(await state.readRounds("feat/x")).toBe(0);
    expect(await state.readDismissals("feat/x")).toStrictEqual([]);
    expect((await state.readUsage("feat/x")).tokens.input).toBe(0);
    // Wrong shape, valid JSON.
    await writeFile(join(branchDir, "rounds.json"), '"three"');
    expect(await state.readRounds("feat/x")).toBe(0);
    expect(await state.addRound("feat/x")).toBe(1);
  });

  it("adds `.spiral-review/` to `info/exclude` once, never to `.gitignore`", async () => {
    await openState(repo).addRound("main");
    await openState(repo).addRound("main");
    const state = openState(repo);
    await state.saveResult("main", "k", { verdict: "clear" });
    await state.addUsage("main", usage(1));
    expect(lines(await exclude())).toHaveLength(1);
    await expect(readFile(join(repo, ".gitignore"))).rejects.toThrow();
    expect(await git(repo, "status", "--porcelain")).toBe("");
  });

  it("keeps the existing `info/exclude` lines", async () => {
    await writeFile(join(repo, ".git", "info", "exclude"), "*.log");
    await openState(repo).addRound("main");
    expect(await exclude()).toBe(`*.log\n${STATE_DIR}/\n`);
  });

  it("creates a missing `info/` directory", async () => {
    await rm(join(repo, ".git", "info"), { recursive: true });
    await openState(repo).addRound("main");
    expect(lines(await exclude())).toHaveLength(1);
  });

  it("excludes through the shared `info/exclude` from a linked worktree", async () => {
    const linked = join(dir, "linked");
    await git(repo, "worktree", "add", "-q", "-b", "feat/w", linked);
    const state = openState(linked);
    await state.addRound("feat/w");
    expect(lines(await exclude())).toHaveLength(1);
    expect(await state.readRounds("feat/w")).toBe(1);
    expect(await openState(repo).readRounds("feat/w")).toBe(0);
    expect(await git(linked, "status", "--porcelain")).toBe("");
    await openState(repo).addRound("main");
    expect(lines(await exclude())).toHaveLength(1);
  });

  it("leaves no temporary files behind", async () => {
    const state = openState(repo);
    await Promise.all([
      state.saveResult("main", "k", { verdict: "clear" }),
      state.addDismissal("main", { id: "F-aaaaaa", reason: "r" }),
    ]);
    expect(
      (await readdir(join(repo, STATE_DIR, "branches", "main"))).sort(),
    ).toStrictEqual(["dismissals.json", "result.json"]);
  });
});
