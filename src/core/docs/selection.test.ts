import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { expect, it, vi } from "vitest";
import { symlinkRules } from "../../adapters/opencode/symlinks.js";
import { parseConfig } from "../config.js";
import { branchDiff } from "../git.js";
import { kindAndLoop } from "../loops.js";
import { selectDiff, type SelectFile } from "../selection.js";
import { selectDocs, withDocsReviewInput } from "./selection.js";

type File = SelectFile & {
  status: "modified" | "renamed";
  before: string;
  after: string;
};
const file = (path: string, diff = `${path}\n`): File => ({
  path,
  diff,
  status: "modified",
  before: "previous\n",
  after: "changed\n",
});
const select = (files: readonly File[], toml = "") => {
  const config = parseConfig(toml);
  return selectDocs(files, kindAndLoop(files, config.tiers).files, config);
};

it("keeps cross-kind renames in code and uses configured docs and loop globs", () => {
  const files = [
    { ...file("archive/old.md"), oldPath: "src/old.ts", status: "renamed" },
    {
      ...file("archive/adr.md"),
      oldPath: "docs/adr/adr.md",
      status: "renamed",
    },
    file("handbook/guide.txt"),
    file("Readme.rst"),
    file("source.ts"),
  ] satisfies File[];
  const config = parseConfig(
    "[tiers]\ndocs = ['handbook/**']\n[tiers.loops]\nfeature = ['handbook/**']",
  );
  const docs = selectDocs(
    files,
    kindAndLoop(files, config.tiers).files,
    config,
  );
  const code = selectDiff(files, config);
  expect(docs.included).toEqual([
    { path: "archive/adr.md", loop: "strategy" },
    { path: "handbook/guide.txt", loop: "feature" },
    { path: "Readme.rst", loop: "execution" },
  ]);
  expect(docs.diff).toBe("archive/adr.md\nhandbook/guide.txt\nReadme.rst\n");
  expect(code.diff).toBe("archive/old.md\nsource.ts\n");
});

it("exempts only box checks and appended agent rows from review coverage", () => {
  const header = "| Decision | Made By |\n| --- | --- |\n";
  const before = `${header}| Previous | owner |\n`;
  const files = [
    {
      ...file("docs/plans/001_plan.md"),
      before: "- [ ] C01\n",
      after: "- [x] C01\n",
    },
    {
      ...file("ROADMAP.md"),
      before: "- [ ] Step\n",
      after: "- [X] Step\n",
    },
    {
      ...file("docs/decisions.md"),
      before,
      after: `${before}| New | agent |\n| Also new | agent (questionable) |\n`,
    },
  ] as const;
  expect(select(files)).toMatchObject({
    diff: "",
    included: [],
    omitted: [],
    coverage: { reviewed: 0, total: 0, partial: false },
  });
  const substantive = [
    { ...files[0], after: "- [x] C01: changed text\n" },
    { ...files[1], after: "- [ ] Step\n- [ ] New step\n" },
    {
      ...files[2],
      after: `${before}| Correction. Replaces: Previous | agent |\n`,
    },
  ];
  expect(select(substantive).included.map((f) => f.loop)).toEqual([
    "feature",
    "strategy",
    "feature",
  ]);
  expect(
    select(files, "[tiers.loops]\nstrategy = ['docs/decisions.md']").included,
  ).toEqual([{ path: "docs/decisions.md", loop: "strategy" }]);
});

it("includes checkbox examples and a decision table turned into code", () => {
  const example = [
    "# Roadmap",
    "",
    "```markdown",
    "- [ ] Migration pending",
    "```",
    "",
  ].join("\n");
  const table = "| Decision | Made By |\n| --- | --- |\n| Choice | owner |";
  const docs = select([
    {
      ...file("ROADMAP.md"),
      before: example,
      after: example.replace("[ ]", "[x]"),
    },
    {
      ...file("docs/decisions.md"),
      before: `# Decisions\n\n${table}\n`,
      after: `# Decisions\n\n    ${table.replaceAll("\n", "\n    ")}\n`,
    },
  ]);
  expect(docs.included).toEqual([
    { path: "ROADMAP.md", loop: "strategy" },
    { path: "docs/decisions.md", loop: "feature" },
  ]);
});

