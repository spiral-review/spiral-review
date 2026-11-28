# Handover

Updated: 2026-11-28, roadmap aligned with the PR cycle and merge rule; PRDs 003–008 planned

## Where we are

Scaffold, OpenCode reviewer adapter, findings core and configuration are done. `src/core/config.ts` loads `.spiral-review.toml` over defaults and the instructions file (`REVIEW.md` by default). No CLI command uses them yet. [PRD-001](prd/001_review-classification.md) replaces the risk tier classifier with a change classifier (kind, loop, tier, `needs-human`); its 2026-11-28 amendment makes `needs-human` the owner-approval gate, lets plans merge by risk and moves the GitHub Action into the MVP. `docs/documentation/` matches agentfiles main (53a6873); `agentfiles doctor --fix` keeps it in sync.

## Prove it

Run: `pnpm install && pnpm check && pnpm build`
Expect: typecheck, lint and format check clean; `Tests  86 passed | 2 skipped` (the 2 are opt-in live tests); build emits `dist/`.

## Active chunk

None.

## Next action

1. Draft and grill PRD-002 docs review (prompt below); merge it.
2. Plan 003 for the MVP **Change classifier** (PRD-001 MVP scope with its amendment, ACs except AC4–AC7), then plan review, then execution. Thresholds, extra sensitive globs and skip globs come from `Config`; `.spiral-review.toml` and `LoadedConfig.instructionsPath` are sensitive paths; check the built-in sensitive globs cover `.claude/**`, `.opencode/**`, `.codex/**`; an `escalators` key stays a `ConfigError`.
3. Plan and execute the MVP **Docs review** (PRD-002).
4. Continue the ROADMAP MVP items in order: deterministic gates, `review` standard tier, limits (PRD-003 first, MVP part), Claude Code Stop hook, user-level config (needs the repo-level config decision), `init`, `pr` and `pr --create` (with the two commit statuses), `dismiss`.
5. MVP **GitHub Action**: first settle the subscription terms, write the ADR superseding ADR-001 D5, then PRD-004.
6. After the MVP, each from its PRD ([roadmap, PRDs](ROADMAP.md#prds)): PR watch (PRD-005), review quality (PRD-006), gauntlet (PRD-007). Also the fast-path check; review [ADR-004](adr/ADR-004_escalator-protocol.md) (escalator protocol v1, Proposed) against a concrete escalator (e.g. Jev); accept it (status Accepted, decision log row linking it, `Made By` owner) or revise; then build Escalators.
7. Then the merge policy (PRD-008) once its triggers hold.

### PRD-002 creation prompt

In a fresh session:

> Draft PRD-002 `docs/prd/002_docs-review.md` (docs review), then `/grill` it. Read first: AGENTS.md, docs/documentation/README.md, development_process.md and prd_template.md, [PRD-001](prd/001_review-classification.md) with its Amendments (kind/loop classification and routing: docs never go to the code reviewer; mixed PRs get both reviews, one verdict, one digest; docs coverage apart from ADR-003 D6; `needs-human` is the owner-approval gate), ADR-003 (findings schema, blocking rule), src/core/findings.ts. Settle: when a new plan sets `needs-human` (open questions, planned work on sensitive paths, findings or decisions left by the docs review) and how a change to a merged PRD, plan or ADR is told from a new one and from checking off chunks; docs lenses per loop (strategy, feature, execution); finding categories for docs (contradiction with an ADR or decision, edit to a merged immutable doc, untestable AC, missing error path, avoided domain word) and whether they extend ADR-003 D1 (new ADR?); what a "failure scenario" means for a doc under D3; deterministic docs checks before any LLM (merged PRD/plan/ADR edited outside `## Amendments`, broken relative links, avoided domain words; plan checks: every execution chunk has `Accept:`, `Depends:` lists only existing chunk IDs, chunks with no dependency path between them touch disjoint files, required plan template sections present for the plan's size, Open questions empty); per-turn hook vs `pr` only for docs (R4); how it is scored with reviewer evals.

## Decisions not to reopen

- General design, toolchain: [ADR-001](adr/ADR-001_general-design.md), [ADR-002](adr/ADR-002_toolchain.md).
- Findings schema, blocking rule, no verification step (with its revisit trigger), `dismiss`, large diffs: [ADR-003](adr/ADR-003_findings-and-review-policy.md).
- PRD-001: kind, loop and tier axes, loop globs, routing, escalator protocol direction (ADR-004 proposed), statuses, merge policy direction; sandboxing out of scope.
- 2026-11-28 ([decision log](decisions.md)): `needs-human` is the owner-approval gate; the merge policy stays opt-in and default off for now; a plan sets `needs-human` by risk; the GitHub Action is in the MVP; the fast path is checked by the reviewer.
- Risk tier rules, digest format, hook invocation, instructions file, `nit_cap` 5, `init` asks for the reviewer model: [decision log](decisions.md).
- `docs/documentation/` is a read-only copy of agentfiles (agentfiles ADR-001 D7); local deviations go in the decision log.
- Lockfiles stay high-risk and stay out of the reviewer diff (PR #10).
- Finding IDs exclude line and wording; collisions are accepted (ADR-003).

## Open questions

- **Subscription terms** (roadmap): whether OpenCode Go and ChatGPT plans allow automated use in CI. Blocks the MVP GitHub Action.
- **Repo-level config** (roadmap): if decided as leaning, the `[review]` table moves to user-level config. Don't build new code on `review.model` in `.spiral-review.toml`; the classifier is unaffected.
- See [roadmap open questions](ROADMAP.md#open-questions).
