import { describe, expect, it } from "vitest";
import { parseConfig } from "./config.js";
import {
  isGenerated,
  isLockfile,
  isSensitive,
  isSkipped,
  isTest,
  riskTier,
  type TierFile,
} from "./tiers.js";

const lines = (n: number, prefix = "x") =>
  Array.from({ length: n }, (_, i) => `${prefix}${String(i)}\n`).join("");

const modified = (
  path: string,
  before: string,
  after: string,
  added = 1,
  removed = 1,
): TierFile => ({ path, status: "modified", before, after, added, removed });
const added = (path: string, n = 1, text = lines(n)): TierFile => ({
  path,
  status: "added",
  before: null,
  after: text,
  added: n,
  removed: 0,
});
const deleted = (path: string, n = 1): TierFile => ({
  path,
  status: "deleted",
  before: lines(n),
  after: null,
  added: 0,
  removed: n,
});
const code = (path = "src/a.ts") => modified(path, "a\n", "b\n");

const config = (toml = "") => parseConfig(toml);
const tier = (files: TierFile[], toml = "", instructions?: string) =>
  riskTier(files, config(toml), instructions);
const texts = (files: TierFile[], toml = "") =>
  tier(files, toml).reasons.map((r) => r.text);

describe("sensitive paths", () => {
  it.each([
    ".spiral-review.toml",
    "REVIEW.md",
    "AGENTS.md",
    "pkg/AGENTS.md",
    "CLAUDE.md",
    ".claude/settings.json",
    ".opencode/agent/x.md",
    ".codex/config.toml",
    ".github/workflows/ci.yml",
    ".gitlab-ci.yml",
    "package.json",
    "pkg/Cargo.toml",
    "pnpm-lock.yaml",
    "go.sum",
    "db/migrations/001_init.sql",
    "Dockerfile",
    "deploy/main.tf",
    "src/auth/session.ts",
    "src/core/authService.ts",
    "src/oauth.ts",
    "src/oauth2.ts",
    "src/OAuth2Client.ts",
    ".env",
    "app/.env.local",
    "certs/server.pem",
    "certs/server.key",
    "certs/client.p12",
    "certs/client.pfx",
    "home/.ssh/id_rsa.pub",
    "keys/id_ed25519",
    "keys/id_ecdsa",
    "config/credentials.yml",
    "vitest.config.ts",
    "vitest.workspace.ts",
    "pkg/jest.config.js",
    "playwright.config.ts",
    "pytest.ini",
    "tests/conftest.py",
    ".mocharc.yml",
    "karma.conf.js",
    "src/authorization.ts",
    "lib/security/headers.ts",
    "lib/crypto.ts",
    "config/secrets.yaml",
    "src/permissions.ts",
  ])("%s is high-risk", (path) => {
    const result = tier([code(path)]);
    expect(result.tier).toBe("high-risk");
    expect(result.reasons).toContainEqual({
      source: "rule",
      text: expect.stringContaining(`sensitive path ${path}`) as string,
    });
  });

  it.each(["src/core/tiers.ts", "docs/authors.md", "src/author.ts"])(
    "%s is not",
    (path) => {
      expect(isSensitive(path)).toBe(false);
    },
  );

  it("adds `tiers.sensitive` to the built-in globs", () => {
    expect(tier([code("billing/x.ts")]).tier).toBe("standard");
    expect(
      tier([code("billing/x.ts")], '[tiers]\nsensitive = ["billing/**"]').tier,
    ).toBe("high-risk");
  });

  it("covers the configured instructions file", () => {
    const file = code("docs/review.txt");
    expect(tier([file]).tier).toBe("standard");
    expect(tier([file], "", "docs/review.txt").tier).toBe("high-risk");
  });

  it("covers a rename away from a sensitive path", () => {
    const file: TierFile = {
      ...code("x/settings.json"),
      oldPath: ".claude/settings.json",
      status: "renamed",
    };
    expect(tier([file]).tier).toBe("high-risk");
  });

  it("makes agent-config Markdown high-risk although it is docs", () => {
    expect(tier([modified("CLAUDE.md", "a\n", "b\n")]).tier).toBe("high-risk");
  });
});

