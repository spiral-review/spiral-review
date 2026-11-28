import { existsSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runGates, TAIL_LINES } from "./gates.js";

const repo = realpathSync(mkdtempSync(join(tmpdir(), "gates-")));
const run = (commands: string[], timeoutMs = 5_000) =>
  runGates(commands, { cwd: repo, timeoutMs });

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("runGates", () => {
  it("passes with no gates", async () => {
    expect(await run([])).toEqual({ ok: true });
  });

  it("runs commands through the shell in the repo root, in order", async () => {
    const out = join(repo, "order.txt");
    const result = await run([
      "pwd > order.txt",
      "echo two >> order.txt && echo three >> order.txt",
    ]);
    expect(result).toEqual({ ok: true });
    expect(readFileSync(out, "utf8")).toBe(`${repo}\ntwo\nthree\n`);
  });

  it("stops at the first non-zero exit and returns its command and output tail", async () => {
    const failing = "echo out; echo err >&2; exit 3";
    const result = await run(["true", failing, "touch never-ran.txt"]);
    expect(result).toMatchObject({
      ok: false,
      command: failing,
      exitCode: 3,
      timedOut: false,
    });
    // Two pipes: their order is not guaranteed.
    if (!result.ok)
      expect(result.tail.split("\n").sort()).toEqual(["", "err", "out"]);
    await expect(run(["test -e never-ran.txt"])).resolves.toMatchObject({
      ok: false,
    });
  });

  it("keeps only the last lines of a long output", async () => {
    const result = await run(["seq 1 1000; exit 1"]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const lines = result.tail.trimEnd().split("\n");
    expect(lines).toHaveLength(TAIL_LINES);
    expect(lines.at(-1)).toBe("1000");
  });

  it("kills a command over the timeout, its children included, and fails", async () => {
    const pidFile = join(repo, "child.pid");
    const started = Date.now();
    const result = await run(
      [`sleep 30 & echo $! > ${pidFile}; echo started; wait`, "true"],
      300,
    );
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result).toMatchObject({
      ok: false,
      timedOut: true,
      exitCode: null,
      tail: "started\n",
    });
    const child = Number(readFileSync(pidFile, "utf8"));
    await new Promise((r) => setTimeout(r, 50));
    expect(alive(child)).toBe(false);
  });

  it("settles when the shell exits, though a background process holds the output", async () => {
    const pidFile = join(repo, "bg.pid");
    const started = Date.now();
    const result = await run(
      [`sleep 30 & echo $! > ${pidFile}; echo done`],
      3_000,
    );
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(result).toEqual({ ok: true });
    const child = Number(readFileSync(pidFile, "utf8"));
    await new Promise((r) => setTimeout(r, 50));
    expect(alive(child)).toBe(false);
  });

  it("keeps output written just before a failing exit", async () => {
    const result = await run([`(sleep 30) & seq 1 3; exit 1`], 3_000);
    expect(result).toMatchObject({
      ok: false,
      exitCode: 1,
      timedOut: false,
      tail: "1\n2\n3\n",
    });
  });

  it("clamps a timeout beyond what setTimeout takes", async () => {
    expect(await run(["sleep 0.1"], Number.MAX_SAFE_INTEGER)).toEqual({
      ok: true,
    });
  });

  it("on abort, kills the running command's group and rejects with the reason", async () => {
    const pidFile = join(repo, "abort.pid");
    const controller = new AbortController();
    const started = Date.now();
    const result = runGates(
      [`sleep 30 & echo $! > ${pidFile}; wait`, "touch after-abort.txt"],
      { cwd: repo, timeoutMs: 10_000, signal: controller.signal },
    );
    while (!existsSync(pidFile) || readFileSync(pidFile, "utf8") === "")
      await new Promise((r) => setTimeout(r, 10));
    const reason = new Error("interrupted");
    controller.abort(reason);
    await expect(result).rejects.toBe(reason);
    expect(Date.now() - started).toBeLessThan(5_000);
    const child = Number(readFileSync(pidFile, "utf8"));
    await new Promise((r) => setTimeout(r, 50));
    expect(alive(child)).toBe(false);
    expect(existsSync(join(repo, "after-abort.txt"))).toBe(false);
  });

  it("runs nothing when already aborted", async () => {
    const controller = new AbortController();
    controller.abort(new Error("interrupted"));
    await expect(
      runGates(["touch never-started.txt"], {
        cwd: repo,
        timeoutMs: 5_000,
        signal: controller.signal,
      }),
    ).rejects.toThrow("interrupted");
    expect(existsSync(join(repo, "never-started.txt"))).toBe(false);
  });
});
