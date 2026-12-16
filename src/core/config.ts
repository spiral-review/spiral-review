// Per-repo configuration (ADR-001 D6): built-in defaults < `.spiral-review.toml`, plus the instructions file.
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { parse, TomlError } from "smol-toml";
import { z } from "zod";
import { isRepoPath } from "./findings.js";

export const CONFIG_FILE = ".spiral-review.toml";
export const DEFAULT_INSTRUCTIONS = "REVIEW.md";
/** `LoadedConfig.source` when `.spiral-review.toml` is absent. */
export const BUILT_IN_DEFAULTS = "built-in defaults";

export const docsCheckNames = [
  "immutable-doc",
  "plan-format",
  "prd-format",
  "relative-links",
] as const;
export type DocsCheckName = (typeof docsCheckNames)[number];

interface DocsConfig {
  readonly disableChecks: readonly DocsCheckName[];
}

const docsSchema = z
  .strictObject({
    disable_checks: z.array(z.enum(docsCheckNames)).default([]),
  })
  .prefault({})
  .transform(({ disable_checks }) => ({ disableChecks: disable_checks }));

const committedDocsSchema = z.object({ docs: docsSchema });

const repoPath = z
  .string()
  .min(1)
  .refine(isRepoPath, "must be a relative path inside the repo");
const glob = z.string().trim().min(1);

const fileSchema = z.strictObject({
  /** Instructions file, repo-relative; `DEFAULT_INSTRUCTIONS` when unset. */
  instructions: repoPath.optional(),
  /** Gate commands, run in order before any LLM review. */
  gates: z.array(z.string().trim().min(1)).default([]),
  /** Per gate command. */
  gate_timeout_ms: z.int().positive().default(300_000),
  /** Globs dropped from the review and from tier size counts. */
  skip: z.array(glob).default([]),
  docs: docsSchema,
  review: z
    .strictObject({
      model: z
        .string()
        .regex(/^[^/\s]+\/\S+$/, 'must be "provider/model"')
        .optional(),
      max_diff_bytes: z.int().positive().default(100_000),
      /** Nits listed in the digest; the rest are only counted. */
      nit_cap: z.int().nonnegative().default(5),
      /** Blocking `pr --create` runs per branch before the PR opens anyway. */
      max_rounds: z.int().positive().default(3),
      /** Model calls per reviewer run. */
      max_steps: z.int().positive().default(20),
      /** Per reviewer run. */
      timeout_ms: z.int().positive().default(600_000),
      /** Tokens per review. */
      max_tokens: z.int().positive().default(1_000_000),
      /** Tokens of all reviews of a branch. */
      max_branch_tokens: z.int().positive().default(5_000_000),
    })
    .prefault({}),
  tiers: z
    .strictObject({
      max_lines: z.int().positive().default(500),
      max_files: z.int().positive().default(20),
      /** Globs added to the built-in sensitive paths. */
      sensitive: z.array(glob).default([]),
      /** Globs added to the built-in docs globs. */
      docs: z.array(glob).default([]),
      /** Globs added to the built-in loop globs (PRD-001). */
      loops: z
        .strictObject({
          strategy: z.array(glob).default([]),
          feature: z.array(glob).default([]),
        })
        .prefault({}),
    })
    .prefault({}),
});

export interface Config {
  readonly instructions?: string;
  readonly gates: readonly string[];
  readonly gateTimeoutMs: number;
  readonly skip: readonly string[];
  readonly docs?: DocsConfig;
  readonly review: {
    readonly model?: string;
    readonly maxDiffBytes: number;
    readonly nitCap: number;
    readonly maxRounds: number;
    readonly maxSteps: number;
    readonly timeoutMs: number;
    readonly maxTokens: number;
    readonly maxBranchTokens: number;
  };
  readonly tiers: {
    readonly maxLines: number;
    readonly maxFiles: number;
    /** Configured globs only; the built-in ones are added where they are used. */
    readonly sensitive: readonly string[];
    readonly docs: readonly string[];
    readonly loops: {
      readonly strategy: readonly string[];
      readonly feature: readonly string[];
    };
  };
}

export interface LoadedConfig {
  readonly config: Config;
  /** Repo-relative path of the instructions file; review config, so a sensitive path. */
  readonly instructionsPath: string;
  /** Its text; empty when the default file is absent. */
  readonly instructions: string;
  /** Where the config came from: `CONFIG_FILE` or `BUILT_IN_DEFAULTS`. */
  readonly source: string;
}

export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

function parseSettings<T>(text: string, schema: z.ZodType<T>): T {
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (error) {
    if (!(error instanceof TomlError)) throw error;
    throw new ConfigError(`${CONFIG_FILE}: ${error.message}`, {
      cause: error,
    });
  }
  const result = schema.safeParse(raw);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`,
    );
    throw new ConfigError(`${CONFIG_FILE}: ${problems.join("; ")}`);
  }
  return result.data;
}

/** Only this setting comes from the committed merge base. */
export function parseDocsConfig(text: string | undefined): DocsConfig {
  return parseSettings(text ?? "", committedDocsSchema).docs;
}

/** Validates `.spiral-review.toml` text; throws `ConfigError`. */
export function parseConfig(text: string): Config {
  const { instructions, gates, gate_timeout_ms, skip, docs, review, tiers } =
    parseSettings(text, fileSchema);
  return {
    ...(instructions === undefined ? {} : { instructions }),
    gates,
    gateTimeoutMs: gate_timeout_ms,
    skip,
    docs,
    review: {
      ...(review.model === undefined ? {} : { model: review.model }),
      maxDiffBytes: review.max_diff_bytes,
      nitCap: review.nit_cap,
      maxRounds: review.max_rounds,
      maxSteps: review.max_steps,
      timeoutMs: review.timeout_ms,
      maxTokens: review.max_tokens,
      maxBranchTokens: review.max_branch_tokens,
    },
    tiers: {
      maxLines: tiers.max_lines,
      maxFiles: tiers.max_files,
      sensitive: tiers.sensitive,
      docs: tiers.docs,
      loops: tiers.loops,
    },
  };
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

/** Reads the config and instructions file from the repo `root`; throws `ConfigError`. */
export async function loadConfig(root: string): Promise<LoadedConfig> {
  let text = "";
  let source = CONFIG_FILE;
  try {
    text = await readFile(join(root, CONFIG_FILE), "utf8");
  } catch (error) {
    source = BUILT_IN_DEFAULTS;
    if (!isMissing(error)) {
      throw new ConfigError(`${CONFIG_FILE}: ${String(error)}`, {
        cause: error,
      });
    }
  }
  const config = parseConfig(text);
  const instructionsPath = config.instructions ?? DEFAULT_INSTRUCTIONS;
  return {
    config,
    instructionsPath,
    instructions: await readInstructions(
      root,
      instructionsPath,
      config.instructions !== undefined,
    ),
    source,
  };
}

async function readInstructions(
  root: string,
  file: string,
  required: boolean,
): Promise<string> {
  try {
    const real = await realpath(join(root, file));
    const rel = relative(await realpath(root), real);
    if (
      rel === "" ||
      rel === ".." ||
      rel.startsWith(`..${sep}`) ||
      isAbsolute(rel)
    ) {
      throw new ConfigError(`instructions file ${file} is outside the repo`);
    }
    return await readFile(real, "utf8");
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    if (!required && isMissing(error)) return "";
    throw new ConfigError(`instructions file ${file}: ${String(error)}`, {
      cause: error,
    });
  }
}
