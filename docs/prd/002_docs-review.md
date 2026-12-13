# PRD-002: Docs review

**Status**: Draft
**Date**: 2026-12-13

## Problem

Documents drive the work: a roadmap, ADR, PRD or plan decides what the coding agents build, and a merged plan now starts `execute-plan` unattended ([development process](../documentation/development_process.md#transitions)). Reviewed poorly, a document leads to building the wrong thing, and to finding out the direction was wrong only after the code exists, when changing course costs most. Today spiral-review gives docs no LLM review ("docs: not reviewed", [PRD-001](001_review-classification.md) Routing), so every plan waits for the owner ([PRD-001](001_review-classification.md) Amendments) and nothing checks a document before the owner reads it.

## Goals

1. Docs get reviewed whenever spiral-review reviews a diff with docs in it, like code — met when `review`, `pr` and `pr --create` on a docs PR show docs coverage instead of "docs: not reviewed".
2. The review finds the problems that make a later loop build the wrong thing or fail to finish — met when the seeded docs eval cases are found (AC17).
3. A new plan without owner questions, sensitive planned work or problems left by its review merges without the owner — met by AC1.
4. Unblock agentfiles ROADMAP step 8 (merge rule), which waits for a plan's PR to be reviewed ([decision log](../decisions.md), 2026-12-13).

## Non-Goals

- Code comments — they are in code files, so the code reviewer's.
- Docs checks on formats other than Markdown — `.rst` and `.adoc` get the LLM review only; no repo here uses them.
- Several reviewers in parallel and a consolidator — PRD-007, for docs as for code: each loop's docs lens becomes its own reviewer and a consolidator merges and verifies their findings. Until then one docs reviewer runs per review.
- Custom or overridden docs lenses — PRD-007.
- Checking a plan chunk against the code that ships it — `review-chunk` (agentfiles) does it.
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
| `domain-word`   | a word `AGENTS.md` lists to avoid                                              |

## Requirements

`needs-human`:

- **R1**: Every strategy-loop change and every new or changed PRD sets `needsHuman` (decided).
- **R2**: A merged ADR, PRD or plan modified, renamed or deleted sets `needsHuman`, an appended `## Amendments` included; a box-only change does not (decided).
- **R3**: A new plan sets `needsHuman` only by a cause, each a reason: its `## Open Questions` (any case) is missing or holds anything but "None."; a path in its Files to Create, Modify or Delete tables matches a sensitive glob (built-in plus `tiers.sensitive`); or an existing cause (a reviewer decision, open blocking findings at the round cap, a failed-open or capped review, partial coverage).
- **R4**: Other feature-loop docs (`docs/design/**`, decision log edits) keep `needsHuman` as today; box-only and agent-row-only changes keep the execution rules.

Docs checks, on the changed docs files at head, each finding with the quoted line and a fixed failure scenario:

- **R5**: A merged PRD or plan whose lines before its `## Amendments` heading (the whole file without one) changed, whitespace ignored and box checks excepted, or a merged ADR changed anywhere but its status, gets an `immutable-doc` finding, critical, high confidence.
- **R6**: A relative link or image in added lines of a Markdown doc, or in any Markdown doc of the repo pointing to a path the diff deletes or renames, whose target file or `#anchor` (GitHub heading anchors and explicit `id`s) is missing, gets a `broken-link` finding, major, high.
- **R7**: An added or changed plan gets a `doc-format` finding, major, high, for: an execution chunk (a box item with an ID like `C01` under `## Execution`) without `Accept:`; a `Depends:` naming an ID that isn't one of its chunks, or a dependency cycle; and, when added, a missing required section (with `## Execution`: Overview, Scope, Technical Approach, Implementation, Testing Strategy, Acceptance Criteria, Open questions; without: Overview, Approach, Acceptance Criteria).
- **R8**: A box-only plan change that checks a chunk whose `Depends:` are not all checked at head gets a `doc-format` finding, major, high.
- **R9**: An added or changed PRD gets a `doc-format` finding, major, high, for: a duplicate PRD ID; an acceptance criterion citing an `R` or `INV` ID the PRD doesn't define; an `R` or `INV` no acceptance criterion cites; and, in a merged PRD, a PRD ID of the base version missing at head.
- **R10**: An "Avoid:" word of `AGENTS.md`'s Domain words in added lines of a docs file (case-insensitive, whole word, outside code spans, links and the Domain words list) gets a `domain-word` finding, nit, high.
- **R11**: A blocking docs check finding skips the docs reviewer that round; the code reviewer still runs.

Docs reviewer:

- **R12**: At standard tier and above, one docs reviewer run per review gets the docs part of the diff, with the lenses of the loops among its files, and reads as context the docs a change answers to: ADRs, the decision log, the PRD a plan implements, `AGENTS.md`. Each loop's lens is a separate part of the prompt, so PRD-007 can run each as its own reviewer.
  - Strategy (ADRs, `ROADMAP.md`, `STRATEGY.md`): contradiction with accepted ADRs, decision log rows or the strategy; a superseding ADR that doesn't name what it replaces; a roadmap item resting on an undecided question without saying so.
  - Feature (PRDs, plans, `docs/design/**`, decision log edits): contradiction with ADRs, decisions or the parent PRD; untestable requirements or criteria; missing error paths and edge cases; a PRD requirement no plan chunk covers; an `Accept:` that can't fail before its chunk; chunks with no dependency path touching the same files; decisions at the wrong level.
  - Execution (other docs: `README.md`, `AGENTS.md`, `docs/HANDOVER.md`, `docs/documentation/`): statements the code contradicts (commands, flags, paths, the gate); a handover "Prove it" that can't pass.
- **R13**: Box-only changes and appended agent rows get no lens: the loop rule proves their shape, R8 covers order, `review-chunk` matches a chunk to its code, and the owner reads agent rows after merge.
- **R14**: Docs reviewer findings use the docs categories or `other`. `quote` is 1–3 lines of the changed doc (for a contradiction, its side; the other doc named in `body`). The failure scenario is what goes wrong when a later loop follows the doc as written: what gets built or decided wrong, or what can't be proved done (e.g. "a chunk for AC3 passes either reading, so the wrong rule ships"); unclear wording without such a consequence has none, so it never blocks (ADR-003 D3). Critical when following the doc builds the wrong thing or reverses an owner decision; major when a later loop can't finish or prove done; minor or nit otherwise. `preExisting` when the problem is in text the diff didn't add or change and the diff didn't make it wrong.

Routing and output:

- **R15**: On a mixed diff the code and docs reviewers are separate runs, with one verdict, one digest and one round count; a round blocks when either part blocks. Docs reviewer runs count toward the token caps.
- **R16**: Docs over `max_diff_bytes` go by loop priority (strategy, feature, execution), the rest listed; the digest and statuses show "docs: reviewed n/m files" instead of "docs: not reviewed"; partial docs coverage sets `needsHuman`. Docs check findings show like reviewer findings, marked with the name of the docs check.

Evals:

- **R17**: Docs eval cases exist for PRD-006: confirmed problems from this repo's history (amendments and replaced decisions showing what a merged doc got wrong, e.g. PRD-001's 2026-11-28 amendment), seeded defects of each docs category, and clean docs diffs. Until PRD-006 lands they run as opt-in live tests (`SPIRAL_LIVE=1`); every docs lens or model change is scored on them before it is kept.

Formats:

- **R18**: Docs checks target the formats of the common documentation (plan and PRD templates, update policies, `AGENTS.md` Domain words). Each has a stable name, and `.spiral-review.toml` can switch any of them off by name; that file is a sensitive path, so the PR switching one off is high-risk.
- **R19**: Every docs check, built in or plugged in later, implements one interface: a stable name; as input the changed docs files with their base and head text, the repo's file list and `AGENTS.md`; as output findings. A plugged-in check is one more implementation of it.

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
- A repo without `AGENTS.md` Domain words, without the docs layout, or with PRDs in the old template (no IDs): those checks find nothing.
- Merged plans older than their template's current sections: R7's section check applies only to added plans.
- A repo keeping living plans in `docs/plans/`, or another plan format there: R5 and R7 report on its edits until it switches them off (R18).
- The docs reviewer quoting another doc: not cited, so not blocking (ADR-003 D2).

## Acceptance Criteria

- **AC1** (R3): Given an added plan with "None." under Open Questions, no sensitive paths and a clear review, when classified and reviewed, then `needsHuman` is false.
- **AC2** (R3): Given the same plan with an open question, when classified, then `needsHuman` is true with a reason naming Open Questions.
- **AC3** (R3): Given an added plan listing `.github/workflows/ci.yml` in Files to Modify, when classified, then `needsHuman` is true with a sensitive-path reason.
- **AC4** (R3): Given an added plan whose docs review reports a decision, when reviewed, then `needsHuman` is true.
- **AC5** (R1, R2, R4): Given a new PRD, a merged plan with only a new `## Amendments` section, a `docs/design/` change, or a box-only plan change, when classified, then `needsHuman` is true for the first three and follows the execution rules for the last.
- **AC6** (R5): Given a merged PRD with a line above `## Amendments` changed, or a merged ADR with its Decision changed, when reviewed, then a blocking `immutable-doc` finding quotes that line; given only a new Amendments section or an ADR status change, none.
- **AC7** (R6): Given an added doc linking `../adr/ADR-999_x.md` or `#no-such-heading`, when reviewed, then a blocking `broken-link` finding each.
- **AC8** (R6): Given a diff deleting a doc another doc links to, when reviewed, then a blocking `broken-link` finding on the linking doc.
- **AC9** (R7, R11): Given an added plan with a chunk lacking `Accept:`, a `Depends: C99`, a cycle, or no Testing Strategy, when reviewed, then a blocking `doc-format` finding each and no docs reviewer run that round.
- **AC10** (R8): Given a box-only plan change checking C03 while its dependency C02 is unchecked, when reviewed, then a blocking `doc-format` finding and loop execution.
- **AC11** (R9): Given an added PRD with a duplicate `R2`, an AC citing `R9` that doesn't exist, or an `R3` no AC cites, when reviewed, then a blocking `doc-format` finding each; given a merged PRD whose amendment drops `AC4`, one too.
- **AC12** (R10): Given added doc text using an avoided domain word, when reviewed, then a non-blocking `domain-word` finding; in a code span, none.
- **AC13** (R12, R14, INV1): Given a mixed diff, when reviewed, then the code reviewer gets no docs, the docs reviewer gets no code, and its prompt holds the lens of each loop among the docs files.
- **AC14** (R15, R16): Given a mixed diff, when reviewed, then one verdict and one digest show code and docs coverage, and a blocking docs finding blocks the round.
- **AC15** (R12, R13): Given an execution-only docs diff (e.g. `README.md`), or a box-only plan change, when reviewed, then docs checks run and no docs reviewer runs.
- **AC16** (INV2, INV4): Given a plan PR labelled `needs-human` whose next push clears every cause, when `pr` runs, then the label stays; given an unset reviewer model, docs are not clear and `needsHuman` is true.
- **AC17** (R14, R17): Given the seeded docs eval cases, when reviewed live by the configured model, then every seeded blocking defect gets a blocking finding of its category, and no clean case gets a blocking finding.
- **AC18** (INV3): Given the same diff twice, when docs checks run, then they give the same findings, offline.
- **AC19** (R16): Owner check: on this repo, the first docs PR after Docs review ships, opened with `spiral-review pr --create`, shows docs coverage in the digest.
- **AC20** (R18): Given `.spiral-review.toml` switching off the immutable-doc check at base, when a merged plan is edited, then no `immutable-doc` finding; given the switch added in the same diff, then the tier is high-risk.
- **AC21** (R16, R19): Given a docs check finding, when reviewed, then the digest names the check that reported it.

## Open Questions

- **OQ2**: AC17's Done bar (every seeded defect found, no blocking finding on clean cases) is strict for one LLM run; with a merged plan now dispatching `execute-plan`, a missed problem runs unattended. — Recommended: keep it, with a small set (one case per docs category, three clean); the alternative is a recall threshold you set; changes: AC17, R17.
- **OQ3**: Docs categories and the docs meaning of `quote` and failure scenario extend ADR-003 D1 and D3 without changing them (the enum stays fixed, fields and blocking rule are the same). — Recommended: a decision log row extending ADR-003, as the 2026-11-03 row extended D6; no new ADR; changes: nothing here, one row at merge.
- **OQ4**: Which docs checks block. — Recommended: R5–R9 block (deterministic, cheap to fix, dismissible); R10 never does, since words like "issue", "comment" and "check" are common English; alternatively drop R10 until `stats` shows it pays; changes: R10, AC12.
- **OQ5**: A blocking docs check finding skips the docs reviewer that round (R11). — Recommended: yes, saves a run on docs about to change, at the cost of one more round when both would find something; changes: R11, AC9.
- **OQ6**: Disjoint files of parallel chunks is deterministic only if chunks name their files. — Recommended: the feature lens checks it now (R12); propose a `Files:` line per chunk in the agentfiles plan template, then add it to R7; changes: R7, R12.
- **OQ7**: `AGENTS.md` lists "checks" as a word to avoid for gates. — Recommended: add `docs check` to its Domain words with this PRD's meaning; changes: `AGENTS.md` at merge.
