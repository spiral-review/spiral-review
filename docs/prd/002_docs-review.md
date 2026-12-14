# PRD-002: Docs review

**Status**: Approved
**Date**: 2026-12-13

## Problem

Documents drive the work: a roadmap, ADR, PRD or plan decides what the coding agents build, and a merged plan now starts `execute-plan` unattended ([development process](../documentation/development_process.md#transitions)). Reviewed poorly, a document leads to building the wrong thing, and to finding out the direction was wrong only after the code exists, when changing course costs most. Today spiral-review gives docs no LLM review ("docs: not reviewed", [PRD-001](001_review-classification.md) Routing), so every plan waits for the owner ([PRD-001](001_review-classification.md) Amendments) and nothing checks a document before the owner reads it.

## Goals

1. Docs get reviewed whenever spiral-review reviews a diff with docs in it, like code — met when `review`, `pr` and `pr --create` on a docs PR show docs coverage instead of "docs: not reviewed".
2. The review finds the problems that make a later loop build the wrong thing or fail to finish — met when the seeded docs eval cases are found (AC16).
3. A new plan without owner questions, sensitive planned work or problems left by its review merges without the owner — met by AC1.
4. Unblock agentfiles ROADMAP step 8 (merge rule), which waits for a plan's PR to be reviewed ([decision log](../decisions.md), 2026-12-13).

## Non-Goals

- Code comments — they are in code files, so the code reviewer's.
- Docs checks on formats other than Markdown — `.rst` and `.adoc` get the LLM review only; no repo here uses them.
- Several reviewers in parallel and a consolidator — PRD-007, for docs as for code: each loop's docs lens becomes its own reviewer and a consolidator merges and verifies their findings. Until then one docs reviewer runs per review.
- Custom or overridden docs lenses — PRD-007.
- Checking a plan chunk against the code that ships it — `review-chunk` (agentfiles) today; spiral-review's Chunk review (PRD-009) later ([ROADMAP](../ROADMAP.md)).
- The reviewer evals harness and metrics — PRD-006; this PRD supplies its docs cases.
- External links — network-dependent and flaky.
- Docs checks a repo plugs in for its own formats (commands or library functions) — later, by extending the escalator mechanism ([PRD-001](001_review-classification.md), [ADR-004](../adr/ADR-004_escalator-protocol.md)) so a result can carry findings; settled when ADR-004 is accepted. Plugged-in checks only add findings, which still go through ADR-003 D2–D3. Other formats get LLM review through custom lens prompts (PRD-007).
- Editing docs — spiral-review reports, the coding agent fixes.

## References

- [PRD-001](001_review-classification.md) with its Amendments: kind, loop, routing, `needsHuman` for plans.
- [ADR-003](../adr/ADR-003_findings-and-review-policy.md) D1–D3, D5, D6; [`src/core/findings.ts`](../../src/core/findings.ts).
- [Development process](../documentation/development_process.md): Owner attention, Transitions, Feedback to an earlier loop, Loop of a path; [plan template](../documentation/plan_template.md); [PRD template](../documentation/prd_template.md); [Documentation Update Policies](../documentation/README.md#documentation-update-policies).
- [Decision log](../decisions.md): 2026-11-28 rows on plans, box-only changes and `needs-human`; 2026-12-13 roadmap order.
- [ROADMAP](../ROADMAP.md): Docs review (MVP), PRDs table, Reviewer evals.

## Domain Concepts

| Term          | Meaning                                                                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| docs check    | a deterministic rule over docs files that yields findings; runs at every tier, before any LLM                                                                             |
| docs reviewer | the reviewer run that gets the docs part of a diff, with the lenses of its loops                                                                                          |
| doc type      | ADR, PRD or plan, from the default paths `**/docs/adr/**`, `**/docs/prd/**`, `**/docs/plans/**` only; configured loop globs change the loop, never the doc type           |
| merged doc    | an ADR, PRD or plan present at the base: modified, renamed or deleted in the diff. An added file is new, even when an earlier commit of the branch added it               |
| box-only      | a plan or `ROADMAP.md` change that only checks boxes (PRD-001 Amendments; existing rule)                                                                                  |
| PRD ID        | `R<n>`, `INV<n>`, `AC<n>`, `OQ<n>` in bold at the start of a list item of a PRD ([PRD template](../documentation/prd_template.md)); cited elsewhere as plain or in parens |

Docs categories (added to the findings enum, [`src/core/findings.ts`](../../src/core/findings.ts)):

| Category        | Meaning                                                                        |
| --------------- | ------------------------------------------------------------------------------ |
| `contradiction` | contradicts an ADR, a decision log row, the parent PRD or roadmap, or the code |
| `immutable-doc` | edits a merged doc outside what its update policy allows                       |
| `untestable`    | a requirement, criterion or `Accept:` that can't be shown to pass or fail      |
| `missing-case`  | a missing error path or edge case                                              |
| `broken-link`   | a relative link whose file or anchor doesn't exist                             |
| `doc-format`    | a plan or PRD breaking its template's structure (sections, chunks, IDs)        |

## Requirements

`needs-human`:

- **R1**: Every strategy-loop change and every new or changed PRD sets `needsHuman` (decided).
- **R2**: A merged ADR, PRD or plan modified, renamed or deleted sets `needsHuman`, an appended `## Amendments` included; a box-only change does not (decided).
- **R3**: A new plan sets `needsHuman` only by a cause, each a reason: its `## Open Questions` (any case) holds anything but "None.", or is missing while the plan has `## Execution`; a finding on it was dismissed; a path in its Files to Create, Modify or Delete tables matches a sensitive glob (built-in plus `tiers.sensitive`); or an existing cause (a reviewer decision, open blocking findings at the round cap, a failed-open or capped review, partial coverage).
- **R4**: Other feature-loop docs (`docs/design/**`, decision log edits) keep `needsHuman` as today; box-only and agent-row-only changes keep the execution rules.

Docs checks, on the changed docs files at head, each finding with the quoted line and a fixed failure scenario:

- **R5**: A merged PRD or plan whose base text, box checks counted as unchanged and whitespace ignored, is not a prefix of its head text (only appending is allowed); a merged ADR changed anywhere but its status; or a merged ADR, PRD or plan deleted, gets an `immutable-doc` finding, critical, high confidence.
- **R6**: A relative link or image, outside code spans and blocks, in added lines of a Markdown doc, or in any Markdown doc of the repo pointing into a file the diff changes, deletes or renames, whose target file or `#anchor` (GitHub heading anchors and explicit `id`s) is missing, gets a `broken-link` finding, major, high.
- **R7**: An added or changed plan gets a `doc-format` finding, major, high, for: an execution chunk (a box item with an ID like `C01` under `## Execution`) without `Accept:`; a `Depends:` naming an ID that isn't one of its chunks, or a dependency cycle; and, when added, a missing required section (with `## Execution`: Overview, Scope, Technical Approach, Implementation, Testing Strategy, Acceptance Criteria, Open questions; without: Overview, Approach, Acceptance Criteria).
- **R8**: A box-only plan change that checks a chunk whose `Depends:` are not all checked at head gets a `doc-format` finding, major, high.
- **R9**: An added or changed PRD gets a `doc-format` finding, major, high, for: a duplicate PRD ID; an acceptance criterion citing an `R` or `INV` ID the PRD doesn't define; and an `R` or `INV` no acceptance criterion cites.
- **R10**: A blocking docs check finding skips the docs reviewer that round; the code reviewer still runs.

Docs reviewer:

- **R11**: At standard tier and above, one docs reviewer run per review gets the docs part of the diff, with the lenses of the loops among its files, and reads as context the docs a change answers to: ADRs, the decision log, the PRD a plan implements, `AGENTS.md`. It uses `review.model`. Each loop's lens is a separate part of the prompt, so PRD-007 can run each as its own reviewer.
  - Strategy (ADRs, `ROADMAP.md`, `STRATEGY.md`): contradiction with accepted ADRs, decision log rows or the strategy; a superseding ADR that doesn't name what it replaces; a roadmap item resting on an undecided question without saying so.
  - Feature (PRDs, plans, `docs/design/**`, decision log edits): contradiction with ADRs, decisions or the parent PRD; untestable requirements or criteria; missing error paths and edge cases; a PRD requirement no plan chunk covers; an `Accept:` that can't fail before its chunk; chunks with no dependency path touching the same files; sensitive work a plan doesn't list in its Files tables, reported as a decision; decisions at the wrong level.
  - Execution (other docs: `README.md`, `AGENTS.md`, `docs/HANDOVER.md`, `docs/documentation/`): statements the code contradicts (commands, flags, paths, the gate); a handover "Prove it" that can't pass.
- **R12**: Box-only changes and appended agent rows get no lens: the loop rule proves their shape, R8 covers order, `review-chunk` (later Chunk review) matches a chunk to its code, and the owner reads agent rows after merge.
- **R13**: Docs reviewer findings use the docs categories or `other`. `quote` is 1–3 lines of the changed doc (for a contradiction, its side; the other doc named in `body`). The failure scenario is what goes wrong when a later loop follows the doc as written: what gets built or decided wrong, or what can't be proved done (e.g. "a chunk for AC3 passes either reading, so the wrong rule ships"); unclear wording without such a consequence has none, so it never blocks (ADR-003 D3). Critical when following the doc builds the wrong thing or reverses an owner decision; major when a later loop can't finish or prove done; minor or nit otherwise. `preExisting` when the problem is in text the diff didn't add or change and the diff didn't make it wrong.

Routing and output:

- **R14**: On a mixed diff the code and docs reviewers are separate runs, with one verdict, one digest and one round count; a round blocks when either part blocks. When one part blocks and the other fails open, the verdict is blocking, the failed part shows as not reviewed and `needsHuman` is set; when one is clear and the other fails open, the verdict is `error`. Docs reviewer runs count toward the token caps.
- **R15**: Code and docs each get their own `max_diff_bytes`. Docs over it go by loop priority (strategy, feature, execution), the rest listed; the digest and statuses show "docs: reviewed n/m files" instead of "docs: not reviewed", or "docs: checked" when no docs reviewer is due (trivial tier, box-only changes, agent rows); partial docs coverage sets `needsHuman`. Docs check findings show like reviewer findings, marked with the name of the docs check.

Evals:

- **R16**: Docs eval cases exist for PRD-006: confirmed problems from this repo's history (amendments and replaced decisions showing what a merged doc got wrong, e.g. PRD-001's 2026-11-28 amendment), one seeded defect per docs category, and three clean docs diffs. Until PRD-006 lands they run as opt-in live tests (`SPIRAL_LIVE=1`); every docs lens or model change is scored on them before it is kept.

Formats:

- **R17**: Docs checks target the formats of the common documentation (plan and PRD templates, update policies). Each has a stable name, and `.spiral-review.toml` can switch any of them off by name; that file is a sensitive path, so the PR switching one off is high-risk.
- **R18**: Every docs check, built in or plugged in later, implements one interface: a stable name; as input the changed docs files with their base and head text, the repo's file list and `AGENTS.md`; as output findings. A plugged-in check is one more implementation of it.

## Invariants

- **INV1**: The code reviewer never gets docs files and the docs reviewer never gets code files (PRD-001).
- **INV2**: spiral-review never removes the `needs-human` label; only the owner does, or the PR merges or closes ([Owner attention](../documentation/development_process.md#owner-attention)). A later push that drops every cause changes the classification, not the label.
- **INV3**: Docs checks are deterministic: the same diff and repo give the same findings, with no network and no model.
- **INV4**: A docs reviewer that fails, is capped or isn't configured leaves the docs unreviewed, never clear: verdict `error`, `needsHuman` ([ROADMAP](../ROADMAP.md) R7; PRD-001 Routing).

## Edge Cases

- A new plan and an amendment to its merged PRD in one PR: the amendment sets `needsHuman` (R2); the plan is reviewed as new.
- A plan renamed without edits: a merged doc changed (R2).
- A merged ADR's status set to "Superseded by ADR-YYY" with the new ADR: allowed by R5; strategy loop, so `needsHuman` (R1).
- A typo fixed in a merged doc: an R5 finding; the coding agent dismisses it with a reason (ADR-003 D5); R2 still shows it to the owner.
- A plan unchecking a box: not box-only, so a merged doc edit (R2, R5).
- A repo without the docs layout, or with PRDs in the old template (no IDs): those checks find nothing.
- Merged plans older than their template's current sections: R7's section check applies only to added plans.
- A repo keeping living plans in `docs/plans/`, or another plan format there: R5 and R7 report on its edits until it switches them off (R17).
- The docs reviewer quoting another doc: not cited, so not blocking (ADR-003 D2).

## Acceptance Criteria

- **AC1** (R3): Given an added plan with "None." under Open Questions, no sensitive paths and a clear review, when classified and reviewed, then `needsHuman` is false.
- **AC2** (R3): Given the same plan with an open question, or with `## Execution` and no Open Questions section, when classified, then `needsHuman` is true with a reason naming Open Questions; given a plan with neither section, no such reason.
- **AC3** (R3): Given an added plan listing `.github/workflows/ci.yml` in Files to Modify, when classified, then `needsHuman` is true with a sensitive-path reason.
- **AC4** (R3): Given an added plan whose docs review reports a decision, or with a dismissed finding, when reviewed, then `needsHuman` is true with a reason naming it.
- **AC5** (R1, R2, R4): Given a new PRD, a merged plan with only a new `## Amendments` section, a `docs/design/` change, or a box-only plan change, when classified, then `needsHuman` is true for the first three and follows the execution rules for the last.
- **AC6** (R5): Given a merged PRD with a line above `## Amendments` changed, an earlier amendment edited, a merged ADR with its Decision changed, or a merged plan deleted, when reviewed, then a blocking `immutable-doc` finding quotes that line; given only an appended Amendments section (its `---` line included) or an ADR status change, none.
- **AC7** (R6): Given an added doc linking `../adr/ADR-999_x.md` or `#no-such-heading`, when reviewed, then a blocking `broken-link` finding each.
- **AC8** (R6): Given a diff deleting a doc another doc links to, or renaming a heading another doc links to, when reviewed, then a blocking `broken-link` finding on the linking doc; given a link in a code span, none.
- **AC9** (R7, R10): Given an added plan with a chunk lacking `Accept:`, a `Depends: C99`, a cycle, or no Testing Strategy, when reviewed, then a blocking `doc-format` finding each and no docs reviewer run that round.
- **AC10** (R8): Given a box-only plan change checking C03 while its dependency C02 is unchecked, when reviewed, then a blocking `doc-format` finding and loop execution.
- **AC11** (R9): Given an added PRD with a duplicate `R2`, an AC citing `R9` that doesn't exist, or an `R3` no AC cites, when reviewed, then a blocking `doc-format` finding each.
- **AC12** (R11, R13, INV1): Given a mixed diff, when reviewed, then the code reviewer gets no docs, the docs reviewer gets no code, and its prompt holds the lens of each loop among the docs files.
- **AC13** (R14, R15): Given a mixed diff, when reviewed, then one verdict and one digest show code and docs coverage, and a blocking docs finding blocks the round; given blocking code findings and a failed docs run, the verdict is blocking and `needsHuman` is true.
- **AC14** (R11, R12, R15): Given a trivial docs-only diff (e.g. `README.md`), or a box-only plan change, when reviewed, then docs checks run, no docs reviewer runs and the digest shows "docs: checked".
- **AC15** (INV2, INV4): Given a plan PR labelled `needs-human` whose next push clears every cause, when `pr` runs, then the label stays; given an unset reviewer model, docs are not clear and `needsHuman` is true.
- **AC16** (R13, R16): Given the seeded docs eval cases, when reviewed live by the configured model, then every seeded blocking defect gets a blocking finding of its category, and no clean case gets a blocking finding.
- **AC17** (INV3): Given the same diff twice, when docs checks run, then they give the same findings, offline.
- **AC18** (R15): Owner check: on this repo, the first docs PR after Docs review ships, opened with `spiral-review pr --create`, shows docs coverage in the digest.
- **AC19** (R17): Given `.spiral-review.toml` switching off the immutable-doc check at base, when a merged plan is edited, then no `immutable-doc` finding; given the switch added in the same diff, then the tier is high-risk.
- **AC20** (R15, R18): Given a docs check finding, when reviewed, then the digest names the check that reported it.

## Open Questions

None.

## Amendments

- **R5:** Ignore whitespace only when it leaves the rendered Markdown unchanged. Checking execution boxes remains allowed.
- **INV1:** The split applies to the patches and finding evidence. The docs reviewer may read committed source as context to verify documentation claims (R11).
