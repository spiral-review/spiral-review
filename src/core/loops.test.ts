import { describe, expect, it } from "vitest";
import type { Config } from "./config.js";
import { kindAndLoop, matchesAny, type LoopFile } from "./loops.js";

const none: Config["tiers"]["loops"] = { strategy: [], feature: [] };
const tiers = (
  docs: string[] = [],
  loops: Config["tiers"]["loops"] = none,
) => ({ docs, loops });

const modified = (path: string, before = "a\n", after = "b\n"): LoopFile => ({
  path,
  status: "modified",
  before,
  after,
});
const added = (path: string, after = "a\n"): LoopFile => ({
  path,
  status: "added",
  before: null,
  after,
});
const deleted = (path: string): LoopFile => ({
  path,
  status: "deleted",
  before: "a\n",
  after: null,
});

const classify = (files: LoopFile[], t = tiers()) => kindAndLoop(files, t);

type Row = [decision: string, madeBy: string];
const HEADER = ["**Decision**", "**Date**", "**Detailed doc**", "**Made By**"];

// A decision log as prettier formats it.
const log = (rows: Row[]): string => {
  const table = [HEADER, ...rows.map(([d, m]) => [d, "2026-11-28", "", m])];
  const widths = HEADER.map((_, i) =>
    Math.max(3, ...table.map((r) => r[i]?.length ?? 0)),
  );
  const line = (cells: string[]) =>
    `| ${cells.map((c, i) => c.padEnd(widths[i] ?? 0)).join(" | ")} |`;
  return [
    "# Decision Log",
    "",
    "Key decisions.",
    "",
    ...[HEADER, widths.map((w) => "-".repeat(w)), ...table.slice(1)].map(line),
    "",
  ].join("\n");
};
const ts: Row = ["Use TypeScript", "Luca Dalla Valle"];
const tail: Row = ["Tail of 50 lines", "agent"];
const owned = [ts, tail];
const decisions = (after: Row[], before = owned): LoopFile =>
  modified("docs/decisions.md", log(before), log(after));

const plan = (boxes: string[]) =>
  ["# 003: plan", "", "## Execution", "", ...boxes, ""].join("\n");

describe("matchesAny", () => {
  it("matches dot paths like any other", () => {
    expect(matchesAny(".claude/x.md", ["**/*.md"])).toBe(true);
    expect(matchesAny("a/.b/c.md", ["**/*.md"])).toBe(true);
    expect(matchesAny(".claude/x.md", [".claude/**"])).toBe(true);
    expect(matchesAny("src/a.ts", ["**/*.md"])).toBe(false);
  });
});

describe("kind", () => {
  it("is docs when every path matches a default docs glob", () => {
    const r = classify([
      modified("README.md"),
      modified("a/b.markdown"),
      modified("c.rst"),
      added("d/e.adoc"),
      modified(".claude/agents/x.md"),
    ]);
    expect(r.kind).toBe("docs");
    expect(r.reasons).toContainEqual({
      source: "rule",
      text: "kind docs: all 5 files are docs",
    });
  });

  it("is code when no path is docs; docs/** itself, .mdx and .txt are not docs", () => {
    const r = classify([
      modified("src/a.ts"),
      modified("docs/diagram.png"),
      modified("x.mdx"),
      modified("notes.txt"),
    ]);
    expect(r.kind).toBe("code");
    expect(r.reasons).toContainEqual({
      source: "rule",
      text: "kind code: no docs files",
    });
  });

  it("is mixed when some paths are docs", () => {
    const r = classify([modified("README.md"), modified("src/a.ts")]);
    expect(r.kind).toBe("mixed");
    expect(r.reasons).toContainEqual({
      source: "rule",
      text: "kind mixed: 1 of 2 files are docs",
    });
  });

  it("adds the configured docs globs to the defaults", () => {
    const t = tiers(["handbook/**"]);
    expect(classify([modified("handbook/a.txt")], t).kind).toBe("docs");
    expect(classify([modified("README.md")], t).kind).toBe("docs");
  });

  it("counts a rename as docs only when both paths are", () => {
    const r = classify([
      { ...modified("a.ts"), status: "renamed", oldPath: "a.md" },
    ]);
    expect(r.kind).toBe("code");
  });

  it("is code for an empty diff", () => {
    expect(classify([])).toMatchObject({ kind: "code", loop: "execution" });
  });
});