it("only exempts numbered chunk boxes in the plan's Execution section", () => {
  const before = [
    "# Plan",
    "",
    "## Prerequisites",
    "",
    "- [ ] Owner approved rollout",
    "- [ ] C02 — prerequisite with a chunk-like ID",
    "",
    "## Execution",
    "",
    "- [ ] C01 — ship",
    "- [ ] Verify rollout",
    "",
    "## Amendments",
    "",
    "- [ ] C03 — outside Execution",
    "",
  ].join("\n");
  const change = (text: string) => ({
    ...file("docs/plans/001_plan.md"),
    before,
    after: before.replace(`[ ] ${text}`, `[x] ${text}`),
  });
  expect(select([change("C01 — ship")]).included).toEqual([]);
  for (const text of [
    "Owner approved rollout",
    "C02 — prerequisite",
    "Verify rollout",
    "C03 — outside Execution",
  ]) {
    expect(select([change(text)]).included).toEqual([
      { path: "docs/plans/001_plan.md", loop: "feature" },
    ]);
  }
});

it("includes decision changes to inline code and other cell content", () => {
  const header = "| Decision | Made By |\n| --- | --- |\n";
  const row = '| Apply `NAME="a  b"` | owner |\n';
  const change = (oldRow: string, newRow: string) => ({
    ...file("docs/decisions.md"),
    before: header + oldRow,
    after: header + newRow,
  });
  expect(select([change(row, row.replace("a  b", "a b"))]).included).toEqual([
    { path: "docs/decisions.md", loop: "feature" },
  ]);
  expect(
    select([change("| --- | owner |\n", "| ---- | owner |\n")]).included,
  ).toEqual([{ path: "docs/decisions.md", loop: "feature" }]);
  expect(
    select([change(row, row.replace("| Apply", "|   Apply"))]).included,
  ).toEqual([]);
});

it("exempts agent appends in GFM tables without outer pipes", () => {
  const before = "Decision | **Made By**\n--- | ---\nOld | owner\n";
  expect(
    select([
      { ...file("docs/decisions.md"), before, after: `${before}New | agent\n` },
    ]).included,
  ).toEqual([]);
});

it("exempts an agent append to a decision table without a final newline", () => {
  const before = "| Decision | Made By |\n| --- | --- |\n| Old | owner |";
  const after = `${before}\n| New | agent |\n`;
  const change = (text: string) => ({
    ...file("docs/decisions.md"),
    before,
    after: text,
  });
  expect(select([change(after)]).included).toEqual([]);
  expect(select([change(`${after}\n`)]).included).toEqual([
    { path: "docs/decisions.md", loop: "feature" },
  ]);
});

it("exempts an appended agent row without a final newline", () => {
  const before = "| Decision | Made By |\n| --- | --- |\n| Old | owner |\n";
  const change = (after: string) => ({
    ...file("docs/decisions.md"),
    before,
    after,
  });
  expect(select([change(`${before}| New | agent |`)]).included).toEqual([]);
  expect(select([change(`${before}| New | owner |`)]).included).toEqual([
    { path: "docs/decisions.md", loop: "feature" },
  ]);
  expect(
    select([{ ...change(`${before}| New | agent |`), before: `${before}\n` }])
      .included,
  ).toEqual([{ path: "docs/decisions.md", loop: "feature" }]);
});

it("reviews replacements encoded as Markdown character references", () => {
  const before =
    "| Decision | Reasoning | Made By |\n| --- | --- | --- |\n| Old | | owner |\n";
  expect(
    select([
      {
        ...file("docs/decisions.md"),
        before,
        after: `${before}| New | Replaces&#58; Old | agent |\n`,
      },
    ]).included,
  ).toEqual([{ path: "docs/decisions.md", loop: "feature" }]);
});

