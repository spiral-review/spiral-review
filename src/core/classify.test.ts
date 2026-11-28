import { describe, expect, it } from "vitest";
import {
  classify,
  withNeedsHuman,
  type Classification,
  type ClassifyFile,
} from "./classify.js";
import { BUILT_IN_DEFAULTS, CONFIG_FILE, parseConfig } from "./config.js";

const lines = (n: number, prefix = "x") =>
  Array.from({ length: n }, (_, i) => `${prefix}${String(i)}\n`).join("");

const modified = (
  path: string,
  before: string,
  after: string,
  added = 1,
  removed = 1,
): ClassifyFile => ({
  path,
  status: "modified",
  before,
  after,
  added,
  removed,
});
const added = (path: string, n = 1): ClassifyFile => ({
  path,
  status: "added",
  before: null,
  after: lines(n),
  added: n,
  removed: 0,
});
const deleted = (path: string): ClassifyFile => ({
  path,
  status: "deleted",
  before: "x\n",
  after: null,
  added: 0,
  removed: 1,
});
const code = (path = "src/a.ts") => modified(path, "a\n", "b\n");

const run = (files: ClassifyFile[], toml = "", source = BUILT_IN_DEFAULTS) =>
  classify(files, { config: parseConfig(toml), source });
const texts = (c: Classification) => c.reasons.map((r) => r.text);
const human = (c: Classification) =>
  texts(c).filter((t) => t.startsWith("needs-human:"));

const PLAN = ["# Plan", "", "- [ ] C01 — one", "- [ ] C02 — two", ""].join(
  "\n",
);
const HEADER = [
  "| Decision | Date | Made By |",
  "| -------- | ---- | ------- |",
  "| Old      | 1    | Owner   |",
  "",
].join("\n");

describe("PRD-001 acceptance", () => {
  it("AC1: an ADR alone is docs, strategy, at least standard, needs-human", () => {
    const c = run([added("docs/adr/ADR-004_x.md")]);
    expect(c).toMatchObject({
      kind: "docs",
      loop: "strategy",
      tier: "standard",
      needsHuman: true,
    });
    expect(human(c)).toStrictEqual([
      "needs-human: docs/adr/ADR-004_x.md is strategy loop",
    ]);
  });

  it("AC2: README.md whitespace is docs, execution, trivial", () => {
    const c = run([modified("README.md", "# A\n", "# A \n")]);
    expect(c).toMatchObject({
      kind: "docs",
      loop: "execution",
      tier: "trivial",
      needsHuman: false,
    });
  });

  it("AC3: a plan and code are mixed, feature, at least standard, needs-human", () => {
    const c = run([
      modified("docs/plans/003_x.md", PLAN, PLAN.replace("one", "uno")),
      code(),
    ]);
    expect(c).toMatchObject({
      kind: "mixed",
      loop: "feature",
      tier: "standard",
      needsHuman: true,
    });
    expect(human(c)).toStrictEqual([
      "needs-human: docs/plans/003_x.md changes a merged plan",
    ]);
  });

  it("AC3b: 600 docs lines in docs/prd/ are standard, not high-risk", () => {
    const c = run([added("docs/prd/005_x.md", 600)]);
    expect(c.tier).toBe("standard");
    expect(c.needsHuman).toBe(true);
  });

  it("AC7c: an edited decision log row is feature, standard, needs-human", () => {
    const c = run([
      modified("docs/decisions.md", HEADER, HEADER.replace("Old", "New")),
    ]);
    expect(c).toMatchObject({
      kind: "docs",
      loop: "feature",
      tier: "standard",
      needsHuman: true,
    });
  });

  it("AC7d: only an appended agent row is execution, tier by execution rules", () => {
    const after = `${HEADER.trimEnd()}\n| New | 2 | agent |\n`;
    const docsOnly = run([modified("docs/decisions.md", HEADER, after)]);
    expect(docsOnly).toMatchObject({
      kind: "docs",
      loop: "execution",
      tier: "trivial",
      needsHuman: false,
    });
    const withCode = run([
      modified("docs/decisions.md", HEADER, after),
      code(),
    ]);
    expect(withCode).toMatchObject({
      loop: "execution",
      tier: "standard",
      needsHuman: false,
    });
  });
});

