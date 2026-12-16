import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ConfigError,
  loadConfig,
  parseConfig,
  parseDocsConfig,
} from "./config.js";

const defaults = {
  gates: [],
  gateTimeoutMs: 300_000,
  skip: [],
  docs: { disableChecks: [] },
  review: {
    maxDiffBytes: 100_000,
    nitCap: 5,
    maxRounds: 3,
    maxSteps: 20,
    timeoutMs: 600_000,
    maxTokens: 1_000_000,
    maxBranchTokens: 5_000_000,
  },
  tiers: {
    maxLines: 500,
    maxFiles: 20,
    sensitive: [],
    docs: [],
    loops: { strategy: [], feature: [] },
  },
};

describe("parseConfig", () => {
  it("uses built-in defaults for an empty file", () => {
    expect(parseConfig("")).toStrictEqual(defaults);
  });

  it("reads every setting", () => {
    const config = parseConfig(`
instructions = "docs/review.md"
gates = ["pnpm lint", "pnpm test"]
gate_timeout_ms = 1_000
skip = ["generated/**"]

[docs]
disable_checks = ["immutable-doc", "plan-format", "prd-format", "relative-links"]

[review]
model = "opencode/deepseek-v4.1-flash"
max_diff_bytes = 50_000
nit_cap = 0
max_rounds = 1
max_steps = 5
timeout_ms = 2_000
max_tokens = 10
max_branch_tokens = 20

[tiers]
max_lines = 300
max_files = 10
sensitive = ["billing/**"]
docs = ["handbook/**"]
loops.strategy = ["vision/**"]
loops.feature = ["specs/**"]
`);
    expect(config).toStrictEqual({
      instructions: "docs/review.md",
      gates: ["pnpm lint", "pnpm test"],
      gateTimeoutMs: 1_000,
      skip: ["generated/**"],
      docs: {
        disableChecks: [
          "immutable-doc",
          "plan-format",
          "prd-format",
          "relative-links",
        ],
      },
      review: {
        model: "opencode/deepseek-v4.1-flash",
        maxDiffBytes: 50_000,
        nitCap: 0,
        maxRounds: 1,
        maxSteps: 5,
        timeoutMs: 2_000,
        maxTokens: 10,
        maxBranchTokens: 20,
      },
      tiers: {
        maxLines: 300,
        maxFiles: 10,
        sensitive: ["billing/**"],
        docs: ["handbook/**"],
        loops: { strategy: ["vision/**"], feature: ["specs/**"] },
      },
    });
  });

  it("keeps defaults for keys a table leaves out", () => {
    expect(parseConfig("[tiers]\nmax_files = 5").tiers).toStrictEqual({
      ...defaults.tiers,
      maxFiles: 5,
    });
    expect(
      parseConfig('[tiers]\nloops.feature = ["specs/**"]').tiers.loops,
    ).toStrictEqual({ strategy: [], feature: ["specs/**"] });
  });

  it.each([
    ["unknown key", "gate = []", /\(root\): .*gate/],
    ["unknown nested key", "[review]\nnitcap = 1", /review: .*nitcap/],
    [
      "unknown docs check",
      '[docs]\ndisable_checks = ["immutable-docs"]',
      /docs\.disable_checks\.0: /,
    ],
    ["unknown docs setting", "[docs]\ndisable = []", /docs: .*disable/],
    ["wrong type", 'gates = "pnpm check"', /gates: /],
    ["empty gate", 'gates = [" "]', /gates\.0: /],
    ["non-integer", "[review]\nnit_cap = 1.5", /review\.nit_cap: /],
    ["negative", "[tiers]\nmax_lines = -1", /tiers\.max_lines: /],
    ["zero gate timeout", "gate_timeout_ms = 0", /gate_timeout_ms: /],
    ["zero max_rounds", "[review]\nmax_rounds = 0", /review\.max_rounds: /],
    ["zero max_steps", "[review]\nmax_steps = 0", /review\.max_steps: /],
    ["zero timeout_ms", "[review]\ntimeout_ms = 0", /review\.timeout_ms: /],
    ["zero max_tokens", "[review]\nmax_tokens = 0", /review\.max_tokens: /],
    [
      "negative max_branch_tokens",
      "[review]\nmax_branch_tokens = -1",
      /review\.max_branch_tokens: /,
    ],
    ["empty docs glob", '[tiers]\ndocs = [""]', /tiers\.docs\.0: /],
    [
      "empty loop glob",
      '[tiers]\nloops.strategy = [" "]',
      /tiers\.loops\.strategy\.0: /,
    ],
    [
      "unknown loop",
      '[tiers]\nloops.execution = ["x/**"]',
      /tiers\.loops: .*execution/,
    ],
    [
      "escalators (not in the MVP)",
      "[[escalators]]\nname = 'x'\ncommand = 'y'",
      /\(root\): .*escalators/,
    ],
    ["model without provider", '[review]\nmodel = "gpt"', /provider\/model/],
    [
      "absolute instructions",
      'instructions = "/etc/passwd"',
      /inside the repo/,
    ],
    ["escaping instructions", 'instructions = "../x.md"', /inside the repo/],
    [
      "TOML syntax",
      "gates = []\nskip = [",
      /\.spiral-review\.toml: [^]*^2: {2}skip/m,
    ],
  ])("rejects %s", (_name, text, message) => {
    const run = () => parseConfig(text);
    expect(run).toThrow(ConfigError);
    expect(run).toThrow(message);
  });
});

