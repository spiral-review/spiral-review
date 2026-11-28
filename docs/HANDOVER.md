# Handover

Updated: 2026-11-28, plan 003 C10 (PR #30)

## Where we are

Scaffold, OpenCode reviewer adapter, findings core and configuration are done. Plan 003 (MVP local path, 19 chunks) is executing: C01 (config settings, #26), C02 (`branchDiff`, #28), C03 (`runGates`, #27), C07 (per-branch state, #29), C10 (`gh` client in `src/core/github.ts`, #30) and a fix for racy reviewer tests (#31) are merged. No CLI command uses the new modules yet. `docs/documentation/` matches agentfiles main (53a6873).

## Prove it

Run: `pnpm install && pnpm check && pnpm build`
Expect: typecheck, lint and format check clean; `Tests  141 passed | 2 skipped` (the 2 skipped are opt-in live tests); build emits `dist/`.

## Active chunk

Plan 003 C04.

## Next action

1. `execute-plan docs/plans/003_mvp-local-path.md merge`: the rest of plan 003. Its last chunk (C19) has an owner check.
2. In agentfiles: `execute-plan` runs `spiral-review pr --create` per chunk instead of `gh pr create` (once plan 003's C18 lands); `development_process.md` gains the exception that a plan change only checking chunk boxes is execution (decision log, 2026-11-28).
3. Draft and grill PRD-002 docs review (prompt below), merge it, then plan and execute the MVP **Docs review**. Independent of plan 003.
4. Then the remaining MVP items: user-level config (needs the repo-level config decision), `init`.
5. MVP **GitHub Action**: first settle the subscription terms, write the ADR superseding ADR-001 D5, then PRD-004.
6. After the MVP, each from its PRD ([roadmap, PRDs](ROADMAP.md#prds)), written only when its feature is next: PR watch (PRD-005), review quality (PRD-006), gauntlet (PRD-007), budget ledger (PRD-003). Also the fast-path check; review [ADR-004](adr/ADR-004_escalator-protocol.md) (escalator protocol v1, Proposed) against a concrete escalator (e.g. Jev); accept it (status Accepted, decision log row linking it, `Made By` owner) or revise; then build Escalators.
7. Then the merge policy (PRD-008) once its triggers hold.

### PRD-002 creation prompt

In a fresh session:

> Draft PRD-002 `docs/prd/002_docs-review.md` (docs review), then `/grill` it. Read first: AGENTS.md, docs/documentation/README.md, development_process.md and prd_template.md, [PRD-001](prd/001_review-classification.md) with its Amendments (kind/loop classification and routing: docs never go to the code reviewer; mixed PRs get both reviews, one verdict, one digest; docs coverage apart from ADR-003 D6; `needs-human` is the owner-approval gate), ADR-003 (findings schema, blocking rule), src/core/findings.ts. Settle: when a new plan sets `needs-human` (open questions, planned work on sensitive paths, findings or decisions left by the docs review) and how a change to a merged PRD, plan or ADR is told from a new one and from checking off chunks; docs lenses per loop (strategy, feature, execution); finding categories for docs (contradiction with an ADR or decision, edit to a merged immutable doc, untestable AC, missing error path, avoided domain word) and whether they extend ADR-003 D1 (new ADR?); what a "failure scenario" means for a doc under D3; deterministic docs checks before any LLM (merged PRD/plan/ADR edited outside `## Amendments`, broken relative links, avoided domain words; plan checks: every execution chunk has `Accept:`, `Depends:` lists only existing chunk IDs, chunks with no dependency path between them touch disjoint files, required plan template sections present for the plan's size, Open questions empty); how it is scored with reviewer evals.

## Decisions not to reopen

- General design, toolchain: [ADR-001](adr/ADR-001_general-design.md), [ADR-002](adr/ADR-002_toolchain.md).
- Findings schema, blocking rule, no verification step (with its revisit trigger), `dismiss`, large diffs: [ADR-003](adr/ADR-003_findings-and-review-policy.md).
- PRD-001: kind, loop and tier axes, loop globs, routing, escalator protocol direction (ADR-004 proposed), statuses, merge policy direction; sandboxing out of scope.
- 2026-11-28 ([decision log](decisions.md)): `needs-human` is the owner-approval gate; the merge policy stays opt-in and default off for now; a plan sets `needs-human` by risk; the GitHub Action is in the MVP; the fast path is checked by the reviewer; MVP token caps and round guards are settled in plan 003; no per-turn review in the MVP; a plan change that only checks boxes is execution.
- Risk tier rules, digest format, instructions file, `nit_cap` 5, `init` asks for the reviewer model: [decision log](decisions.md).
- `docs/documentation/` is a read-only copy of agentfiles (agentfiles ADR-001 D7); local deviations go in the decision log.
- Lockfiles stay high-risk and stay out of the reviewer diff (PR #10).
- Finding IDs exclude line and wording; collisions are accepted (ADR-003).

## Open questions

- Deferred (C01 review F1): `review.timeout_ms` accepts values above 2^31-1 ms, which `setTimeout` clamps to 1 ms; clamp where the reviewer timer is made (C09/C11). Gates already clamp.
- Deferred (C03 review F2): a gate runs in its own session, so SIGINT/SIGTERM to spiral-review doesn't reach it; the commands (C15 onward) should kill the active gate group on those signals.
- Deferred (flaky-test fix review F1): OpenCode reviewer `close()` before `connect` is a no-op, so a review in startup can start a server after `close()` returned; pre-existing, `close()` contract undocumented.
- Deferred (C07 review F1): a branch name over 255 bytes URL-encoded makes state writes fail (ENAMETOOLONG, verdict `error`); hash or truncate long names.
- Deferred (C10 review F2): `upsertDigest` edits the first marker comment whoever wrote it; another identity's comment returns 403 on edit, failing every `pr` run (C17 or the GitHub Action plan).
- Deferred (C10 review F3): `findPr` matches the head branch name only, so a fork PR with the same name can match; C17's head-SHA check limits the harm.
- **Subscription terms** (roadmap): whether OpenCode Go and ChatGPT plans allow automated use in CI. Blocks the MVP GitHub Action.
- **Repo-level config** (roadmap): if decided as leaning, the `[review]` table moves to user-level config. Don't build new code on `review.model` in `.spiral-review.toml`; the classifier is unaffected.
- See [roadmap open questions](ROADMAP.md#open-questions).
