# 003: MVP local path

## Overview

Build the local part of the MVP as one slice, so spiral-review reviews its own PRs as early as possible: gates, change classifier, standard `review`, token caps, `pr` and `pr --create`, `dismiss`. The owner chose one plan for the slice over a PRD per piece, since PRD-001 and the ADRs already define most of it. After it, a coding agent on this repo runs `spiral-review pr --create` when its branch is done: blocking findings come back to it, and the PR opens with a digest, the `needs-human` label when due and two commit statuses. There is no per-turn review ([decision log](../decisions.md), 2026-11-28).

## References

- [ROADMAP](../ROADMAP.md): north star, R1–R10, Planned work items marked MVP.
- [PRD-001](../prd/001_review-classification.md), MVP scope, with its Amendments of 2026-11-28.
- [ADR-001](../adr/ADR-001_general-design.md) D5–D7; [ADR-003](../adr/ADR-003_findings-and-review-policy.md) D1–D6.
- [Decision log](../decisions.md): risk tiers, risk tiers by kind and loop, digest, large diffs, docs paths, and the rows of 2026-11-28 (token caps, round guards, review point, box-only plan changes).
- [Plan 001](001_opencode-adapter.md) (reviewer adapter, usage), [plan 002](002_configuration.md) (config).

## Prerequisites

| Prerequisite                                                          | Status | Notes                                    |
| --------------------------------------------------------------------- | ------ | ---------------------------------------- |
| PR #24 merged (roadmap Limits item, R6 token caps, PRD-001 amendment) | Done   | C04, C06 and C13 implement text it added |
| OpenCode reviewer adapter, findings core, configuration               | Done   | Plans 001 and 002                        |

## Breaking Changes

- [x] **No breaking changes**: the CLI commands exist only as stubs, and the library API only gains exports.

## Scope

### In Scope

- Deterministic gates from config.
- Change classifier: kind, loop, tier, `needsHuman`, reasons, config source (PRD-001 MVP scope and amendment; AC1–AC3b, AC7b–AC8b).
- `review`, standard tier: one reviewer, one round; docs are routed away from the code reviewer and reported "docs: not reviewed".
- Limits: token cap per review and per branch; reviewer steps and timeout from config.
- `dismiss`; `pr` and `pr --create`.
- This repo set up to use it (C19).

### Out of Scope

- Per-turn review (Stop hook): out of the MVP ([decision log](../decisions.md), 2026-11-28; ROADMAP, Later). The `hook` stub stays as it is.
- `execute-plan` running `spiral-review pr --create` per chunk: a change to agentfiles. Until then its chunk PRs get no spiral-review.
- Docs review (PRD-002), GitHub Action (PRD-004), user-level config and `init` with its ship procedure and `gh pr create` guard: next plans.
- Escalators (an `escalators` key stays a `ConfigError`), gauntlet, budget ledger, `stats`, merge policy.
- A PR round count shared across machines (PRD-004): rounds are counted in local state.

## Technical Approach

Everything is core library code behind small interfaces (ADR-001 D7); `src/commands/` holds one thin wrapper per CLI command, which `src/cli.ts` registers. Commands take their collaborators (reviewer, `git`, `gh`, clock) as arguments, so tests use fakes and no test needs OpenCode or GitHub.

One function, `runReview`, is the path every command shares:

1. Take the diff: the branch's committed changes against its merge base. Uncommitted changes are left out, and the command says so in one line.
2. When the diff hash and config are unchanged, reuse the saved result: no gate or reviewer run (R8).
3. Run the gates; the first failing one ends the review as blocking, with the tail of its output and no reviewer run.
4. Classify. A trivial diff gets no reviewer run. Docs paths never reach the code reviewer.
5. Select the reviewer's diff (ADR-003 D6), check the token caps, run the reviewer, resolve findings.
6. Save the result under `.spiral-review/`, then apply the branch's dismissals and compute the verdict (`clear`, `blocking`, `error`) and `needsHuman`. Dismissals apply on every run, a reused result included.

Any failure of spiral-review itself ends as verdict `error` with one line, never as a block (R7).

