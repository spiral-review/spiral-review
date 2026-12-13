# Handover

Updated: 2026-12-13, common documentation synced (owner attention, transitions, PRD template)

## Where we are

Scaffold, OpenCode reviewer adapter, findings core and configuration are done, and plan 003 (MVP local path) is done: gates, change classifier, `review` (standard tier, result reuse, token caps), `dismiss`, `pr` and `pr --create` with digest, `needs-human` label and both statuses (PRs #26–#45, plus #31 fixing racy reviewer tests). This repo reviews itself through `.spiral-review.toml` (gates `pnpm check`); the C19 owner check passed live with `opencode-go/deepseek-v4-pro` (a planted bug refused, then PR, digest and statuses posted; the `needs-human` label path was not due, so not yet seen live). #46 keeps nested worktrees (`.worktrees/`, `.claude/`) out of the gate. `docs/documentation/` matches agentfiles main (2d546e4): only the owner removes `needs-human`, a merged plan dispatches `execute-plan`, and PRDs carry requirement IDs.

## Prove it

Run: `pnpm install && pnpm check && pnpm build`
Expect: typecheck, lint and format check clean; `Tests  433 passed | 2 skipped` (the 2 skipped are opt-in live tests); build emits `dist/`.

## Active chunk

None.

## Next action

Owner, 2026-12-13: finish the whole roadmap, fast, no cuts ([decision log](decisions.md)). Order, set by what agentfiles ROADMAP steps 8 (merge rule) and 9 (fast path), its last, wait for:

1. Use spiral-review on this repo's branches (below).
2. Draft and grill PRD-002 docs review (prompt below), merge it, then plan and execute the MVP **Docs review**. Unblocks agentfiles step 8.
3. MVP **GitHub Action**: first settle the subscription terms, write the ADR superseding ADR-001 D5, then PRD-004. Unblocks agentfiles step 8.
4. **Fast-path check**. Unblocks agentfiles step 9.
5. **Merge policy** (PRD-008): move it from Later into the roadmap, as agentfiles decided on 2026-12-11; the owner decides whether its triggers (reviewer metrics, classifier proven) still gate it. Unblocks agentfiles step 8.
6. The remaining MVP items: user-level config (needs the repo-level config decision), `init`.
7. Then each from its PRD ([roadmap, PRDs](ROADMAP.md#prds)), written only when its feature is next: PR watch (PRD-005), review quality (PRD-006), gauntlet (PRD-007), budget ledger (PRD-003). Review [ADR-004](adr/ADR-004_escalator-protocol.md) (escalator protocol v1, Proposed) against a concrete escalator (e.g. Jev); accept it (status Accepted, decision log row linking it, `Made By` owner) or revise; then build Escalators.

### Using spiral-review here

1. `pnpm build`, then a wrapper on `PATH` (pnpm 12 has no `link --global`): `printf '#!/bin/sh\nexec node %s/dist/bin.js "$@"\n' "$PWD" > ~/.local/bin/spiral-review && chmod +x ~/.local/bin/spiral-review` (Node 24+). Rebuild after pulling.
2. Set the reviewer model: `model = "provider/model"` under `[review]` in `.spiral-review.toml`, kept local (not committed: repo-level config is undecided). OpenCode 2.x must be logged in.
3. When a branch is done: `spiral-review pr --create --title "<conventional title>" --body-file <file>`. Blocking findings print and exit 1: fix them, or `spiral-review dismiss <id> "<reason>"`, and run it again; after 3 blocking runs the PR opens anyway with `needs-human`. On an open PR, `spiral-review pr` re-reviews and updates the digest and statuses. `spiral-review review` reviews without GitHub.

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

- **Agent decisions to confirm** (decision log, `agent (questionable)` rows of plan 003): notably `pr --create` exits 1 when it opens the PR at the round cap; every blocking `pr --create` run counts as a round, a reused one included; saved gate failures are reused on an unchanged diff; secret files and test-runner config are sensitive paths; this repo's gates are `pnpm check` only.
- **Subscription terms** (roadmap): whether OpenCode Go and ChatGPT plans allow automated use in CI. Blocks the MVP GitHub Action.
- **Repo-level config** (roadmap): if decided as leaning, the `[review]` table moves to user-level config. Don't build new code on `review.model` in `.spiral-review.toml`; the classifier is unaffected.
- See [roadmap open questions](ROADMAP.md#open-questions).

## Known issues

- Deferred (flaky-test fix review F1): OpenCode reviewer `close()` before `connect` is a no-op, so a review in startup can start a server after `close()` returned; pre-existing, `close()` contract undocumented.
- Deferred (C07 review F1): a branch name over 255 bytes URL-encoded makes state writes fail (ENAMETOOLONG, verdict `error`); hash or truncate long names.
- Deferred (C10 review F3): `findPr` matches the head branch name only, so a fork PR with the same name can match; C17's head-SHA check limits the harm.
- Deferred (C14 review F4, F2): in the digest a finding text ending in a bare URL swallows the hard-break `\` into the link; full GitHub issue URLs still create cross-references (the escaping row says backlinks are stopped). Cosmetic.
- Deferred (C17 review F1): a rate-limit 403 on editing the digest falls back to posting a new comment, which can duplicate the digest; treat rate-limit 403s as failures or filter by author.