it("fits whole patches by loop priority using independent UTF-8 byte allowances", () => {
  const files = [
    file("README.md", "r".repeat(12)),
    file("docs/plans/big.md", "é".repeat(51)),
    file("docs/plans/a.md", "f".repeat(40)),
    file("docs/plans/b.md", "g".repeat(40)),
    file("docs/adr/choice.md", "é".repeat(30)),
    file("src/a.ts", "c".repeat(100)),
    file("vendor/guide.md", "v"),
  ];
  const config = parseConfig(
    "skip = ['vendor/**']\n[review]\nmax_diff_bytes = 100",
  );
  const docs = selectDocs(
    files,
    kindAndLoop(files, config.tiers).files,
    config,
  );
  expect(docs).toMatchObject({
    diff: "é".repeat(30) + "f".repeat(40),
    bytes: 100,
    coverage: { reviewed: 2, total: 5, partial: true },
    included: [
      { path: "docs/adr/choice.md", loop: "strategy" },
      { path: "docs/plans/a.md", loop: "feature" },
    ],
    omitted: [
      { path: "vendor/guide.md", reason: "skipped" },
      { path: "docs/plans/big.md", reason: "over max_diff_bytes" },
      { path: "docs/plans/b.md", reason: "over max_diff_bytes" },
      { path: "README.md", reason: "over max_diff_bytes" },
    ],
  });
  expect(selectDiff(files, config).diff).toBe("c".repeat(100));
  expect(
    select(
      [file("README.md", "é".repeat(51))],
      "[review]\nmax_diff_bytes = 100",
    ),
  ).toMatchObject({
    bytes: 0,
    coverage: { reviewed: 0, total: 1, partial: true },
  });
});

async function inRepo(
  run: (
    repo: string,
    git: (...args: string[]) => string,
    write: (path: string, text: string | Buffer) => void,
    commit: (subject: string) => void,
  ) => Promise<void>,
) {
  const repo = mkdtempSync(join(tmpdir(), "spiral-docs-selection-"));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: repo, encoding: "utf8" },
    ).trim();
  const write = (path: string, text: string | Buffer) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  const commit = (subject: string) => {
    git("add", "-A");
    git("commit", "-qm", subject);
  };
  try {
    git("init", "-qb", "main");
    await run(repo, git, write, commit);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}

it("builds docs reviewer input with only included lenses and context at the captured head", () =>
  inRepo(async (repo, git, write, commit) => {
    write("AGENTS.md", "Committed agent context\n");
    write("docs/decisions.md", "Committed decisions\n");
    write("docs/prd/002 spec.md", "Committed parent PRD\n");
    write("docs/prd/unrelated.md", "An unrelated PRD\n");
    write("docs/adr/accepted.md", "Committed ADR context\n");
    write("rules.txt", "Committed reviewer instructions\n");
    write("src/a.ts", "const value = 'base';\n");
    commit("base");
    git("switch", "-qc", "feature");
    write(
      "docs/plans/plan.md",
      "# Plan\n\n[Parent][prd]\n\n[prd]: ../prd/002%20spec.md#goals\n",
    );
    write("docs/adr/choice.md", "# Choice\n");
    write("README.md", "# Command reference\n");
    write("src/a.ts", "const value = 'captured';\n");
    commit("captured head");
    const branch = await branchDiff(repo, { base: "main" });
    write("src/a.ts", "const value = 'new head';\n");
    commit("advance head");
    write("rules.txt", "Dirty instructions\n");
    write("AGENTS.md", "Dirty agent context\n");
    write("untracked.md", "Untracked document\n");
    const config = parseConfig(
      "instructions = 'rules.txt'\n[review]\nmodel = 'p/m'",
    );
    const classified = kindAndLoop(branch.files, config.tiers).files;
    const docs = selectDocs(branch.files, classified, config);
    const code = selectDiff(branch.files, config);
    expect(docs.diff).not.toContain("src/a.ts");
    expect(code.diff).toBe(
      branch.files.find((f) => f.path === "src/a.ts")?.diff,
    );

    let snapshot: string | undefined;
    await withDocsReviewInput(repo, branch, docs, config, (input) => {
      snapshot = input.cwd;
      expect(input.model).toBe("p/m");
      expect(input.diff).toBe(docs.diff);
      expect(input.instructions).toContain("## Strategy lens");
      expect(input.instructions).toContain("## Feature lens");
      expect(input.instructions).toContain("## Execution lens");
      expect(input.instructions).toContain("1–3 exact lines");
      expect(input.instructions).toContain("failureScenario");
      for (const context of [
        "AGENTS.md",
        "docs/decisions.md",
        "docs/adr/accepted.md",
        "docs/prd/002 spec.md",
        "rules.txt",
        "Committed reviewer instructions",
      ])
        expect(input.instructions).toContain(context);
      expect(input.instructions).not.toMatch(
        /Dirty|untracked\.md|unrelated\.md/,
      );
      expect(readFileSync(join(input.cwd, "src/a.ts"), "utf8")).toContain(
        "'captured'",
      );
      expect(readFileSync(join(input.cwd, "AGENTS.md"), "utf8")).toContain(
        "Committed agent context",
      );
      expect(existsSync(join(input.cwd, "untracked.md"))).toBe(false);
      return Promise.resolve();
    });
    expect(snapshot && existsSync(snapshot)).toBe(false);

    const bounded = {
      ...config,
      review: {
        ...config.review,
        maxDiffBytes: Buffer.byteLength(
          branch.files
            .filter((f) => f.path.startsWith("docs/"))
            .map((f) => f.diff)
            .join(""),
        ),
      },
    };
    const limited = selectDocs(branch.files, classified, bounded);
    const failed = new Error("reviewer failed");
    await expect(
      withDocsReviewInput(repo, branch, limited, bounded, (input) => {
        snapshot = input.cwd;
        expect(input.diff).not.toContain("README.md");
        expect(input.instructions).toContain("README.md");
        expect(input.instructions).not.toContain("## Execution lens");
        return Promise.reject(failed);
      }),
    ).rejects.toBe(failed);
    expect(snapshot && existsSync(snapshot)).toBe(false);
  }));