### Key Decisions

| Decision                   | Chosen Option                                                                                                                                                                                                    | Rationale                                                                 |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Classification             | Kind, loop, tier, `needsHuman` by deterministic rules, each fired rule recorded                                                                                                                                  | PRD-001 and its amendment; decision log, risk tiers                       |
| Plans in the MVP           | An added plan and any other change to a merged plan set `needsHuman`; a change that only checks boxes in a plan or in `ROADMAP.md` is execution loop and does not                                                | PRD-001 amendment; decision log, 2026-11-28 (box-only plan changes)       |
| Docs                       | Left out of the reviewer's diff, own coverage line, "docs: not reviewed"                                                                                                                                         | PRD-001 Routing; decision log, docs paths                                 |
| High-risk in the MVP       | Standard review plus `needsHuman`                                                                                                                                                                                | Roadmap, MVP milestone                                                    |
| Blocking, IDs, dismiss     | As built in `src/core/findings.ts`; dismissals per branch                                                                                                                                                        | ADR-003 D2, D3, D5                                                        |
| Review point               | `review` and `pr --create` on the committed branch diff; no per-turn review                                                                                                                                      | Owner, 2026-11-28                                                         |
| Dismissals and the cache   | A saved result holds the resolved findings before dismissals; dismissals apply on every run                                                                                                                      | Plan's choice: a dismissal must clear an unchanged diff without a new run |
| Statuses and digest        | `spiral-review/classification` and `spiral-review/verdict` on the reviewed head SHA; one comment found by its marker                                                                                             | PRD-001 Interface; decision log, digest                                   |
| Label                      | `pr` adds `needs-human` when due and never removes it                                                                                                                                                            | Plan's choice: removing the owner gate is the owner's                     |
| Glob matching              | `path.matchesGlob` of Node 24                                                                                                                                                                                    | Plan's choice: no new dependency                                          |
| Reviewer model             | Read through `Config` only; unset, a review fails open with a one-line hint                                                                                                                                      | Plan's choice: the repo-level config question may move `[review]`         |
| State                      | JSON files under `.spiral-review/`, keyed by branch; the directory is added to the repo's `info/exclude`                                                                                                         | Plan's choice; R13                                                        |
| Base of a branch           | The remote's default branch, or `--base <ref>`                                                                                                                                                                   | Plan's choice                                                             |
| PR title and body          | `pr --create` passes `--title` and `--body-file` to `gh pr create`; the coding agent writes them                                                                                                                 | Plan's choice; the digest has no change summary (decision log)            |
| Tokens counted             | Every token the runner reports (input, output, reasoning, cache read and write)                                                                                                                                  | Plan's choice: subscriptions don't say how they weigh them                |
| Cap inside a run           | The adapter reads the session totals while it waits and interrupts over the cap                                                                                                                                  | Plan's choice: totals otherwise arrive only when an attempt ends          |
| Sensitive paths            | The decision log's list, plus `.spiral-review.toml`, the instructions file and agent config (`AGENTS.md`, `CLAUDE.md`, `REVIEW.md`, `.claude/**`, `.opencode/**`, `.codex/**`)                                   | PRD-001 Edge Cases; plan 002                                              |
| Token caps                 | Settled here, not in PRD-003: 1,000,000 tokens per review, 5,000,000 per branch, every reviewer run on the branch counted. Unmeasured backstops, tuned from the usage C19 records                                | Owner, 2026-11-28; PRD-003 keeps the budget ledger                        |
| A capped review            | Stops, says so in one line and in the digest; verdict `error` and `needsHuman`                                                                                                                                   | Roadmap, Limits; unreviewed is never clear (next rows)                    |
| A failing gate             | Blocks like a blocking finding: its output tail goes to the coding agent, it counts as a round, no reviewer run                                                                                                  | Owner, 2026-11-28                                                         |
| Round guards               | Our own count of blocking `pr --create` runs per branch, default 3. Below the cap a blocking run opens no PR; after `max_rounds` of them the next run opens the PR with the open findings and `needs-human` (R6) | Owner, 2026-11-28; decision log                                           |
| Failed-open review on `pr` | Verdict status `error` and `needs-human`                                                                                                                                                                         | Owner, 2026-11-28: unreviewed is never clear                              |
| Use here before `init`     | C19 commits `.spiral-review.toml` (gates `pnpm check`); the owner links the CLI and sets `review.model`                                                                                                          | Owner, 2026-11-28                                                         |

