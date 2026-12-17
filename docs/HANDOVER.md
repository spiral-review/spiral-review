# Handover

Updated: 2026-12-17, Plan 004 C02 review cap

## Where we are

[Plan 004](plans/004_docs-review.md) C01 (#55) and C05 (#61) are merged. The resumed C02 review reached its cap with two fixes open.

## Prove it

Run: `pnpm install --frozen-lockfile && pnpm check && pnpm build`
Expect: 471 tests pass, 2 opt-in live tests skip, and the build emits `dist/`. On the C02 branch, the gate passed with 521 tests and the acceptance suite passed all 40.

## Active chunk

C02 — Named immutable-doc check, `feat/plan-004-c02-immutable-doc` at `b5121ca`. F12: markup in an ADR Status cell can redirect an existing heading anchor. F13: removing a blank line between HTML paragraphs can block even when rendering is unchanged.

## Next action

Confirm on this handover PR that C02 should resume with F12 and F13, merge it, then run `execute-plan docs/plans/004_docs-review.md`.

## Decisions not to reopen

- General design, toolchain: [ADR-001](adr/ADR-001_general-design.md), [ADR-002](adr/ADR-002_toolchain.md).
- Findings schema, blocking rule, no verification step (with its revisit trigger), `dismiss`, large diffs: [ADR-003](adr/ADR-003_findings-and-review-policy.md).
- PRD-001: kind, loop and tier axes, loop globs, routing, escalator protocol direction (ADR-004 proposed), statuses, merge policy direction; sandboxing out of scope.
- 2026-11-28 ([decision log](decisions.md)): `needs-human` is the owner-approval gate; the merge policy stays opt-in and default off for now; a plan sets `needs-human` by risk; the GitHub Action is in the MVP; the fast path is checked by the reviewer; MVP token caps and round guards are settled in plan 003; no per-turn review in the MVP; a plan change that only checks boxes is execution.
- Risk tier rules, digest format, instructions file, `nit_cap` 5, `init` asks for the reviewer model: [decision log](decisions.md).
- `docs/documentation/` is a read-only copy of agentfiles (agentfiles ADR-001 D7); local deviations go in the decision log.
- Lockfiles stay high-risk and stay out of the reviewer diff (PR #10).
- Finding IDs exclude line and wording; collisions are accepted (ADR-003).
- Roadmap order and dependencies: [2026-12-13 decision](decisions.md) and [roadmap](ROADMAP.md).

## Open questions

- Resume C02 with F12 and F13?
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