it("reads committed instructions through an in-repo directory symlink only", () =>
  inRepo(async (repo, _git, write, commit) => {
    write("rules/review.md", "Committed through alias\n");
    symlinkSync("rules", join(repo, "alias"));
    symlinkSync(join(repo, "rules"), join(repo, "outside"));
    commit("base");
    const branch = await branchDiff(repo, { base: "main" });
    const config = parseConfig(
      "instructions = 'alias/review.md'\n[review]\nmodel = 'p/m'",
    );
    const docs = select([]);
    await withDocsReviewInput(repo, branch, docs, config, (input) => {
      expect(input.instructions).toContain("Committed through alias");
      return Promise.resolve();
    });
    await expect(
      withDocsReviewInput(
        repo,
        branch,
        docs,
        { ...config, instructions: "outside/review.md" },
        () => Promise.reject(new Error("review must not start")),
      ),
    ).rejects.toThrow("must resolve to a committed file in the repo");
  }));

it("keeps the caller's alternate index intact and uses the snapshot index", () =>
  inRepo(async (repo, git, write, commit) => {
    write("README.md", "base\n");
    write(".gitignore", "hidden.md\n");
    commit("base");
    git("switch", "-qc", "feature");
    write("README.md", "head\n");
    symlinkSync("README.md", join(repo, "hidden.md"));
    git("add", "-f", "hidden.md");
    commit("update docs");
    const branch = await branchDiff(repo, { base: "main" });
    const config = parseConfig("[review]\nmodel = 'p/m'");
    const docs = selectDocs(
      branch.files,
      kindAndLoop(branch.files, config.tiers).files,
      config,
    );
    const index = join(repo, ".git", "alternate-index");
    vi.stubEnv("GIT_INDEX_FILE", index);
    try {
      git("read-tree", "main");
      write("staged.txt", "staged in the caller's alternate index\n");
      git("add", "staged.txt");
      const before = readFileSync(index);
      const { snapshotPaths, rules } = await withDocsReviewInput(
        repo,
        branch,
        docs,
        config,
        async (input) => {
          const env = { ...process.env };
          delete env.GIT_INDEX_FILE;
          return {
            snapshotPaths: execFileSync("git", ["ls-files", "-z"], {
              cwd: input.cwd,
              env,
              encoding: "utf8",
            }),
            rules: await symlinkRules(input.cwd),
          };
        },
      );
      expect(git("diff", "--cached", "--name-only")).toBe(
        "README.md\nhidden.md\nstaged.txt",
      );
      expect(readFileSync(index)).toEqual(before);
      expect(snapshotPaths).toBe(".gitignore\0README.md\0hidden.md\0");
      expect(rules).toContainEqual({
        action: "read",
        resource: "hidden.md",
        effect: "deny",
      });
    } finally {
      vi.unstubAllEnvs();
    }
  }));