### Risks & Trade-offs

| Risk/Trade-off                                                                    | Impact | Mitigation                                                                |
| --------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------- |
| Reviewer quality can't be proved by tests                                         | High   | C19 puts it in daily use; reviewer evals are a later item                 |
| Bugs are found only when the branch is done, not while the agent writes them      | Medium | Accepted (decision log, 2026-11-28); per-turn review is in ROADMAP, Later |
| `execute-plan` chunk PRs get no spiral-review until agentfiles runs `pr --create` | Medium | `review-chunk` still reviews each chunk; agentfiles follow-up             |
| Gates before every review add minutes                                             | Low    | Gate timeout; unchanged-diff reuse                                        |
| An interrupted step's tokens are lost (plan 001)                                  | Low    | A capped review undercounts by one step                                   |
| Label and statuses posted with the user's `gh` token can be forged                | Medium | Accepted until the GitHub Action (PRD-001)                                |

## Implementation

### Files to Create

| File Path                                 | Purpose                                                                   | Chunk         |
| ----------------------------------------- | ------------------------------------------------------------------------- | ------------- |
| `src/core/git.ts`                         | Branch diff, changed files with status and counts, file text, hash, base  | C02           |
| `src/core/gates.ts`                       | Run gate commands in order, with a timeout                                | C03           |
| `src/core/loops.ts`                       | Kind and loop of a diff                                                   | C04           |
| `src/core/tiers.ts`                       | Risk-tier rules: sensitive paths, size, weakened tests, trivial           | C05           |
| `src/core/classify.ts`                    | The classification: kind and loop minimums, `needsHuman`, reasons, source | C06           |
| `src/core/state.ts`                       | Results, rounds, dismissals and usage under `.spiral-review/`             | C07           |
| `src/core/selection.ts`                   | The reviewer's diff and coverage                                          | C08           |
| `src/adapters/opencode/token-cap.test.ts` | The adapter stops over the cap                                            | C09           |
| `src/core/github.ts`                      | PR, comment, label and statuses through `gh`                              | C10           |
| `src/core/review.ts`                      | `runReview`                                                               | C11, C12, C13 |
| `src/core/review-reuse.test.ts`           | Reused results, dismissals and decisions                                  | C12           |
| `src/core/limits.ts`                      | Token caps per review and per branch                                      | C13           |
| `src/core/digest.ts`                      | Digest Markdown                                                           | C14           |
| `src/commands/review.ts`                  | `review`                                                                  | C15           |
| `src/commands/dismiss.ts`                 | `dismiss`                                                                 | C16           |
| `src/commands/pr.ts`                      | `pr`, then `pr --create`                                                  | C17, C18      |
| `src/commands/pr-create.test.ts`          | `pr --create`                                                             | C18           |
| `.spiral-review.toml`                     | This repo's gates                                                         | C19           |

Each new module has its test file beside it.

### Files to Modify

| File Path                                                   | Why                        | Chunk   |
| ----------------------------------------------------------- | -------------------------- | ------- |
| `src/core/config.ts`, `src/core/config.test.ts`             | New settings               | C01     |
| `src/core/reviewer.ts`, `src/adapters/opencode/reviewer.ts` | Token cap on a run         | C09     |
| `src/index.ts`                                              | Exports                    | C12     |
| `src/cli.ts`, `src/cli.test.ts`                             | Register the commands      | C15–C18 |
| `docs/HANDOVER.md`                                          | How to use it on this repo | C19     |

### Configuration Changes

Added to `.spiral-review.toml`:

