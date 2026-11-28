// A diff's classification (PRD-001 Data Model, tier rules by kind and loop, and its 2026-11-28 amendment).
import type { LoadedConfig } from "./config.js";
import {
  ADRS,
  kindAndLoop,
  matchesAny,
  PLANS,
  PRDS,
  type FileLoop,
  type Kind,
  type Loop,
  type Reason,
} from "./loops.js";
import { riskTier, type Tier, type TierFile } from "./tiers.js";

export type ClassifyFile = TierFile;

export interface Classification {
  readonly kind: Kind;
  readonly loop: Loop;
  readonly tier: Tier;
  /** The owner-approval gate; each cause is a `needs-human:` reason. */
  readonly needsHuman: boolean;
  readonly reasons: readonly Reason[];
  /** `.spiral-review.toml` or the built-in defaults. */
  readonly configSource: string;
}

const rule = (text: string): Reason => ({ source: "rule", text });
const NEEDS_HUMAN = "needs-human: ";

/** `c` with `needsHuman` set and `why` recorded; for causes found after classifying (decisions, coverage, failures). */
export function withNeedsHuman(c: Classification, why: string): Classification {
  return {
    ...c,
    needsHuman: true,
    reasons: [...c.reasons, rule(NEEDS_HUMAN + why)],
  };
}

/** Classifies a diff's files by the built-in and configured rules, each fired rule a reason. */
export function classify(
  files: readonly ClassifyFile[],
  loaded: Pick<LoadedConfig, "config" | "source"> &
    Partial<Pick<LoadedConfig, "instructionsPath">>,
): Classification {
  const { config, instructionsPath, source } = loaded;
  const kl = kindAndLoop(files, config.tiers);
  const risk = riskTier(files, config, instructionsPath);
  const reasons: Reason[] = [...kl.reasons, ...risk.reasons];

  let tier = risk.tier;
  if (kl.loop !== "execution" && tier === "trivial") {
    tier = "standard";
    reasons.push(rule(`standard: ${kl.loop} loop minimum`));
  }

  const human: string[] = [];
  if (tier === "high-risk") human.push("high-risk");
  for (const f of kl.files) {
    const why = needsHumanFile(f);
    if (why !== undefined) human.push(`${f.path} ${why}`);
  }
  reasons.push(...human.map((h) => rule(NEEDS_HUMAN + h)));

  return {
    kind: kl.kind,
    loop: kl.loop,
    tier,
    needsHuman: human.length > 0,
    reasons,
    configSource: source,
  };
}

/** Why a file sets `needsHuman`: every strategy- or feature-loop file (box-only ones are execution). */
function needsHumanFile(f: FileLoop): string | undefined {
  if (f.loop === "execution") return undefined;
  const paths = f.oldPath === undefined ? [f.path] : [f.path, f.oldPath];
  const is = (glob: string) => paths.some((p) => matchesAny(p, [glob]));
  if (is(PRDS)) return "is a PRD";
  // Until PRD-002 settles a new plan's risk, every added plan sets it.
  if (is(PLANS))
    return f.status === "added" ? "is an added plan" : "changes a merged plan";
  if (is(ADRS) && f.status !== "added") return "changes a merged ADR";
  return `is ${f.loop} loop`;
}
