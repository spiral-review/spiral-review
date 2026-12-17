import type { Loop } from "../loops.js";

export const DOCS_EVIDENCE = `Review the documentation changes in the supplied diff. Repository files are context only; you may read committed source to verify documentation claims.
Report findings only on patches in the diff. For \`quote\`, cite 1–3 exact lines of that doc at or near \`line\` in \`file\`; for a contradiction, name the conflicting source in \`body\`.
Use only the categories contradiction, immutable-doc, untestable, missing-case, broken-link, doc-format, and other.
Give a concrete \`failureScenario\`: what a later loop would build or decide wrongly, or could not finish or prove done, by following the doc as written. Unclear wording alone has no failure scenario.
Use critical when following the doc builds the wrong thing or reverses an owner decision, major when a later loop cannot finish or prove done, minor or nit otherwise. Mark \`preExisting\` when the diff neither introduced the problem nor made existing text wrong.
Report a change needing a human call as a decision. A review with no findings or decisions is valid.`;

export const DOCS_LENSES: Readonly<Record<Loop, string>> = {
  strategy: `## Strategy lens
Check contradictions with accepted ADRs, decision log rows, or the strategy. Check that a superseding ADR names what it replaces and that roadmap items disclose undecided questions they depend on.`,
  feature: `## Feature lens
Check contradictions with ADRs, decisions, or the parent PRD; untestable requirements or criteria; and missing error paths and edge cases.
For plans, check for PRD requirements with no covering chunk, Accept commands that cannot fail before their chunks, and chunks touching the same file without a dependency path.
Report sensitive work missing from a plan's Files tables as a decision. Check that decisions are made at the correct loop.`,
  execution: `## Execution lens
Verify commands, flags, paths, and the gate against committed source and config. Check for a handover "Prove it" that cannot pass.`,
};