```toml
gate_timeout_ms = 300000        # per gate command

[review]
max_rounds = 3                  # blocking `pr --create` runs per branch before the PR opens anyway
max_steps = 20                  # model calls per reviewer run (today's adapter default)
timeout_ms = 600000             # per reviewer run (today's adapter default)
max_tokens = 1000000            # per review
max_branch_tokens = 5000000     # all reviews of a branch

[tiers]
docs = ["handbook/**"]          # added to the default docs globs
loops.strategy = []             # added to the defaults of PRD-001
loops.feature = []
```

## Testing Strategy

Unit tests per module with fakes: a temporary git repo for diffs; a fake `Reviewer` for `runReview`; a fake `gh` for `pr`. Each chunk's `Proves:` line is the minimum its tests cover, one test or more per item; tests of a PRD-001 acceptance criterion carry its number in the test name. Command tests run the registered command and assert stdout, exit code and saved state. Nothing in the gate calls OpenCode or GitHub; the live path is the owner's check in C19.

## Acceptance Criteria

- PRD-001 AC1, AC2, AC3, AC3b, AC7b, AC7c, AC7d, AC8, AC8b hold. AC3's "both reviews run" holds once PRD-002 lands; until then the code review runs and docs are "not reviewed" (AC7b).
- A `ROADMAP.md` or plan change that only checks boxes is execution; a decision log row with "Replaces:" is feature; `agent (questionable)` rows count as agent rows.
- A failing gate blocks without a reviewer run; a trivial diff gets none either.
- Only blocking findings reach the coding agent; a dismissed ID stops blocking and shows as rejected in the digest.
- An unchanged diff costs no reviewer run.
- A review over a token cap stops, says so in one line and in the digest, and sets `needs-human`.
- `pr --create` opens no PR on blocking findings below the round cap and exits non-zero; otherwise the PR has the digest, the label when due and both statuses on its head SHA.
- All tests passing.

## Open questions

None.

## Execution

Gate: `pnpm check && pnpm build`

- [x] C01 — `parseConfig` accepts the settings of Configuration Changes with their defaults and still rejects `escalators`
      Proves: each setting's default when absent; given values read back; an empty glob, a non-positive number and an `escalators` table are each a `ConfigError`.
      Accept: `pnpm build && node --input-type=module -e "import a from 'node:assert/strict';import {parseConfig as p,ConfigError as E} from './dist/index.js';const d=p('');a.deepEqual([d.gateTimeoutMs,d.review.maxRounds,d.review.maxSteps,d.review.timeoutMs,d.review.maxTokens,d.review.maxBranchTokens],[300000,3,20,600000,1000000,5000000]);const c=p('gate_timeout_ms=1\n[review]\nmax_tokens=2\n[tiers]\ndocs=[\'a/**\']\nloops.strategy=[\'s/**\']\nloops.feature=[\'b/**\']');a.deepEqual([c.gateTimeoutMs,c.review.maxTokens],[1,2]);a.ok(c.tiers.docs.includes('a/**')&&c.tiers.loops.strategy.includes('s/**')&&c.tiers.loops.feature.includes('b/**'));a.throws(()=>p('[[escalators]]\nname=\'x\'\ncommand=\'y\''),E)"`
- [x] C02 — The branch diff against its base comes back with its changed files, their text before and after, and a stable hash
      Proves: base is the remote's default branch or a given ref, diffed from the merge base to `HEAD`; uncommitted changes are left out and reported; each file has path, status (added, modified, deleted, renamed) and line counts; `a/`/`b/` prefixes whatever the user's git config; equal diffs hash equal, different ones differ.
      Accept: `pnpm vitest run src/core/git.test.ts`
- [x] C03 — Gate commands run in order, stop at the first failure and return its output tail; a timeout is a failure
      Proves: commands run through the shell in the repo root, in order; the first non-zero exit stops the rest and returns its command and output tail; a command over `gate_timeout_ms` is killed and fails; no gates pass.
      Accept: `pnpm vitest run src/core/gates.test.ts`
