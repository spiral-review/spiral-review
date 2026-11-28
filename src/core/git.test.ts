import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { branchDiff, defaultBase, GitError, type ChangedFile } from "./git.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "spiral-git-")));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

let n = 0;
const remotes = new Map<string, string>();
const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "tag.gpgsign=false",
      "-c",
      "init.defaultBranch=main",
      ...args,
    ],
    { cwd, encoding: "utf8" },
  );
const write = (repo: string, path: string, text: string) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
};
const commit = (repo: string, msg = "c") => {
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", msg);
};

/** A clone of a bare remote whose default branch `main` holds `files`. */
function cloned(files: Record<string, string>, remoteHead = "main"): string {
  const id = String(n++);
  const seed = join(root, `seed${id}`);
  const remote = join(root, `remote${id}.git`);
  const repo = join(root, `repo${id}`);
  mkdirSync(seed);
  git(seed, "init", "-q", "-b", remoteHead);
  for (const [p, t] of Object.entries(files)) write(seed, p, t);
  commit(seed, "init");
  git(root, "clone", "-q", "--bare", seed, remote);
  git(root, "clone", "-q", remote, repo);
  git(repo, "switch", "-qc", "feature");
  remotes.set(repo, remote);
  return repo;
}

const lines = (k: number, tag = "l") =>
  Array.from({ length: k }, (_, i) => `${tag}${String(i)}\n`).join("");

describe("defaultBase", () => {
  it("is the remote's default branch", async () => {
    const repo = cloned({ "a.txt": "a\n" }, "trunk");
    expect(await defaultBase(repo)).toBe("origin/trunk");
  });

  it("is a GitError without a remote default branch", async () => {
    const repo = join(root, `bare${String(n++)}`);
    mkdirSync(repo);
    git(repo, "init", "-q");
    await expect(defaultBase(repo)).rejects.toThrow(GitError);
  });
});