it.each([
  {
    name: "replacement objects disabled by the environment",
    env: { GIT_NO_REPLACE_OBJECTS: "1" },
    replaceBase: "refs/replace/",
    expected: "Captured context",
  },
  {
    name: "replacement objects disabled by command config",
    env: {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.useReplaceRefs",
      GIT_CONFIG_VALUE_0: "false",
    },
    replaceBase: "refs/replace/",
    expected: "Captured context",
  },
  {
    name: "replacement objects in a custom namespace",
    env: { GIT_REPLACE_REF_BASE: "refs/review-replacements/" },
    replaceBase: "refs/review-replacements/",
    expected: "Alternate context",
  },
])(
  "matches the patch and snapshot with $name",
  ({ env, replaceBase, expected }) =>
    inRepo(async (repo, git, write, commit) => {
      write("AGENTS.md", "Base context\n");
      commit("base");
      git("switch", "-qc", "alternate");
      write("AGENTS.md", "Alternate context\n");
      commit("alternate");
      const alternate = git("rev-parse", "HEAD");
      git("switch", "-qc", "feature", "main");
      write("AGENTS.md", "Captured context\n");
      commit("captured");
      const head = git("rev-parse", "HEAD");
      git("update-ref", `${replaceBase}${head}`, alternate);
      for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
      try {
        const branch = await branchDiff(repo, { base: "main" });
        const config = parseConfig("[review]\nmodel = 'p/m'");
        const docs = selectDocs(
          branch.files,
          kindAndLoop(branch.files, config.tiers).files,
          config,
        );
        await withDocsReviewInput(repo, branch, docs, config, (input) => {
          expect(input.diff).toContain(`+${expected}\n`);
          expect(readFileSync(join(input.cwd, "AGENTS.md"), "utf8")).toBe(
            `${expected}\n`,
          );
          return Promise.resolve();
        });
      } finally {
        vi.unstubAllEnvs();
      }
    }),
);

it("points reviewers to the committed target of an AGENTS.md symlink", () =>
  inRepo(async (repo, _git, write, commit) => {
    write("rules/project.md", "Committed agent context\n");
    symlinkSync("rules/project.md", join(repo, "AGENTS.md"));
    symlinkSync("missing.md", join(repo, "rules/AGENTS.md"));
    mkdirSync(join(repo, "external"));
    symlinkSync(
      join(repo, "rules/project.md"),
      join(repo, "external/AGENTS.md"),
    );
    commit("base");
    const branch = await branchDiff(repo, { base: "main" });
    const config = parseConfig("[review]\nmodel = 'p/m'");
    await withDocsReviewInput(repo, branch, select([]), config, (input) => {
      expect(input.instructions).toContain(
        '- "rules/project.md" (from "AGENTS.md")',
      );
      expect(input.instructions).not.toMatch(/(?:rules|external)\/AGENTS\.md/);
      expect(readFileSync(join(input.cwd, "rules/project.md"), "utf8")).toBe(
        "Committed agent context\n",
      );
      return Promise.resolve();
    });
  }));

it("reviews plan and roadmap patches that check a box and change the executable bit", () =>
  inRepo(async (repo, git, write, commit) => {
    git("config", "core.filemode", "true");
    const plan = "docs/plans/001_plan.md";
    const roadmap = "ROADMAP.md";
    const before = {
      [plan]: "## Execution\n\n- [ ] C01 — ship\n",
      [roadmap]: "- [ ] Ship\n",
    };
    for (const [path, text] of Object.entries(before)) write(path, text);
    commit("base");
    git("switch", "-qc", "feature");
    for (const [path, text] of Object.entries(before)) {
      write(path, text.replace("[ ]", "[x]"));
      chmodSync(join(repo, path), 0o755);
    }
    commit("check boxes and make docs executable");
    const { files } = await branchDiff(repo, { base: "main" });
    const config = parseConfig("");
    const classified = kindAndLoop(files, config.tiers);
    expect(files).toHaveLength(2);
    for (const { diff } of files)
      expect(diff).toContain("old mode 100644\nnew mode 100755");
    expect(classified.files.map(({ boxOnly }) => boxOnly)).toEqual([
      false,
      false,
    ]);
    expect(selectDocs(files, classified.files, config).included).toEqual([
      { path: roadmap, loop: "strategy" },
      { path: plan, loop: "feature" },
    ]);
  }));

