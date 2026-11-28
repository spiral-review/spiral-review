import { describe, expect, it } from "vitest";
import { parseConfig } from "./config.js";
import { formatCoverage, selectDiff, type SelectFile } from "./selection.js";

/** A file whose diff is `bytes` bytes long. */
const file = (path: string, bytes = 10, oldPath?: string): SelectFile => ({
  path,
  ...(oldPath === undefined ? {} : { oldPath }),
  diff: `${path}:`.padEnd(bytes, "x").slice(0, Math.max(bytes, 0)),
});
const config = (toml = "") => parseConfig(toml);
const paths = (fs: readonly { path: string }[]) => fs.map((f) => f.path);

describe("selectDiff", () => {
  it("AC7b: leaves docs out of the reviewer's diff and lists them apart", () => {
    const s = selectDiff(
      [file("docs/prd/002_docs.md"), file("README.md")],
      config(),
    );
    expect(s.diff).toBe("");
    expect(s.included).toEqual([]);
    expect(s.docs).toEqual(["docs/prd/002_docs.md", "README.md"]);
    expect(s.leftOut).toEqual([]);
    expect(s.code).toEqual({ reviewed: 0, total: 0, partial: false });
  });

  it("AC7b: no docs reach the reviewer in a mixed diff, configured docs globs included", () => {
    const s = selectDiff(
      [file("handbook/a.txt"), file("src/a.ts"), file("docs/x.md")],
      config("[tiers]\ndocs = ['handbook/**']"),
    );
    expect(s.diff).toBe(file("src/a.ts").diff);
    expect(s.docs).toEqual(["handbook/a.txt", "docs/x.md"]);
    expect(s.code).toEqual({ reviewed: 1, total: 1, partial: false });
  });

  it("leaves out lockfiles, generated and skipped paths by name, outside code coverage", () => {
    const s = selectDiff(
      [
        file("pnpm-lock.yaml"),
        file("src/generated/api.ts"),
        file("vendor/lib.js"),
        file("src/a.ts"),
      ],
      config("skip = ['vendor/**']"),
    );
    expect(s.leftOut).toEqual([
      { path: "pnpm-lock.yaml", reason: "lockfile" },
      { path: "src/generated/api.ts", reason: "generated" },
      { path: "vendor/lib.js", reason: "skipped" },
    ]);
    expect(paths(s.included)).toEqual(["src/a.ts"]);
    expect(s.diff).toBe(file("src/a.ts").diff);
    expect(s.code).toEqual({ reviewed: 1, total: 1, partial: false });
  });

  it("treats a rename as docs or left out only when both paths are", () => {
    const s = selectDiff(
      [file("src/a.md", 10, "src/a.ts"), file("vendor/b.js", 10, "lib/b.js")],
      config("skip = ['vendor/**']"),
    );
    expect(s.docs).toEqual([]);
    expect(paths(s.included)).toEqual(["src/a.md", "vendor/b.js"]);
    expect(s.leftOut).toEqual([]);
  });

  it("sends a diff within max_diff_bytes whole, in its order", () => {
    const files = [
      file("src/b.ts", 40),
      file("a.test.ts", 30),
      file("x.ts", 30),
    ];
    const s = selectDiff(files, config("[review]\nmax_diff_bytes = 100"));
    expect(s.diff).toBe(files.map((f) => f.diff).join(""));
    expect(s.bytes).toBe(100);
    expect(s.code).toEqual({ reviewed: 3, total: 3, partial: false });
    expect(formatCoverage(s.code)).toBe("reviewed 3/3 files");
  });

  it("measures size in UTF-8 bytes", () => {
    const f = { path: "src/a.ts", diff: "é".repeat(60) }; // 120 bytes
    const s = selectDiff([f], config("[review]\nmax_diff_bytes = 100"));
    expect(s.included).toEqual([]);
    expect(s.leftOut).toEqual([
      { path: "src/a.ts", reason: "over max_diff_bytes" },
    ]);
    expect(s.code).toEqual({ reviewed: 0, total: 1, partial: true });
  });

  it("over max_diff_bytes, takes whole-file diffs by priority (sensitive, source, tests) and lists the rest", () => {
    const s = selectDiff(
      [
        file("src/a.test.ts", 30),
        file("src/b.ts", 30),
        file("src/auth/login.ts", 30),
        file("package.json", 30),
        file("src/c.ts", 30),
      ],
      config("[review]\nmax_diff_bytes = 100"),
    );
    expect(s.included).toEqual([
      { path: "src/auth/login.ts", priority: "sensitive" },
      { path: "package.json", priority: "sensitive" },
      { path: "src/b.ts", priority: "source" },
    ]);
    expect(s.diff).toBe(
      ["src/auth/login.ts", "package.json", "src/b.ts"]
        .map((p) => file(p, 30).diff)
        .join(""),
    );
    expect(s.bytes).toBe(90);
    expect(s.leftOut).toEqual([
      { path: "src/c.ts", reason: "over max_diff_bytes" },
      { path: "src/a.test.ts", reason: "over max_diff_bytes" },
    ]);
    expect(s.code).toEqual({ reviewed: 3, total: 5, partial: true });
    expect(formatCoverage(s.code)).toBe("reviewed 3/5 files");
  });

  it("skips a file over the remaining bytes and fits later smaller ones", () => {
    const s = selectDiff(
      [
        file("src/big.ts", 120),
        file("src/a.ts", 30),
        file("src/a.test.ts", 60),
      ],
      config("[review]\nmax_diff_bytes = 100"),
    );
    expect(paths(s.included)).toEqual(["src/a.ts", "src/a.test.ts"]);
    expect(s.leftOut).toEqual([
      { path: "src/big.ts", reason: "over max_diff_bytes" },
    ]);
  });

  it("uses configured sensitive globs and the instructions file for priority", () => {
    const s = selectDiff(
      [
        file("src/a.ts", 60),
        file("src/core/pay.ts", 60),
        file("RULES.txt", 30),
      ],
      config(
        "instructions = 'RULES.txt'\n[review]\nmax_diff_bytes = 100\n[tiers]\nsensitive = ['src/core/**']",
      ),
    );
    expect(paths(s.included)).toEqual(["src/core/pay.ts", "RULES.txt"]);
  });

  it("docs coverage is never partial code coverage, however large the docs", () => {
    const s = selectDiff(
      [file("docs/big.md", 10_000), file("src/a.ts", 10)],
      config("[review]\nmax_diff_bytes = 100"),
    );
    expect(s.docs).toEqual(["docs/big.md"]);
    expect(s.code).toEqual({ reviewed: 1, total: 1, partial: false });
    expect(s.leftOut).toEqual([]);
  });
});