- [x] C04 — A diff's kind and loop follow PRD-001, its amendment and the decision log, decision log rows and box-only changes included
      Proves: kind docs, code or mixed from the default and configured docs globs; loop from the default and configured loop globs, highest wins; `docs/decisions.md` appending only `agent` or `agent (questionable)` rows is execution, while an edited or removed row, an owner row or a "Replaces:" row is feature, and a realigned table is no edit; a `ROADMAP.md` or plan change that only checks boxes is execution, any other plan change feature; each rule fired is a reason.
      Accept: `pnpm vitest run src/core/loops.test.ts`
      Depends: C01, C02
- [ ] C05 — A diff's risk tier follows the decision log's risk tier rules, docs lines left out of the size counts
      Proves: a sensitive path (the Key Decisions list plus `tiers.sensitive`) is high-risk; more than `max_lines` lines or `max_files` files, not counting tests, lockfiles, skipped or docs paths, is high-risk (AC3b's 600 docs lines are not); a deleted or net-shrunk test file or a new `.skip(`/`.only(` is high-risk; a docs-only or whitespace-only diff is trivial; else standard; each rule fired is a reason.
      Accept: `pnpm vitest run src/core/tiers.test.ts`
      Depends: C04
- [ ] C06 — A diff's classification (kind, loop, tier, `needsHuman`, reasons, config source) follows PRD-001 and its amendment
      Proves: PRD-001 AC1, AC2, AC3 (classification), AC3b, AC7c, AC7d; the minimum tiers of the kind and loop table; `needsHuman` for high-risk, strategy, PRDs, an added plan, a non-box change to a merged PRD, plan or ADR and other feature-loop docs, and not for a box-only plan or `ROADMAP.md` change; `configSource` names `.spiral-review.toml` or the built-in defaults.
      Accept: `pnpm vitest run src/core/classify.test.ts`
      Depends: C05
- [x] C07 — Results by diff hash, rounds, dismissals and usage are saved and read back per branch under `.spiral-review/`, which is git-excluded
      Proves: each kind of state reads back what was saved, per branch, with `/` in branch names; `.spiral-review/` is added once to the repo's `info/exclude`, from a linked worktree too, never to `.gitignore`; an unreadable state file reads as empty.
      Accept: `pnpm vitest run src/core/state.test.ts`
- [ ] C08 — The reviewer's diff leaves out docs, lockfiles and skipped paths, fits `max_diff_bytes` by priority and reports coverage
      Proves: docs, lockfiles, generated and skipped paths are left out and listed by name (AC7b: no docs reach the reviewer); a diff within `max_diff_bytes` goes whole; over it, whole-file diffs by priority (sensitive, source, tests) up to the limit, the rest listed; code coverage "reviewed n/m files"; docs coverage counted apart, never partial coverage.
      Accept: `pnpm vitest run src/core/selection.test.ts`
      Depends: C05
- [ ] C09 — An OpenCode reviewer run stops when its tokens exceed the cap it was given
      Proves: a review request takes an optional token cap; over it, counting every token kind of the session totals, the run is interrupted with a `ReviewerError` of its own kind carrying the usage; without a cap nothing changes.
      Accept: `pnpm vitest run src/adapters/opencode/token-cap.test.ts`
- [x] C10 — `gh` finds a branch's PR, creates one, keeps one digest comment, adds the label and posts commit statuses
      Proves: through an injected `gh` runner: the open PR of a branch, or none; `gh pr create` with title, body file and base; the comment carrying `<!-- spiral-review:digest v1 -->` created once, then edited in place; the `needs-human` label added; a status with context, state, description and target URL on a given SHA; a `gh` failure is one error line.
      Accept: `pnpm vitest run src/core/github.test.ts`
- [ ] C11 — `runReview` gives a branch diff a verdict: gates first, no reviewer run for a trivial diff, the reviewer for the rest, and fails open
      Proves: a failing gate is verdict blocking with its tail and no reviewer run; a trivial diff runs no reviewer and is clear; a standard diff runs the reviewer once on the selected diff with the instructions file and is blocking only on blocking findings (ADR-003 D3); `review.model` unset, a reviewer error or any thrown error is verdict `error` with one line.
      Accept: `pnpm vitest run src/core/review.test.ts`
      Depends: C03, C06, C08
- [ ] C12 — `runReview` reuses saved results and applies dismissals and decisions on every run
      Proves: an unchanged diff and config runs no gate and no reviewer (R8); a changed config does; a dismissed ID stops blocking on the next run, a reused result included, and is kept as rejected with its reason; reviewer decisions set `needsHuman`.
      Accept: `pnpm vitest run src/core/review-reuse.test.ts`
      Depends: C07, C11
- [ ] C13 — A review stops at the token cap per review or per branch, says so and sets `needsHuman`
      Proves: every run's usage, failed runs included, adds to the branch total; a branch at `max_branch_tokens` gets no reviewer run; a run is capped at the lesser of `max_tokens` and what the branch has left; a capped review is verdict `error`, `needsHuman`, one line naming the cap.
      Accept: `pnpm vitest run src/core/limits.test.ts`
      Depends: C09, C12
- [ ] C14 — The digest renders a review result in the decision log's format, with kind and loop on its first line
      Proves: the marker; a first line with open count, tier, kind, loop, `needs-human`, coverage and commit; open findings, decisions, rejected findings with reasons, classification reasons with the config source, gates; non-blocking findings collapsed, nits past `nit_cap` only counted; "docs: not reviewed" when docs changed (AC7b); a capped or failed-open review said so; reviewer text escaped so it can't break the Markdown.
      Accept: `pnpm vitest run src/core/digest.test.ts`
      Depends: C13
- [ ] C15 — `spiral-review review` prints one status line or the blocking findings, `--json` for machines, and exits non-zero on blocking
      Proves: the branch against `--base` or the remote's default branch; one status line when not blocking; when blocking, each finding's ID, place, title and failure scenario, and how to verify, fix or `dismiss` it; `--json` prints the result; exit 1 on blocking, 0 on clear and on `error` (R7); the result saved under `.spiral-review/`.
      Accept: `pnpm vitest run src/commands/review.test.ts`
      Depends: C13
- [ ] C16 — `spiral-review dismiss <id> "<reason>"` makes that finding stop blocking on the branch
      Proves: the dismissal saved for the current branch; an empty reason is an error with a non-zero exit; the next `review` of the unchanged diff runs no reviewer and doesn't block on that ID.
      Accept: `pnpm vitest run src/commands/dismiss.test.ts`
      Depends: C15
- [ ] C17 — `spiral-review pr` updates the digest comment, the `needs-human` label and both commit statuses on an open PR
      Proves: PRD-001 AC8, AC8b; the verdict status `pending` first, then `success`, `failure` or `error`; the classification status `success` described like `docs · feature · standard · needs-human`; the verdict description with open, dismissed and coverage, its target the digest; one digest comment across runs; partial code coverage and a failed-open review set `needs-human`; the label added when due, never removed; a local `HEAD` other than the PR's head SHA, or no PR, posts nothing and exits non-zero with one line.
      Accept: `pnpm vitest run src/commands/pr.test.ts`
      Depends: C10, C14, C16
- [ ] C18 — `spiral-review pr --create` opens the PR only when the review is clear or the round cap is reached
      Proves: below the cap a blocking run, a failing gate included, pushes nothing, opens no PR, prints the findings, counts a round and exits 1; after `max_rounds` blocking runs the next opens the PR with the open findings, `needs-human` and verdict `failure`; a clear run pushes and runs `gh pr create` with `--title`, `--body-file` and the base, then does what `pr` does; a failed-open review opens it with verdict `error` and `needs-human`; with a PR already open it does what `pr` does.
      Accept: `pnpm vitest run src/commands/pr-create.test.ts`
      Depends: C17
- [ ] C19 — This repo runs its gates and reviews through spiral-review
      Proves: `.spiral-review.toml` with gates `pnpm check`; the handover says how to use it here (link the CLI, set `review.model`, run `pr --create`).
      Accept: `pnpm build && node -e "import('./dist/index.js').then(m=>m.loadConfig('.')).then(c=>process.exit(c.config.gates.length?0:1))"`
      Owner check: link the CLI, set `review.model`, plant a bug on a branch and see `spiral-review pr --create` refuse with its finding; fix it and see the PR open with the digest, the label when due and both statuses.
      Depends: C18