describe("size", () => {
  it("is high-risk over max_lines changed lines", () => {
    expect(tier([added("src/a.ts", 500)]).tier).toBe("standard");
    const over = tier([added("src/a.ts", 300), added("src/b.ts", 201)]);
    expect(over.tier).toBe("high-risk");
    expect(over.reasons.map((r) => r.text)).toContain(
      "high-risk: 501 changed lines over max_lines 500",
    );
  });

  it("is high-risk over max_files files", () => {
    const files = (n: number) =>
      Array.from({ length: n }, (_, i) => code(`src/f${String(i)}.ts`));
    expect(tier(files(20)).tier).toBe("standard");
    expect(texts(files(21))).toContain("high-risk: 21 files over max_files 20");
  });

  it("reads max_lines and max_files from config", () => {
    const toml = "[tiers]\nmax_lines = 10\nmax_files = 1";
    expect(tier([added("src/a.ts", 11)], toml).tier).toBe("high-risk");
    expect(tier([code("src/a.ts"), code("src/b.ts")], toml).tier).toBe(
      "high-risk",
    );
  });

  it("leaves out tests, lockfiles, skipped and docs paths", () => {
    const files = [
      added("src/a.test.ts", 600),
      added("test/helpers.ts", 600),
      added("vendor/gen.ts", 600),
      added("docs/guide.md", 600),
      ...Array.from({ length: 30 }, (_, i) => added(`docs/p${String(i)}.md`)),
    ];
    const result = tier(files, 'skip = ["vendor/**"]');
    expect(result.tier).toBe("standard");
    expect(isLockfile("pnpm-lock.yaml")).toBe(true);
  });

  it("AC3b: a docs-only diff of 600 lines in docs/prd/ is not high-risk", () => {
    const result = tier([added("docs/prd/004_x.md", 600)]);
    expect(result.tier).not.toBe("high-risk");
  });
});

describe("weakened tests", () => {
  it("is high-risk when a test file is deleted", () => {
    expect(texts([deleted("src/a.test.ts")])).toContain(
      "high-risk: test file src/a.test.ts deleted",
    );
  });

  it("is high-risk when a test file is renamed to a non-test path", () => {
    const file: TierFile = {
      ...code("src/a.ts"),
      oldPath: "src/a.test.ts",
      status: "renamed",
    };
    expect(tier([file]).tier).toBe("high-risk");
  });

  it("is high-risk when a test file shrinks", () => {
    const shrunk = modified("src/a.test.ts", lines(5), lines(3), 1, 3);
    expect(texts([shrunk])).toContain(
      "high-risk: test file src/a.test.ts shrank by 2 lines",
    );
    const grown = modified("src/a.test.ts", lines(3), lines(5), 3, 1);
    expect(tier([grown]).tier).toBe("standard");
  });

  it.each([".skip(", ".only("])("is high-risk on a new %s", (call) => {
    const before = 'it("a", () => {});\n';
    const after = `${before}it${call}"b", () => {});\n`;
    const result = tier([modified("src/a.test.ts", before, after, 1, 0)]);
    expect(result.tier).toBe("high-risk");
    expect(result.reasons.map((r) => r.text)).toContain(
      `high-risk: src/a.test.ts adds ${call}`,
    );
  });

  it("is high-risk on a new test file with .only(", () => {
    expect(tier([added("src/b.test.ts", 1, 'it.only("b", f);\n')]).tier).toBe(
      "high-risk",
    );
  });

  it("ignores an existing .skip( and one outside tests", () => {
    const before = 'it.skip("a", f);\n';
    const kept = modified(
      "src/a.test.ts",
      before,
      `${before}it("b", f);\n`,
      1,
      0,
    );
    expect(tier([kept]).tier).toBe("standard");
    expect(tier([modified("src/s.ts", "a\n", "s.skip(1);\n")]).tier).toBe(
      "standard",
    );
  });

  it.each([
    "src/a.test.ts",
    "src/a.spec.js",
    "src/__tests__/a.ts",
    "tests/a.py",
    "pkg/a_test.go",
    "test_a.py",
  ])("%s is a test", (path) => {
    expect(isTest(path)).toBe(true);
  });
});