describe("minimum tiers by kind and loop", () => {
  it("leaves docs in execution trivial", () => {
    expect(run([added("docs/guide.md")]).tier).toBe("trivial");
  });

  it.each([
    ["docs, feature", [added("docs/design/x.md")]],
    ["docs, strategy", [modified("ROADMAP.md", "a\n", "b\n")]],
    ["mixed, feature", [added("docs/prd/x.md"), modified("a.ts", "a", "a ")]],
    ["mixed, strategy", [added("docs/adr/x.md"), modified("a.ts", "a", "a ")]],
  ])("raises %s to standard", (_, files) => {
    const c = run(files);
    expect(c.tier).toBe("standard");
    expect(texts(c)).toContain(`standard: ${c.loop} loop minimum`);
  });

  it("keeps high-risk above the minimum", () => {
    const c = run([added("docs/prd/x.md"), code("package.json")]);
    expect(c.tier).toBe("high-risk");
    expect(texts(c).some((t) => t.startsWith("standard:"))).toBe(false);
  });

  it("leaves code and mixed in execution as the tier rules say", () => {
    expect(run([code()]).tier).toBe("standard");
    expect(run([modified("a.ts", "a", "a ")]).tier).toBe("trivial");
    expect(run([added("README.md"), modified("a.ts", "a", "a ")]).tier).toBe(
      "trivial",
    );
    expect(run([added("README.md"), code()])).toMatchObject({
      kind: "mixed",
      tier: "standard",
      needsHuman: false,
    });
  });

  it("raises a configured feature glob on code too", () => {
    const c = run(
      [modified("api/schema.ts", "a", "a ")],
      '[tiers]\nloops.feature = ["api/**"]',
    );
    expect(c).toMatchObject({
      kind: "code",
      loop: "feature",
      tier: "standard",
      needsHuman: true,
    });
  });
});

describe("needsHuman", () => {
  it("is set by a high-risk tier", () => {
    const c = run([code("src/auth/login.ts")]);
    expect(c.needsHuman).toBe(true);
    expect(human(c)).toStrictEqual(["needs-human: high-risk"]);
  });

  it.each([
    ["an added PRD", added("docs/prd/x.md"), "is a PRD"],
    ["a changed PRD", code("docs/prd/x.md"), "is a PRD"],
    ["an added plan", added("docs/plans/x.md"), "is an added plan"],
    ["a deleted plan", deleted("docs/plans/x.md"), "changes a merged plan"],
    ["a changed ADR", code("docs/adr/x.md"), "changes a merged ADR"],
    ["STRATEGY.md", added("STRATEGY.md"), "is strategy loop"],
    ["a design doc", added("docs/design/x.md"), "is feature loop"],
  ])("is set by %s", (_, file, why) => {
    const c = run([file]);
    expect(c.needsHuman).toBe(true);
    expect(human(c)).toStrictEqual([`needs-human: ${file.path} ${why}`]);
  });

  it("is set by a non-box change to a merged plan", () => {
    const after = PLAN.replace("- [ ] C01", "- [x] C01").replace("two", "2");
    expect(run([modified("docs/plans/x.md", PLAN, after)]).needsHuman).toBe(
      true,
    );
  });

  it("is set by a renamed plan", () => {
    const c = run([
      {
        ...modified("docs/plans/y.md", PLAN, PLAN),
        oldPath: "docs/plans/x.md",
        status: "renamed",
      },
    ]);
    expect(c.needsHuman).toBe(true);
  });

  it.each([
    ["a plan", "docs/plans/003_x.md"],
    ["ROADMAP.md", "ROADMAP.md"],
  ])("is not set by a box-only change to %s", (_, path) => {
    const c = run([
      modified(path, PLAN, PLAN.replace("- [ ] C01", "- [x] C01")),
      code(),
    ]);
    expect(c).toMatchObject({
      loop: "execution",
      tier: "standard",
      needsHuman: false,
    });
    expect(human(c)).toStrictEqual([]);
  });

  it("is not set by execution-loop docs or code", () => {
    expect(run([added("README.md"), code()]).needsHuman).toBe(false);
  });

  it("names every file that sets it", () => {
    const c = run([added("docs/prd/x.md"), added("docs/plans/y.md")]);
    expect(human(c)).toStrictEqual([
      "needs-human: docs/prd/x.md is a PRD",
      "needs-human: docs/plans/y.md is an added plan",
    ]);
  });

  it("can be added later with a reason", () => {
    const c = run([code()]);
    const later = withNeedsHuman(c, "partial coverage");
    expect(later.needsHuman).toBe(true);
    expect(texts(later).at(-1)).toBe("needs-human: partial coverage");
    expect(c.needsHuman).toBe(false);
  });
});

describe("reasons and config source", () => {
  it("records kind, loop and tier reasons", () => {
    const c = run([added("docs/prd/x.md")]);
    expect(texts(c)).toStrictEqual([
      "kind docs: all 1 files are docs",
      "loop feature: docs/prd/x.md matches **/docs/prd/**",
      "trivial: docs-only",
      "standard: feature loop minimum",
      "needs-human: docs/prd/x.md is a PRD",
    ]);
    expect(c.reasons.every((r) => r.source === "rule")).toBe(true);
  });

  it("names .spiral-review.toml or the built-in defaults", () => {
    expect(run([code()]).configSource).toBe("built-in defaults");
    expect(run([code()], "", CONFIG_FILE).configSource).toBe(
      ".spiral-review.toml",
    );
  });

  it("uses the configured instructions file as a sensitive path", () => {
    const c = classify([code("docs/review.txt")], {
      config: parseConfig(""),
      instructionsPath: "docs/review.txt",
      source: CONFIG_FILE,
    });
    expect(c.tier).toBe("high-risk");
  });
});