describe("loop", () => {
  it("is execution when no loop glob matches, with no loop reason", () => {
    const r = classify([modified("src/a.ts"), modified("README.md")]);
    expect(r.loop).toBe("execution");
    expect(r.reasons.filter((x) => x.text.startsWith("loop"))).toEqual([]);
  });

  it.each([
    ["docs/adr/ADR-004_x.md", "strategy"],
    ["sub/docs/adr/ADR-001_y.md", "strategy"],
    ["STRATEGY.md", "strategy"],
    ["docs/prd/001_x.md", "feature"],
    ["docs/design/x.md", "feature"],
    ["docs/plans/003_x.md", "feature"],
  ] as const)("default globs: %s is %s", (path, loop) => {
    const r = classify([modified(path)]);
    expect(r.loop).toBe(loop);
    expect(r.files[0]).toMatchObject({ path, loop });
  });

  it("AC1: an ADR-only diff is docs, strategy", () => {
    const r = classify([added("docs/adr/ADR-004_x.md")]);
    expect(r).toMatchObject({ kind: "docs", loop: "strategy" });
    expect(r.reasons).toContainEqual({
      source: "rule",
      text: "loop strategy: docs/adr/ADR-004_x.md matches **/docs/adr/**",
    });
  });

  it("AC2: README.md alone is docs, execution", () => {
    expect(classify([modified("README.md", "# x\n", "# x \n")])).toMatchObject({
      kind: "docs",
      loop: "execution",
    });
  });

  it("AC3: a plan with code is mixed, feature", () => {
    const r = classify([modified("docs/plans/003_x.md"), modified("src/a.ts")]);
    expect(r).toMatchObject({ kind: "mixed", loop: "feature" });
  });

  it("the highest loop among the files wins, each fired rule a reason", () => {
    const r = classify([
      modified("docs/prd/001_x.md"),
      modified("docs/adr/ADR-001_x.md"),
      modified("src/a.ts"),
    ]);
    expect(r.loop).toBe("strategy");
    expect(r.reasons.map((x) => x.text)).toEqual(
      expect.arrayContaining([
        "loop feature: docs/prd/001_x.md matches **/docs/prd/**",
        "loop strategy: docs/adr/ADR-001_x.md matches **/docs/adr/**",
      ]),
    );
  });

  it("adds the configured loop globs to the defaults", () => {
    const t = tiers([], { strategy: ["vision/**"], feature: ["specs/**"] });
    expect(classify([modified("vision/a.txt")], t).loop).toBe("strategy");
    expect(classify([modified("specs/a.txt")], t)).toMatchObject({
      loop: "feature",
      reasons: expect.arrayContaining([
        { source: "rule", text: "loop feature: specs/a.txt matches specs/**" },
      ]) as unknown,
    });
    expect(classify([modified("docs/prd/x.md")], t).loop).toBe("feature");
  });

  it("takes the higher loop of a rename's two paths", () => {
    const r = classify([
      {
        ...modified("archive/x.md"),
        status: "renamed",
        oldPath: "docs/adr/x.md",
      },
    ]);
    expect(r.loop).toBe("strategy");
  });
});