describe("trivial", () => {
  it("is trivial for a docs-only diff", () => {
    const result = tier([modified("README.md", "a\n", "b\n")]);
    expect(result.tier).toBe("trivial");
    expect(result.reasons.map((r) => r.text)).toEqual(["trivial: docs-only"]);
  });

  it("uses the configured docs globs", () => {
    const file = code("handbook/a.txt");
    expect(tier([file]).tier).toBe("standard");
    expect(tier([file], '[tiers]\ndocs = ["handbook/**"]').tier).toBe(
      "trivial",
    );
  });

  it("is trivial for a whitespace-only diff", () => {
    const file = modified("src/a.ts", "f(a,b);\n", "f(a, b);  \n\n");
    const result = tier([file]);
    expect(result.tier).toBe("trivial");
    expect(result.reasons.map((r) => r.text)).toEqual([
      "trivial: whitespace-only",
    ]);
  });

  it("is not trivial when whitespace joins or splits lines", () => {
    const split = modified("src/a.js", "return x;\n", "return\nx;\n");
    expect(tier([split]).tier).toBe("standard");
    const joined = modified("src/a.js", "a\nb\n", "a b\n");
    expect(tier([joined]).tier).toBe("standard");
  });

  it("is not trivial for a mode-only change", () => {
    const mode = modified("src/a.sh", "echo\n", "echo\n", 0, 0);
    expect(tier([mode]).tier).toBe("standard");
  });

  it("is not trivial for a whitespace-only rename or an added file", () => {
    const renamed: TierFile = {
      ...modified("src/b.ts", "a\n", "a\n", 0, 0),
      oldPath: "src/a.ts",
      status: "renamed",
    };
    expect(tier([renamed]).tier).toBe("standard");
    expect(tier([added("src/a.ts", 1, " \n")]).tier).toBe("standard");
  });

  it("is high-risk, not trivial, when a high-risk rule fires", () => {
    expect(tier([modified("AGENTS.md", "a\n", "a \n")]).tier).toBe("high-risk");
  });
});

describe("standard", () => {
  it("is standard for other code, with a reason", () => {
    const result = tier([code(), modified("README.md", "a\n", "b\n")]);
    expect(result.tier).toBe("standard");
    expect(result.reasons).toEqual([
      { source: "rule", text: "standard: no trivial or high-risk rule fired" },
    ]);
  });

  it("records every high-risk rule fired", () => {
    expect(texts([deleted("src/a.test.ts"), code(".claude/x.json")])).toEqual([
      "high-risk: sensitive path .claude/x.json matches **/.claude/**",
      "high-risk: test file src/a.test.ts deleted",
    ]);
  });
});

describe("predicates for the reviewer's diff", () => {
  it.each([
    "pnpm-lock.yaml",
    "package-lock.json",
    "yarn.lock",
    "Cargo.lock",
    "go.sum",
    "poetry.lock",
    "uv.lock",
  ])("%s is a lockfile", (path) => {
    expect(isLockfile(path)).toBe(true);
  });

  it("knows generated paths", () => {
    expect(isGenerated("web/app.min.js")).toBe(true);
    expect(isGenerated("src/__generated__/types.ts")).toBe(true);
    expect(isGenerated("api/x.pb.go")).toBe(true);
    expect(isGenerated("src/a.ts")).toBe(false);
  });

  it("matches skip globs, dot paths included", () => {
    expect(isSkipped(".cache/x", [".cache/**"])).toBe(true);
    expect(isSkipped("src/a.ts", [".cache/**"])).toBe(false);
  });
});
