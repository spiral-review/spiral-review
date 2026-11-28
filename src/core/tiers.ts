// Risk tier of a diff (decision log, "Risk tiers (rules)" and "Risk tiers by kind and loop"); kind and loop minimums are C06's.
import { CONFIG_FILE, DEFAULT_INSTRUCTIONS, type Config } from "./config.js";
import type { ChangedFile } from "./git.js";
import { DEFAULT_DOCS, isDocs, matchesAny, type Reason } from "./loops.js";

/** Lowest first. */
export const tiers = ["trivial", "standard", "high-risk"] as const;
export type Tier = (typeof tiers)[number];

export type TierFile = Pick<
  ChangedFile,
  "path" | "oldPath" | "status" | "added" | "removed" | "before" | "after"
>;

export interface RiskTier {
  readonly tier: Tier;
  readonly reasons: readonly Reason[];
}

export const LOCKFILES: readonly string[] = [
  "**/pnpm-lock.yaml",
  "**/package-lock.json",
  "**/npm-shrinkwrap.json",
  "**/yarn.lock",
  "**/bun.lock",
  "**/bun.lockb",
  "**/deno.lock",
  "**/Cargo.lock",
  "**/go.sum",
  "**/poetry.lock",
  "**/uv.lock",
  "**/Pipfile.lock",
  "**/pdm.lock",
  "**/Gemfile.lock",
  "**/composer.lock",
  "**/gradle.lockfile",
  "**/packages.lock.json",
  "**/mix.lock",
  "**/pubspec.lock",
  "**/Podfile.lock",
  "**/Package.resolved",
  "**/flake.lock",
];

export const GENERATED: readonly string[] = [
  "**/generated/**",
  "**/__generated__/**",
  "**/*.generated.*",
  "**/*.min.{js,css}",
  "**/*.map",
  "**/*.pb.go",
  "**/*_pb2.py",
  "**/*_pb2_grpc.py",
];

export const TESTS: readonly string[] = [
  "**/*.{test,spec}.*",
  "**/*_{test,spec}.*",
  "**/test_*.py",
  "**/{test,tests,spec,__tests__}/**",
];

/** Built-in sensitive globs; `tiers.sensitive` and the instructions file are added. */
export const DEFAULT_SENSITIVE: readonly string[] = [
  // Review and agent config.
  CONFIG_FILE,
  "**/REVIEW.md",
  "**/AGENTS.md",
  "**/CLAUDE.md",
  "**/CLAUDE.local.md",
  "**/.claude/**",
  "**/.opencode/**",
  "**/.codex/**",
  "**/opencode.{json,jsonc}",
  "**/.mcp.json",
  // CI and hooks.
  ".github/**",
  ".gitlab-ci.yml",
  ".gitlab/**",
  ".circleci/**",
  ".buildkite/**",
  "**/Jenkinsfile",
  "azure-pipelines.yml",
  ".husky/**",
  ".pre-commit-config.yaml",
  "{lefthook,.lefthook}.{yml,yaml}",
  // Manifests and lockfiles.
  "**/package.json",
  "**/pnpm-workspace.yaml",
  "**/.npmrc",
  "**/Cargo.toml",
  "**/go.mod",
  "**/pyproject.toml",
  "**/setup.{py,cfg}",
  "**/requirements*.txt",
  "**/Pipfile",
  "**/Gemfile",
  "**/*.gemspec",
  "**/composer.json",
  "**/pom.xml",
  "**/build.gradle{,.kts}",
  "**/settings.gradle{,.kts}",
  "**/*.csproj",
  "**/deno.json{,c}",
  "**/flake.nix",
  ...LOCKFILES,
  // Migrations.
  "**/{migrations,migration,migrate}/**",
  // Secrets.
  "**/.env{,.*}",
  "**/*.{pem,key,p12,pfx}",
  "**/id_{rsa,ed25519,ecdsa}*",
  "**/credentials*",
  // Test-runner config, which can exclude tests.
  "**/{vitest,jest,playwright}.config.*",
  "**/vitest.workspace.*",
  "**/karma.conf.*",
  "**/.mocharc*",
  "**/pytest.ini",
  "**/conftest.py",
  // Infra.
  "**/Dockerfile{,.*}",
  "**/*.dockerfile",
  "**/{docker-,}compose{,.*}.{yml,yaml}",
  "**/*.{tf,tfvars,hcl}",
  "**/{infra,infrastructure,terraform,k8s,kubernetes,helm,ansible,deploy}/**",
];

// Path words that name auth, security, crypto, secrets or permissions; "author" does not.
const WORD =
  /^(oauth\w*|auth(n|z|entic\w*|ori[sz]\w*)?|security|crypto\w*|secrets?|permissions?)$/;
const words = (path: string) =>
  path
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/);