it("reviews decision-log executable-bit changes with or without an agent append", () =>
  inRepo(async (repo, git, write, commit) => {
    git("config", "core.filemode", "true");
    const path = "docs/decisions.md";
    const before = "| Decision | Made By |\n| --- | --- |\n| Old | owner |\n";
    write(path, before);
    commit("base");
    git("switch", "-qc", "feature");
    chmodSync(join(repo, path), 0o755);
    commit("make executable");
    const config = parseConfig("");
    const expectReviewed = async () => {
      const { files } = await branchDiff(repo, { base: "main" });
      expect(files[0]?.diff).toContain("old mode 100644\nnew mode 100755");
      const classified = kindAndLoop(files, config.tiers);
      expect(classified.files[0]?.agentRowsOnly).toBe(false);
      expect(selectDocs(files, classified.files, config).included).toEqual([
        { path, loop: "feature" },
      ]);
    };
    await expectReviewed();
    write(path, `${before}| New | agent |\n`);
    commit("append decision");
    await expectReviewed();
  }));

it("reviews a decision log replaced by a symlink with identical blob text", () =>
  inRepo(async (repo, git, write, commit) => {
    const path = "docs/decisions.md";
    write(path, "old.md");
    write("docs/old.md", "| Decision | Made By |\n| --- | --- |\n");
    commit("base");
    git("switch", "-qc", "feature");
    rmSync(join(repo, path));
    symlinkSync("old.md", join(repo, path));
    commit("link decisions");
    const { files } = await branchDiff(repo, { base: "main" });
    const config = parseConfig("");
    expect(files[0]?.diff).toContain("new file mode 120000");
    expect(files[0]?.before).toEqual(files[0]?.after);
    expect(
      selectDocs(files, kindAndLoop(files, config.tiers).files, config)
        .included,
    ).toEqual([{ path, loop: "feature" }]);
  }));

it("gives the reviewer raw committed bytes without checkout filters", () =>
  inRepo(async (repo, git, write, commit) => {
    git("config", "filter.local.smudge", "sed s/committed/local/");
    write(".gitattributes", "source.ts filter=local\n");
    write("source.ts", 'export const flag = "committed";\n');
    const bytes = Buffer.from([0x00, 0x0a, 0xff, 0x0a]);
    write("binary.dat", bytes);
    commit("base");
    rmSync(join(repo, "source.ts"));
    git("checkout-index", "source.ts");
    expect(readFileSync(join(repo, "source.ts"), "utf8")).toContain('"local"');
    const branch = await branchDiff(repo, { base: "main" });
    const config = parseConfig("[review]\nmodel = 'p/m'");
    await withDocsReviewInput(repo, branch, select([]), config, (input) => {
      expect(readFileSync(join(input.cwd, "source.ts"), "utf8")).toBe(
        'export const flag = "committed";\n',
      );
      expect(readFileSync(join(input.cwd, "binary.dat"))).toEqual(bytes);
      return Promise.resolve();
    });
  }));

it("materializes unchanged paths using the host filesystem's separators", () =>
  inRepo(async (repo, git, write, commit) => {
    const paths =
      sep === "/" ? ["C:notes.txt", "nested/..\\notes.txt"] : ["notes.txt"];
    for (const path of paths) write(path, `base ${path}\n`);
    commit("base");
    git("switch", "-qc", "feature");
    write("STRATEGY.md", "# Strategy\n");
    commit("add strategy");
    const branch = await branchDiff(repo, { base: "main" });
    const config = parseConfig("[review]\nmodel = 'p/m'");
    const docs = selectDocs(
      branch.files,
      kindAndLoop(branch.files, config.tiers).files,
      config,
    );
    await withDocsReviewInput(repo, branch, docs, config, (input) => {
      expect(input.instructions).toContain("## Strategy lens");
      for (const path of paths)
        expect(readFileSync(join(input.cwd, path), "utf8")).toBe(
          `base ${path}\n`,
        );
      return Promise.resolve();
    });
  }));