describe("branchDiff", () => {
  it("diffs the merge base with the remote's default branch to HEAD", async () => {
    const repo = cloned({ "a.txt": "a\n" });
    write(repo, "b.txt", "b\n");
    commit(repo);
    // main moves on after the branch point: its change is not the branch's.
    const other = join(root, `other${String(n++)}`);
    git(root, "clone", "-q", remotes.get(repo) ?? "", other);
    write(other, "main-only.txt", "m\n");
    commit(other);
    git(other, "push", "-q", "origin", "main");
    git(repo, "fetch", "-q");

    const d = await branchDiff(repo);
    expect(d.base).toBe("origin/main");
    expect(d.mergeBase).toBe(git(repo, "rev-parse", "HEAD~1").trim());
    expect(d.head).toBe(git(repo, "rev-parse", "HEAD").trim());
    expect(d.files.map((f) => f.path)).toEqual(["b.txt"]);
  });

  it("diffs against a given ref", async () => {
    const repo = cloned({ "a.txt": "a\n" });
    write(repo, "b.txt", "b\n");
    commit(repo);
    git(repo, "tag", "t1");
    write(repo, "c.txt", "c\n");
    commit(repo);

    const d = await branchDiff(repo, { base: "t1" });
    expect(d.base).toBe("t1");
    expect(d.files.map((f) => f.path)).toEqual(["c.txt"]);
    await expect(branchDiff(repo, { base: "nope" })).rejects.toThrow(GitError);
  });

  it("leaves uncommitted changes out and reports them", async () => {
    const repo = cloned({ "a.txt": "a\n", "s.txt": "s\n" });
    write(repo, "b.txt", "b\n");
    commit(repo);
    write(repo, "a.txt", "dirty\n");
    write(repo, "s.txt", "staged\n");
    git(repo, "add", "s.txt");
    write(repo, "new/u.txt", "untracked\n");

    const d = await branchDiff(repo);
    expect(d.files.map((f) => f.path)).toEqual(["b.txt"]);
    expect(d.diff).not.toContain("dirty");
    expect(d.uncommitted).toEqual(["a.txt", "new/u.txt", "s.txt"]);

    const clean = cloned({ "a.txt": "a\n" });
    expect((await branchDiff(clean)).uncommitted).toEqual([]);
  });

  it("gives each file its path, status, line counts and text before and after", async () => {
    const repo = cloned({
      "mod.txt": "one\ntwo\nthree\n",
      "del.txt": "gone\ngone\n",
      "old/name.txt": lines(20),
      "bin.dat": "\0\x01",
    });
    write(repo, "mod.txt", "one\nTWO\nthree\nfour\n");
    rmSync(join(repo, "del.txt"));
    rmSync(join(repo, "old/name.txt"));
    write(repo, "new/name.txt", lines(20) + "extra\n");
    write(repo, "add.txt", "x\ny\n");
    write(repo, "bin.dat", "\0\x02");
    commit(repo);

    const d = await branchDiff(repo);
    const byPath = Object.fromEntries(d.files.map((f) => [f.path, f]));
    expect(d.files.map((f) => f.path)).toEqual([
      "add.txt",
      "bin.dat",
      "del.txt",
      "mod.txt",
      "new/name.txt",
    ]);
    expect(byPath["add.txt"]).toMatchObject<Partial<ChangedFile>>({
      status: "added",
      added: 2,
      removed: 0,
      binary: false,
      before: null,
      after: "x\ny\n",
    });
    expect(byPath["del.txt"]).toMatchObject<Partial<ChangedFile>>({
      status: "deleted",
      added: 0,
      removed: 2,
      before: "gone\ngone\n",
      after: null,
    });
    expect(byPath["mod.txt"]).toMatchObject<Partial<ChangedFile>>({
      status: "modified",
      added: 2,
      removed: 1,
      before: "one\ntwo\nthree\n",
      after: "one\nTWO\nthree\nfour\n",
    });
    expect(byPath["new/name.txt"]).toMatchObject<Partial<ChangedFile>>({
      status: "renamed",
      oldPath: "old/name.txt",
      added: 1,
      removed: 0,
      before: lines(20),
      after: lines(20) + "extra\n",
    });
    expect(byPath["bin.dat"]).toMatchObject<Partial<ChangedFile>>({
      status: "modified",
      binary: true,
      added: 0,
      removed: 0,
      before: null,
      after: null,
    });
    expect(byPath["mod.txt"]?.diff).toMatch(
      /^diff --git a\/mod.txt b\/mod.txt\n/,
    );
    expect(byPath["mod.txt"]?.diff).toContain("+TWO\n");
    expect(d.diff).toBe(d.files.map((f) => f.diff).join(""));
  });

  it("uses a/ and b/ prefixes and plain output whatever the user's git config", async () => {
    const repo = cloned({ "a.txt": lines(30), "r.txt": lines(20, "r") });
    write(
      repo,
      "a.txt",
      lines(30).replace("l3\n", "X\n").replace("l25\n", "Y\n"),
    );
    rmSync(join(repo, "r.txt"));
    write(repo, "s.txt", lines(20, "r"));
    commit(repo);
    const plain = await branchDiff(repo);

    const ext = join(root, `ext${String(n++)}.sh`);
    writeFileSync(ext, "#!/bin/sh\necho EXTERNAL\n");
    chmodSync(ext, 0o755);
    const config: [string, string][] = [
      ["diff.noprefix", "true"],
      ["diff.mnemonicPrefix", "true"],
      ["diff.srcPrefix", "x/"],
      ["diff.dstPrefix", "y/"],
      ["color.ui", "always"],
      ["color.diff", "always"],
      ["diff.external", ext],
      ["diff.renames", "false"],
      ["diff.algorithm", "patience"],
      ["diff.context", "10"],
      ["diff.interHunkContext", "30"],
      ["diff.relative", "true"],
      ["core.abbrev", "7"],
      ["core.quotePath", "false"],
    ];
    for (const [k, v] of config) git(repo, "config", k, v);

    const d = await branchDiff(repo);
    expect(d.diff).toContain("diff --git a/a.txt b/a.txt\n");
    expect(d.diff).toContain("--- a/a.txt\n+++ b/a.txt\n");
    expect(d.diff).not.toContain("\x1b[");
    expect(d.diff).not.toContain("EXTERNAL");
    expect(d.files.find((f) => f.path === "s.txt")?.status).toBe("renamed");
    expect(d.diff).toBe(plain.diff);
    expect(d.hash).toBe(plain.hash);
  });

  it("reports a type change as one modified file", async () => {
    const repo = cloned({ "a.txt": "a\n", "b.txt": "b\n" });
    rmSync(join(repo, "a.txt"));
    symlinkSync("b.txt", join(repo, "a.txt"));
    write(repo, "c.txt", "c\n");
    commit(repo);

    const d = await branchDiff(repo);
    expect(d.files.map((f) => [f.path, f.status])).toEqual([
      ["a.txt", "modified"],
      ["c.txt", "added"],
    ]);
    const a = d.files[0];
    expect(a?.before).toBe("a\n");
    expect(a?.after).toBe("b.txt");
    expect(a?.diff.match(/^diff --git /gm)).toHaveLength(2);
    expect(d.files[1]?.diff).toMatch(/^diff --git a\/c.txt b\/c.txt\n/);
  });

  it("hashes equal diffs equal and different ones differently", async () => {
    const change = (repo: string, text: string) => {
      write(repo, "a.txt", text);
      commit(repo);
    };
    const r1 = cloned({ "a.txt": "a\n" });
    const r2 = cloned({ "a.txt": "a\n", "other.txt": "o\n" });
    change(r1, "a\nb\n");
    change(r2, "a\nb\n");
    const [d1, d2] = await Promise.all([branchDiff(r1), branchDiff(r2)]);
    expect(d1.mergeBase).not.toBe(d2.mergeBase);
    expect(d1.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(d1.hash).toBe(d2.hash);
    expect((await branchDiff(r1)).hash).toBe(d1.hash);

    change(r1, "a\nc\n");
    expect((await branchDiff(r1)).hash).not.toBe(d1.hash);
  });
});