/** Why `path` is sensitive; undefined when it isn't. */
export function sensitiveReason(
  path: string,
  configured: readonly string[] = [],
  instructionsPath: string = DEFAULT_INSTRUCTIONS,
): string | undefined {
  if (path === instructionsPath) return "is the instructions file";
  const glob = [...DEFAULT_SENSITIVE, ...configured].find((g) =>
    matchesAny(path, [g]),
  );
  if (glob !== undefined) return `matches ${glob}`;
  const word = words(path).find((w) => WORD.test(w));
  return word === undefined ? undefined : `names ${word}`;
}

export const isSensitive = (
  path: string,
  configured: readonly string[] = [],
  instructionsPath: string = DEFAULT_INSTRUCTIONS,
) => sensitiveReason(path, configured, instructionsPath) !== undefined;
export const isLockfile = (path: string) => matchesAny(path, LOCKFILES);
export const isGenerated = (path: string) => matchesAny(path, GENERATED);
export const isTest = (path: string) => matchesAny(path, TESTS);
export const isSkipped = (path: string, skip: readonly string[]) =>
  matchesAny(path, skip);

const rule = (text: string): Reason => ({ source: "rule", text });
const pathsOf = (f: TierFile) =>
  f.oldPath === undefined ? [f.path] : [f.path, f.oldPath];
const count = (text: string | null, re: RegExp) =>
  text === null ? 0 : (text.match(re) ?? []).length;
// Lines without whitespace, blank lines dropped: like `git diff -w --ignore-blank-lines`.
const squeezed = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ""))
    .filter((l) => l !== "")
    .join("\n");
/** Modified text that differs only in whitespace; a mode-only change (same text) is not. */
const isWhitespaceOnly = (f: TierFile) =>
  f.status === "modified" &&
  f.before !== null &&
  f.after !== null &&
  f.before !== f.after &&
  squeezed(f.before) === squeezed(f.after);
const SKIP_ONLY = { ".skip(": /\.skip\(/g, ".only(": /\.only\(/g } as const;

/**
 * A diff's tier by the decision log's rules, each fired rule a reason. Docs-only is trivial here;
 * the kind and loop minimums raise it.
 */
export function riskTier(
  files: readonly TierFile[],
  config: Pick<Config, "tiers" | "skip">,
  instructionsPath: string = DEFAULT_INSTRUCTIONS,
): RiskTier {
  const { maxLines, maxFiles, sensitive, docs } = config.tiers;
  const docsGlobs = [...DEFAULT_DOCS, ...docs];
  const high: string[] = [];

  for (const f of files) {
    for (const p of pathsOf(f)) {
      const why = sensitiveReason(p, sensitive, instructionsPath);
      if (why !== undefined) {
        high.push(`sensitive path ${p} ${why}`);
        break;
      }
    }
  }

  const counted = files.filter(
    (f) =>
      !isDocs(f, docsGlobs) &&
      !pathsOf(f).every(
        (p) => isTest(p) || isLockfile(p) || isSkipped(p, config.skip),
      ),
  );
  const changed = counted.reduce((n, f) => n + f.added + f.removed, 0);
  if (changed > maxLines)
    high.push(
      `${String(changed)} changed lines over max_lines ${String(maxLines)}`,
    );
  if (counted.length > maxFiles)
    high.push(
      `${String(counted.length)} files over max_files ${String(maxFiles)}`,
    );

  for (const f of files) {
    const wasTest = isTest(f.oldPath ?? f.path);
    if (wasTest && (f.status === "deleted" || !isTest(f.path))) {
      high.push(
        f.status === "deleted"
          ? `test file ${f.path} deleted`
          : `test file ${f.oldPath ?? f.path} renamed to ${f.path}`,
      );
      continue;
    }
    if (!isTest(f.path)) continue;
    const shrank = f.removed - f.added;
    if (shrank > 0)
      high.push(`test file ${f.path} shrank by ${String(shrank)} lines`);
    for (const [call, re] of Object.entries(SKIP_ONLY))
      if (count(f.after, re) > count(f.before, re))
        high.push(`${f.path} adds ${call}`);
  }

  if (high.length > 0)
    return {
      tier: "high-risk",
      reasons: high.map((t) => rule(`high-risk: ${t}`)),
    };

  const isDoc = files.map((f) => isDocs(f, docsGlobs));
  if (files.every((f, i) => isDoc[i] === true || isWhitespaceOnly(f))) {
    const someDocs = isDoc.some(Boolean);
    const someSpace = isDoc.some((d) => !d);
    const what =
      files.length === 0
        ? "no changed files"
        : someDocs && someSpace
          ? "docs and whitespace-only"
          : someDocs
            ? "docs-only"
            : "whitespace-only";
    return { tier: "trivial", reasons: [rule(`trivial: ${what}`)] };
  }
  return {
    tier: "standard",
    reasons: [rule("standard: no trivial or high-risk rule fired")],
  };
}
