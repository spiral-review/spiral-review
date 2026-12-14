# 004: Docs review

## Overview

Implement [PRD-002](../prd/002_docs-review.md) so `review`, `pr` and `pr --create` check docs and review them separately from code in one round. This lets a clear, low-risk new plan proceed without owner approval and supplies the plan review needed by agentfiles' merge rule.

## References

- [PRD-002](../prd/002_docs-review.md), [PRD-001 amendments](../prd/001_review-classification.md#amendments), [ADR-003](../adr/ADR-003_findings-and-review-policy.md#decision).
- [Plan 003](003_mvp-local-path.md) provides the shared review core, state, limits, digest and PR commands.

## Breaking Changes

- [x] **Breaking changes**: the exported finding category union grows; exhaustive consumers must handle the six new categories. Keep existing code selection and aggregate reviewer fields for library and `review --json` consumers; add per-part results and optional docs check provenance. Invalidate incompatible cached results; retain dismissals, rounds and usage.

## Scope

### In Scope

- Built-in Markdown docs checks; standard and high-risk docs review; new plan approval by risk; coverage, findings and decisions through all review entry points.
- Offline acceptance tests and opt-in live docs evals. The owner verifies the first docs PR after release.

### Out of Scope

- External links, non-Markdown docs checks, plugged-in checks, custom lenses, gauntlet, reviewer evals infrastructure and merge policy (PRD-002 Non-Goals).

## Technical Approach

Use the committed merge-base and head snapshots. Reuse classification's per-file loop and box-only/agent-row rules instead of reclassifying in the reviewer. Determine ADR/PRD/plan format from default paths; check both sides of renames for merged-doc rules. Leave the existing new-plan approval fallback in place until the docs review runs through the shared core.

Run gates first, then enabled docs checks at every tier. Give checks one interface with a stable name, before/after docs, the tracked head file list, `AGENTS.md` and access to committed text for links. Use a Markdown parser with source positions and GitHub-compatible heading anchors; reuse its parsed sections and tables for plans and PRDs. Resolve local links relative to the source file within the repo; check added link lines and head links into both paths of changed, deleted and renamed targets. Ignore code and external links. Use base evidence for removed text and head evidence for unchanged backlinks broken by the diff. Build trusted check provenance in core, never from model output.

Select whole-file docs patches independently of the code byte allowance. Prioritize strategy, feature, then execution when over budget; report omitted paths. Box-only changes and appended agent rows are checked but never included in the docs model patch. Supply the included loops' lenses, committed docs context (ADRs, decision log, parent PRD and `AGENTS.md`) and repo reviewer instructions. Use the existing adapter and `review.model`; context can inform findings, but model findings must cite their own side of the diff. Keep the existing classification of cross-kind renames.

### Key Decisions

| Decision         | Choice and rationale                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner approval   | PRD-002 R1–R4 and INV2: strategy, PRDs and edits to merged docs keep their rules; new plans use Open Questions, listed sensitive paths, dismissals and existing review causes. Reuse the sensitive path predicate, including configured globs and the instructions file. Only the owner removes the label.                                                                                                                                          |
| Docs evidence    | PRD-002 R5–R9 and R13: check severity and failure scenarios are fixed; use ADR-003 IDs, citation, deduplication and blocking for model findings. A model finding's consequence is what goes wrong when someone follows the doc.                                                                                                                                                                                                                     |
| Shipping verdict | PRD-002 R10, R14–R15 and INV4: a blocking check skips the docs model run while code review proceeds. Open blocking findings win over an error on the other part; after dismissal, any remaining error wins over clear. A part that fails or hits a cap is not reviewed; partial coverage sets `needsHuman`.                                                                                                                                         |
| Review and reuse | Share the per-review and per-branch token allowance (see Open questions for ordering). Record each attempt once, including billed failures. Retain independently reusable results on retry, never reuse a failed run as coverage. Key docs results by effective checks, lenses and committed docs inputs as well as diff/config so same-diff rebases cannot reuse stale backlink findings. Reapply dismissals and decisions after loading evidence. |

### Risks & Trade-offs

| Risk                                                                 | Mitigation                                                                                                                                                          |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A dismissed check could suppress docs review on an unchanged diff.   | Apply dismissals before deciding whether a check blocks routing; reuse prior checks and code results, and run any now-due docs reviewer.                            |
| Repo-wide backlinks could add large reads or use the wrong snapshot. | Read tracked Markdown in batches from Git objects, parse each source once, and resolve target anchors only as needed. Test a dirty checkout and a same-diff rebase. |
| Two runs can use more quota or latency than one.                     | Keep one run per part, share the token caps and report skipped/failed coverage per part.                                                                            |

## Implementation

Each new test suite below is named in its chunk's `Accept:`. Every chunk also updates its plan box; decision log rows follow the common process.

### Files to Create

| File path                                                                                    | Purpose                                                                  | Chunk |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ----- |
| `src/core/docs/markdown.ts`, `src/core/docs/markdown.test.ts`                                | Markdown structure, link locations and anchors                           | C01   |
| `src/core/docs/checks.ts`, `src/core/docs/checks.test.ts`                                    | Named check interface, registry, deterministic evidence and immutability | C02   |
| `src/core/docs/structure.ts`, `src/core/docs/structure.test.ts`                              | Plan and PRD format, dependencies and plan risk inputs                   | C03   |
| `src/core/docs/links.ts`, `src/core/docs/links.test.ts`                                      | Relative links and backlinks against the committed tree                  | C04   |
| `src/core/docs/selection.ts`, `src/core/docs/selection.test.ts`, `src/core/docs/lenses.ts`   | Docs patch budget, per-loop lenses and context                           | C05   |
| `src/core/review-docs.test.ts`                                                               | Review routing, verdicts, reuse and caps through the core                | C06   |
| `src/commands/pr-docs.test.ts`                                                               | Command and PR output, round cap and label behavior                      | C07   |
| `src/adapters/opencode/docs-review.live.test.ts`, `src/adapters/opencode/docs-eval-cases.ts` | Historical, seeded and clean fixtures on the existing live test path     | C08   |

### Files to Modify

| File path                                                                                                                                  | Why                                                                 | Chunk    |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- | -------- |
| `package.json`, `pnpm-lock.yaml`                                                                                                           | Markdown parser and heading anchor support                          | C01      |
| `src/core/findings.ts`, `src/core/findings.test.ts`                                                                                        | Docs categories and docs check provenance/evidence                  | C02      |
| `src/core/config.ts`, `src/core/config.test.ts`                                                                                            | Named check switch                                                  | C02      |
| `src/core/docs/checks.ts`                                                                                                                  | Register plan, PRD and link checks                                  | C03, C04 |
| `src/core/git.ts`, `src/core/git.test.ts`                                                                                                  | Tracked path inventory and batched committed text reads             | C04      |
| `src/core/loops.ts`, `src/core/loops.test.ts`                                                                                              | Reuse per-file loop facts; expose agent-row-only exemption          | C05      |
| `src/core/classify.ts`, `src/core/classify.test.ts`                                                                                        | Activate risk-based new-plan approval with docs review              | C06      |
| `src/core/review.ts`, `src/core/review.test.ts`, `src/core/review-reuse.test.ts`                                                           | Route both parts; combine results and reapply dismissals            | C06      |
| `src/core/state.ts`, `src/core/state.test.ts`, `src/core/limits.ts`, `src/core/limits.test.ts`                                             | Cache per-part results and share token caps                         | C06      |
| `src/core/digest.ts`, `src/core/digest.test.ts`                                                                                            | Per-part coverage and named check findings                          | C07      |
| `src/commands/review.ts`, `src/commands/review.test.ts`, `src/commands/pr.ts`, `src/commands/pr.test.ts`, `src/commands/pr-create.test.ts` | CLI, verdict statuses and PR behavior                               | C07      |
| `docs/ROADMAP.md`, `docs/HANDOVER.md`                                                                                                      | Check off Docs review and record owner verification and next action | C08      |

### Configuration Changes

Proposed: `[docs] disable_checks` is a list of built-in names, empty by default: `immutable-doc`, `plan-format`, `prd-format`, `relative-links`. Reject unknown names like other unknown config. Read this switch from committed base `.spiral-review.toml`; a branch cannot disable its own checks and a config edit remains high-risk (R17, AC19). Other settings keep their current loading behavior.

## Testing Strategy

Use temporary Git repos and fake reviewers/`gh` offline. Include short and removed evidence, renames, old templates, links added or broken by a target edit, excluded code spans and valid duplicate-heading anchors. Cover both directions of mixed blocking/error, dismissals on reuse, a cap between calls, partial/no coverage, and a passing update to an already labelled PR. Run opt-in evals against the configured model through the docs lens; score model cases separately from deterministic checks so a skipped model run cannot count as a model success.

## Acceptance Criteria

- PRD-002 AC1–AC15, AC17 and AC19–AC20 pass offline; AC16 passes on the configured model. AC18 is the owner's first docs PR after release.
- `pnpm check && pnpm build` passes.

## Open questions

1. **Check switch:** use `[docs] disable_checks` with the names above? Recommended: yes. This keeps the repo's format settings out of personal model settings and makes typos visible. The answer fixes C02's public config contract.
2. **Evidence for empty or very short files:** may a built-in docs check cite a Git-confirmed deletion by path when there's no text, or an exact source line under eight characters? Recommended: yes, for deterministic evidence only, with the usual failure scenario and severity rules. Otherwise some R5 violations cannot block under ADR-003 D2. Record the exception before C02; model findings keep the existing citation rule.
3. **Mixed review under a tight token cap:** which part gets first use of the shared budget? Recommended: run code first to preserve its current allowance, then give docs the remainder. Docs checks still run first. This fixes ordering and the between-runs cap case in C06.

## Execution

Gate: `pnpm check && pnpm build`

- [ ] C01 — Markdown structure and local link locations can be read with their source lines.
      Accept: `pnpm vitest run src/core/docs/markdown.test.ts`
      Proves: headings, explicit IDs, duplicate GitHub anchors, tables, reference and inline links/images and excluded code spans/blocks.
- [ ] C02 — The named immutable-doc check reports disallowed edits from committed evidence.
      Accept: `pnpm vitest run src/core/docs/checks.test.ts`
      Proves: AC6, AC19 and the shared evidence/registry contract for AC17/AC20; allowed box checks and append-only text, ADR status only, deletions, and disabled-at-base versus disabled-at-head.
      Depends: C01
- [ ] C03 — Plan and PRD docs checks enforce the common formats, and plan risk inputs are available to classification.
      Accept: `pnpm vitest run src/core/docs/structure.test.ts`
      Proves: AC9–AC11's check findings; legacy formats, cycles, checked dependencies at head, Open Questions and all three planned file tables.
      Depends: C02
- [ ] C04 — Relative-link checks find added broken links and backlinks broken by the branch.
      Accept: `pnpm vitest run src/core/docs/links.test.ts`
      Proves: AC7–AC8, including links in unmodified files, a deleted or renamed target, anchor changes and a dirty checkout.
      Depends: C03
- [ ] C05 — Docs reviewer input contains bounded docs patches with the appropriate lenses.
      Accept: `pnpm vitest run src/core/docs/selection.test.ts`
      Proves: AC12's input and lenses, R12 exemptions, and R15 priority, byte limits and omitted paths.
      Depends: C01
- [ ] C06 — The core returns one verdict with separate code and docs results and derives owner approval from actual coverage.
      Accept: `pnpm vitest run src/core/review-docs.test.ts`
      Proves: AC1–AC5, AC9's routing, AC12–AC15's core behavior and AC17; both mixed failure directions, retry/reuse, a dismissal making the docs run due, and one shared token budget.
      Depends: C04, C05
- [ ] C07 — Review and PR commands publish per-part coverage and docs findings using one round and digest.
      Accept: `pnpm vitest run src/commands/pr-docs.test.ts`
      Proves: AC13–AC15 and AC20 through the commands; one blocking round for a mixed diff, no PR below cap, status on reviewed head, and no removal of `needs-human`.
      Depends: C06
- [ ] C08 — The opt-in docs eval suite measures the configured model on historical, seeded and clean cases.
      Accept: `SPIRAL_LIVE=1 pnpm vitest run src/adapters/opencode/docs-review.live.test.ts`
      Proves: AC16; fixtures cover historical problems, every docs category and three clean diffs. Record the model and observed results before keeping the lenses.
      Owner check: AC18, the first docs PR after Docs review ships, opened with `spiral-review pr --create`, shows docs coverage in its digest.
      Depends: C07