describe("parseDocsConfig", () => {
  it("reads just the docs switch from committed configuration", () => {
    expect(
      parseDocsConfig(
        '[review]\nmodel = "legacy"\n[docs]\ndisable_checks = ["immutable-doc"]',
      ),
    ).toEqual({
      disableChecks: ["immutable-doc"],
    });
    expect(parseDocsConfig(undefined)).toEqual({ disableChecks: [] });
    expect(() => parseDocsConfig('[docs]\ndisable_checks = ["typo"]')).toThrow(
      /docs\.disable_checks\.0/,
    );
  });
});

describe("loadConfig", () => {
  let root = "";

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "spiral-config-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("works with no files", async () => {
    expect(await loadConfig(root)).toStrictEqual({
      config: defaults,
      instructionsPath: "REVIEW.md",
      instructions: "",
      source: "built-in defaults",
    });
  });

  it("reads REVIEW.md by default", async () => {
    await writeFile(join(root, "REVIEW.md"), "Flag missing tenant checks.\n");
    const loaded = await loadConfig(root);
    expect(loaded.instructions).toBe("Flag missing tenant checks.\n");
  });

  it("reads the configured instructions file", async () => {
    await mkdir(join(root, "docs"));
    await writeFile(join(root, "docs/review.md"), "Custom.");
    await writeFile(join(root, "REVIEW.md"), "Default.");
    await writeFile(
      join(root, ".spiral-review.toml"),
      'instructions = "docs/review.md"\ngates = ["pnpm check"]',
    );
    const loaded = await loadConfig(root);
    expect(loaded.instructionsPath).toBe("docs/review.md");
    expect(loaded.instructions).toBe("Custom.");
    expect(loaded.config.gates).toStrictEqual(["pnpm check"]);
    expect(loaded.source).toBe(".spiral-review.toml");
  });

  it("rejects a configured instructions file that is missing", async () => {
    await writeFile(
      join(root, ".spiral-review.toml"),
      'instructions = "REVIEW.md"',
    );
    await expect(loadConfig(root)).rejects.toThrow(
      /instructions file REVIEW\.md: .*ENOENT/,
    );
  });

  it("rejects an instructions file that is a directory", async () => {
    await mkdir(join(root, "REVIEW.md"));
    await expect(loadConfig(root)).rejects.toThrow(ConfigError);
  });

  it("rejects instructions symlinked outside the repo", async () => {
    const outside = await mkdtemp(join(tmpdir(), "spiral-outside-"));
    try {
      await writeFile(join(outside, "secret.md"), "secret");
      await symlink(join(outside, "secret.md"), join(root, "REVIEW.md"));
      await expect(loadConfig(root)).rejects.toThrow(/outside the repo/);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("follows symlinks that stay inside the repo", async () => {
    await writeFile(join(root, "AGENTS.md"), "Shared.");
    await symlink("AGENTS.md", join(root, "REVIEW.md"));
    expect((await loadConfig(root)).instructions).toBe("Shared.");
  });

  it("reports an unreadable config file as ConfigError", async () => {
    await mkdir(join(root, ".spiral-review.toml"));
    await expect(loadConfig(root)).rejects.toThrow(
      /\.spiral-review\.toml: .*EISDIR/,
    );
  });

  it("reports invalid config as ConfigError", async () => {
    await writeFile(join(root, ".spiral-review.toml"), "nit_cap = 3");
    await expect(loadConfig(root)).rejects.toThrow(ConfigError);
  });
});