it("preserves distinct non-UTF-8 POSIX paths when reviewing a docs patch", () =>
  inRepo(async (repo, git, write, commit) => {
    const rawPath = (root: string, byte: number) =>
      Buffer.concat([
        Buffer.from(`${root}/nested-`),
        Buffer.from([byte]),
        Buffer.from("/source.ts"),
      ]);
    for (const byte of [0xfe, 0xff]) {
      const path = rawPath(repo, byte);
      mkdirSync(path.subarray(0, path.lastIndexOf(0x2f)));
      writeFileSync(path, `base ${String(byte)}\n`);
    }
    commit("base");
    git("switch", "-qc", "feature");
    write("STRATEGY.md", "# Strategy\n");
    commit("add strategy");
    const branch = await branchDiff(repo, { base: "main" });
    const config = parseConfig("[review]\nmodel = 'p/m'");
    const docs = selectDocs(
      branch.files,
      kindAndLoop(branch.files, config.tiers).files,
      config,
    );
    await withDocsReviewInput(repo, branch, docs, config, (input) => {
      expect(input.diff).toContain("STRATEGY.md");
      for (const byte of [0xfe, 0xff]) {
        expect(readFileSync(rawPath(input.cwd, byte), "utf8")).toBe(
          `base ${String(byte)}\n`,
        );
      }
      return Promise.resolve();
    });
  }));

it.skipIf(sep !== "/")(
  "keeps distinct docs patches and parent PRDs when paths decode identically",
  () =>
    inRepo(async (repo, git, write, commit) => {
      const rawPath = (byte: number) =>
        Buffer.concat([
          Buffer.from(`${repo}/docs/plans/plan-`),
          Buffer.from([byte]),
          Buffer.from(".md"),
        ]);
      mkdirSync(join(repo, "docs/plans"), { recursive: true });
      for (const byte of [0xfe, 0xff]) {
        write(`docs/prd/${String(byte)}.md`, `# PRD ${String(byte)}\n`);
        writeFileSync(rawPath(byte), `# Before ${String(byte)}\n`);
      }
      commit("base");
      git("switch", "-qc", "feature");
      for (const byte of [0xfe, 0xff]) {
        writeFileSync(
          rawPath(byte),
          `# After ${String(byte)}\n\n[Parent](../prd/${String(byte)}.md)\n`,
        );
      }
      commit("update both plans");
      const branch = await branchDiff(repo, { base: "main" });
      const config = parseConfig("[review]\nmodel = 'p/m'");
      const classified = kindAndLoop(branch.files, config.tiers).files;
      expect(branch.files.map(({ path }) => path)).toEqual([
        "docs/plans/plan-�.md",
        "docs/plans/plan-�.md",
      ]);
      expect(selectDocs(branch.files, classified, config)).toMatchObject({
        diff: branch.diff,
        bytes: Buffer.byteLength(branch.diff),
        coverage: { reviewed: 2, total: 2, partial: false },
      });

      const first = branch.files[0]?.diff ?? "";
      const bounded = {
        ...config,
        review: { ...config.review, maxDiffBytes: Buffer.byteLength(first) },
      };
      const limited = selectDocs(branch.files, classified, bounded);
      expect(limited).toMatchObject({
        diff: first,
        coverage: { reviewed: 1, total: 2, partial: true },
        omitted: [
          { path: "docs/plans/plan-�.md", reason: "over max_diff_bytes" },
        ],
      });
      await withDocsReviewInput(repo, branch, limited, bounded, (input) => {
        expect(input.instructions).toContain("docs/prd/254.md");
        expect(input.instructions).not.toContain("docs/prd/255.md");
        return Promise.resolve();
      });
    }),
);