describe("decision log", () => {
  it("AC7d: appending only an agent row is execution", () => {
    const r = classify([decisions([...owned, ["New choice", "agent"]])]);
    expect(r.loop).toBe("execution");
    expect(r.files[0]).toMatchObject({
      loop: "execution",
      agentRowsOnly: true,
    });
    expect(r.reasons).toContainEqual({
      source: "rule",
      text: "loop execution: docs/decisions.md only appends agent rows",
    });
  });

  it("appending agent (questionable) rows is execution", () => {
    const r = classify([
      decisions([...owned, ["One", "agent (questionable)"], ["Two", "agent"]]),
    ]);
    expect(r.loop).toBe("execution");
  });

  it("a realigned table is no edit", () => {
    // The wider new row re-pads every row and the separator.
    const wide =
      "A much longer decision than any before it, so prettier re-pads";
    const file = decisions([...owned, [wide, "agent"]]);
    const row = (text: string | null) =>
      text?.split("\n").find((l) => l.includes("Use TypeScript"));
    expect(row(file.after)).not.toBe(row(file.before));
    expect(classify([file]).loop).toBe("execution");
  });

  it("a realigned table alone is execution", () => {
    const before = log(owned).replace(
      "| Use TypeScript ",
      "| Use TypeScript   ",
    );
    const r = classify([modified("docs/decisions.md", before, log(owned))]);
    expect(r.loop).toBe("execution");
    expect(r.files[0]?.agentRowsOnly).toBe(true);
  });

  it("AC7c: an edited row is feature", () => {
    const r = classify([
      decisions([["Use JavaScript", "Luca Dalla Valle"], tail]),
    ]);
    expect(r.loop).toBe("feature");
    expect(r.files[0]?.agentRowsOnly).toBe(false);
    expect(r.reasons).toContainEqual({
      source: "rule",
      text: "loop feature: docs/decisions.md edits or removes a row",
    });
  });

  it("a removed row is feature", () => {
    expect(classify([decisions([ts])]).loop).toBe("feature");
  });

  it("an edited agent row is feature", () => {
    const r = classify([decisions([ts, ["Tail of 60 lines", "agent"]])]);
    expect(r.loop).toBe("feature");
  });

  it("an owner row is feature", () => {
    const r = classify([
      decisions([...owned, ["Owner call", "Luca Dalla Valle"]]),
    ]);
    expect(r.loop).toBe("feature");
    expect(r.reasons).toContainEqual({
      source: "rule",
      text: "loop feature: docs/decisions.md adds a row not made by agent",
    });
  });

  it('an agent row with "Replaces:" is feature', () => {
    const r = classify([
      decisions([...owned, ["Tail of 60 lines. Replaces: 50 lines", "agent"]]),
    ]);
    expect(r.loop).toBe("feature");
    expect(r.reasons).toContainEqual({
      source: "rule",
      text: "loop feature: docs/decisions.md adds a row that replaces another",
    });
  });

  it("a row inserted above the last is feature", () => {
    const r = classify([decisions([ts, ["Inserted", "agent"], tail])]);
    expect(r.loop).toBe("feature");
  });

  it("a change outside the table is feature", () => {
    const before = log(owned);
    const r = classify([
      modified(
        "docs/decisions.md",
        before,
        before.replace("Key decisions.", "Other text."),
      ),
    ]);
    expect(r.loop).toBe("feature");
  });

  it("an added or deleted decision log is feature", () => {
    expect(classify([added("docs/decisions.md", log(owned))]).loop).toBe(
      "feature",
    );
    expect(classify([deleted("docs/decisions.md")]).loop).toBe("feature");
  });

  it("a strategy glob still wins over agent rows", () => {
    const t = tiers([], { strategy: ["docs/decisions.md"], feature: [] });
    const r = classify([decisions([...owned, ["New", "agent"]])], t);
    expect(r.loop).toBe("strategy");
    expect(r.files[0]?.agentRowsOnly).toBe(false);
  });
});

describe("box-only changes", () => {
  it("a plan change that only checks boxes is execution", () => {
    const r = classify([
      modified(
        "docs/plans/003_x.md",
        plan(["- [x] C01 — a", "- [ ] C02 — b", "- [ ] C03 — c"]),
        plan(["- [x] C01 — a", "- [x] C02 — b", "- [x] C03 — c"]),
      ),
    ]);
    expect(r.loop).toBe("execution");
    expect(r.files[0]).toMatchObject({ loop: "execution", boxOnly: true });
    expect(r.reasons).toContainEqual({
      source: "rule",
      text: "loop execution: docs/plans/003_x.md only checks boxes",
    });
  });

  it("a ROADMAP.md change that only checks a box is execution", () => {
    const r = classify([
      modified("ROADMAP.md", "- [ ] Step one\n", "- [x] Step one\n"),
    ]);
    expect(r.loop).toBe("execution");
  });

  it("any other plan change is feature", () => {
    const r = classify([
      modified(
        "docs/plans/003_x.md",
        plan(["- [ ] C02 — b"]),
        plan(["- [x] C02 — b, amended"]),
      ),
    ]);
    expect(r.loop).toBe("feature");
    expect(r.files[0]).toMatchObject({ loop: "feature", boxOnly: false });
  });

  it("unchecking a box is not box-only", () => {
    const r = classify([
      modified("docs/plans/003_x.md", plan(["- [x] C02"]), plan(["- [ ] C02"])),
    ]);
    expect(r.loop).toBe("feature");
  });

  it("an added plan is feature", () => {
    const r = classify([added("docs/plans/004_x.md", plan(["- [x] C01"]))]);
    expect(r.loop).toBe("feature");
  });

  it("any other ROADMAP.md change is strategy", () => {
    const r = classify([
      modified("ROADMAP.md", "- [ ] Step one\n", "- [x] Step two\n"),
    ]);
    expect(r.loop).toBe("strategy");
  });

  it("box-only is not applied to other feature paths", () => {
    const r = classify([
      modified("docs/prd/001_x.md", "- [ ] a\n", "- [x] a\n"),
    ]);
    expect(r.loop).toBe("feature");
  });
});
