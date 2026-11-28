# 003: MVP local path

## Overview

Build the local part of the MVP as one slice, so spiral-review reviews its own PRs as early as possible: gates, change classifier, standard `review`, token caps, the Claude Code Stop hook, `pr` and `pr --create`, `dismiss`. The owner chose one plan for the slice over a PRD per piece, since PRD-001 and the ADRs already define most of it. After it, a coding agent on this repo gets blocking findings each turn and opens PRs with a digest, the `needs-human` label and two commit statuses.

## References

- [ROADMAP](../ROADMAP.md): north star, R1–R10, Planned work items marked MVP.
- [PRD-001](../prd/001_review-classification.md), MVP scope, with its Amendments of 2026-11-28 (PR #24).
- [ADR-001](../adr/ADR-001_general-design.md) D3–D7; [ADR-003](../adr/ADR-003_findings-and-review-policy.md) D1–D6.
- [Decision log](../decisions.md): risk tiers, risk tiers by kind and loop, digest, hook invocation, large diffs, docs paths.
- [Plan 001](001_opencode-adapter.md) (reviewer adapter, usage), [plan 002](002_configuration.md) (config).
- Claude Code [hooks reference](https://code.claude.com/docs/en/hooks.md), Stop hook.

## Prerequisites

| Prerequisite                                                          | Status | Notes                                                |
| --------------------------------------------------------------------- | ------ | ---------------------------------------------------- |
| PR #24 merged (roadmap Limits item, R6 token caps, PRD-001 amendment) | Open   | C04, C05 and C09 implement text that only it carries |
| OpenCode reviewer adapter, findings core, configuration               | Done   | Plans 001 and 002                                    |

## Breaking Changes

- [x] **No breaking changes**: the CLI commands exist only as stubs, and the library API only gains exports.

## Scope

### In Scope

- Deterministic gates from config.
- Change classifier: kind, loop, tier, `needsHuman`, reasons, config source (PRD-001 MVP scope and amendment; AC1–AC3b, AC7b–AC8b).
- `review`, standard tier: one reviewer, one round; docs are routed away from the code reviewer and reported "docs: not reviewed".
- Limits: token cap per review and per branch; reviewer steps and timeout from config.
- `hook` for the Claude Code Stop hook; `dismiss`; `pr` and `pr --create`.
- This repo set up to use it (C16).

### Out of Scope

- Docs review (PRD-002), GitHub Action (PRD-004), user-level config and `init` with its ship procedure and `gh pr create` guard: next plans. Until `init`, the hook is wired by hand (C16).
- Escalators (an `escalators` key stays a `ConfigError`), gauntlet, budget ledger, `stats`, merge policy.
- A PR round count shared across machines (PRD-004): rounds are counted in local state.

## Technical Approach

Everything is core library code behind small interfaces (ADR-001 D7); `src/commands/` holds one thin wrapper per CLI command, which `src/cli.ts` registers. Commands take their collaborators (reviewer, `git`, `gh`, clock) as arguments, so tests use fakes and no test needs OpenCode or GitHub.

One function, `runReview`, is the path every command shares:

1. Take the diff: uncommitted changes with untracked files (`hook`), or the branch against its merge base (`review`, `pr`).
2. Return the saved result when the diff hash and config are unchanged (R8).
3. Run the gates; the first failing one ends the review as blocking, with the tail of its output and no reviewer run.
4. Classify. A trivial diff gets no reviewer run. Docs paths never reach the code reviewer.
5. Select the reviewer's diff (ADR-003 D6), check the token caps, run the reviewer, resolve findings, apply dismissals, compute the verdict (`clear`, `blocking`, `error`).
6. Save the result under `.spiral-review/`.

Any failure of spiral-review itself ends as verdict `error` with one line, never as a block (R7).

### Key Decisions

| Decision                   | Chosen Option                                                                                                                                                                                                         | Rationale                                                         |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Classification             | Kind, loop, tier, `needsHuman` by deterministic rules, each fired rule recorded                                                                                                                                       | PRD-001 and its amendment; decision log, risk tiers               |
| Plans in the MVP           | Every added plan sets `needsHuman`; a change that only checks boxes in a plan or in `ROADMAP.md` does not                                                                                                             | PRD-001 amendment: plan risk rules wait for PRD-002               |
| Docs                       | Left out of the reviewer's diff, own coverage line, "docs: not reviewed"                                                                                                                                              | PRD-001 Routing; decision log, docs paths                         |
| High-risk in the MVP       | Standard review plus `needsHuman`                                                                                                                                                                                     | Roadmap, MVP milestone                                            |
| Blocking, IDs, dismiss     | As built in `src/core/findings.ts`; dismissals per branch                                                                                                                                                             | ADR-003 D2, D3, D5                                                |
| Hook                       | Reviews the uncommitted diff; sends only blocking findings; asks the coding agent to verify each, fix it or `dismiss` it; never posts to GitHub                                                                       | ADR-001 D3, D4; ADR-003 D3                                        |
| Statuses and digest        | `spiral-review/classification` and `spiral-review/verdict` on the reviewed head SHA; one comment found by its marker                                                                                                  | PRD-001 Interface; decision log, digest                           |
| Glob matching              | `path.matchesGlob` of Node 24                                                                                                                                                                                         | Plan's choice: no new dependency                                  |
| Reviewer model             | Read through `Config` only                                                                                                                                                                                            | Plan's choice: the repo-level config question may move `[review]` |
| State                      | JSON files under `.spiral-review/`, keyed by branch and by session; the directory is added to `.git/info/exclude`                                                                                                     | Plan's choice; R13                                                |
| Base of a branch           | The remote's default branch, or `--base <ref>`                                                                                                                                                                        | Plan's choice                                                     |
| PR title and body          | `pr --create` passes `--title` and `--body-file` to `gh pr create`; the coding agent writes them                                                                                                                      | Plan's choice; the digest has no change summary (decision log)    |
| Tokens counted             | Every token the runner reports (input, output, reasoning, cache read and write)                                                                                                                                       | Plan's choice: subscriptions don't say how they weigh them        |
| Cap inside a run           | The adapter reads the session totals while it waits and interrupts over the cap                                                                                                                                       | Plan's choice: totals otherwise arrive only when an attempt ends  |
| Sensitive paths            | The decision log's list, plus `.spiral-review.toml`, the instructions file and agent config (`AGENTS.md`, `CLAUDE.md`, `REVIEW.md`, `.claude/**`, `.opencode/**`, `.codex/**`)                                        | PRD-001 Edge Cases; plan 002                                      |
| Token caps                 | Settled here, not in PRD-003: 1,000,000 tokens per review, 5,000,000 per branch, every reviewer run on the branch counted, hook included. Unmeasured backstops, tuned from the usage C16 records                      | Owner, 2026-11-28; PRD-003 keeps the budget ledger                |
| A failing gate             | Blocks like a blocking finding: its output tail goes to the coding agent, it counts as a round, no reviewer run                                                                                                       | Owner, 2026-11-28                                                 |
| Round guards               | Our own count, per session in `hook` and per branch in `pr --create`, default 3; `stop_hook_active` is ignored. At the cap the turn ends with one line, or the PR opens with the open findings and `needs-human` (R6) | Owner, 2026-11-28; decision log                                   |
| Failed-open review on `pr` | Verdict status `error` and `needs-human`                                                                                                                                                                              | Owner, 2026-11-28: unreviewed is never clear                      |
| Use here before `init`     | C16 commits `.spiral-review.toml` (gates `pnpm check`) and a Stop hook in `.claude/settings.json` running `spiral-review hook`; the owner links the CLI and sets `review.model`                                       | Owner, 2026-11-28                                                 |

### Risks & Trade-offs

| Risk/Trade-off                                                               | Impact | Mitigation                                                            |
| ---------------------------------------------------------------------------- | ------ | --------------------------------------------------------------------- |
| Reviewer quality can't be proved by tests                                    | High   | C16 puts it in daily use; reviewer evals are a later item             |
| Gates on every turn slow the turn (R4)                                       | Medium | Gate timeout; unchanged-diff skip                                     |
| The one status line (R3): whether Stop shows `systemMessage` is undocumented | Low    | C13 emits it; the owner checks in C16; a silent pass is still correct |
| Claude Code ends a turn after 8 stop-hook blocks in a row                    | Low    | The round cap is lower                                                |
| An interrupted step's tokens are lost (plan 001)                             | Low    | A capped review undercounts by one step                               |
| Label and statuses posted with the user's `gh` token can be forged           | Medium | Accepted until the GitHub Action (PRD-001)                            |

## Implementation

### Files to Create

| File Path                                 | Purpose                                                              | Chunk    |
| ----------------------------------------- | -------------------------------------------------------------------- | -------- |
| `src/core/git.ts`                         | Diffs, changed files with status and counts, diff hash, branch, base | C02      |
| `src/core/gates.ts`                       | Run gate commands in order, with a timeout                           | C03      |
| `src/core/loops.ts`                       | Kind and loop of a diff                                              | C04      |
| `src/core/classify.ts`                    | Tier, `needsHuman`, reasons; the classification                      | C05      |
| `src/core/state.ts`                       | Results, rounds, dismissals and usage under `.spiral-review/`        | C06      |
| `src/core/selection.ts`                   | The reviewer's diff and coverage                                     | C07      |
| `src/core/review.ts`                      | `runReview`                                                          | C08, C09 |
| `src/core/limits.ts`                      | Token caps                                                           | C09      |
| `src/adapters/opencode/token-cap.test.ts` | The adapter stops over the cap                                       | C09      |
| `src/core/digest.ts`                      | Digest Markdown                                                      | C10      |
| `src/commands/review.ts`                  | `review`                                                             | C11      |
| `src/commands/dismiss.ts`                 | `dismiss`                                                            | C12      |
| `src/commands/hook.ts`                    | `hook`                                                               | C13      |
| `src/core/github.ts`                      | PR, comment, label and statuses through `gh`                         | C14      |
| `src/commands/pr.ts`                      | `pr`, then `pr --create`                                             | C14, C15 |
| `src/commands/pr-create.test.ts`          | `pr --create`                                                        | C15      |
| `.spiral-review.toml`                     | This repo's gates                                                    | C16      |
| `.claude/settings.json`                   | This repo's Stop hook                                                | C16      |

Each new module has its test file beside it.

### Files to Modify

| File Path                                                   | Why                        | Chunk   |
| ----------------------------------------------------------- | -------------------------- | ------- |
| `src/core/config.ts`, `src/core/config.test.ts`             | New settings               | C01     |
| `src/index.ts`                                              | Exports                    | C08     |
| `src/core/reviewer.ts`, `src/adapters/opencode/reviewer.ts` | Token cap on a run         | C09     |
| `src/cli.ts`, `src/cli.test.ts`                             | Register the commands      | C11–C15 |
| `docs/HANDOVER.md`                                          | How to use it on this repo | C16     |

### Configuration Changes

Added to `.spiral-review.toml`:

```toml
gate_timeout_ms = 300000        # per gate command

[review]
max_rounds = 3                  # blocking rounds per session (hook) and per branch (pr --create)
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

Unit tests per module with fakes: a temporary git repo for diffs; a fake `Reviewer` for `runReview`; a fake `gh` for `pr`. The classifier tests carry PRD-001's acceptance criteria by number. Command tests run the registered command and assert stdout, exit code and saved state. Nothing in the gate calls OpenCode or GitHub; the live path is the owner's check in C16.

## Acceptance Criteria

- PRD-001 AC1, AC2, AC3, AC3b, AC7b, AC7c, AC7d, AC8, AC8b hold.
- A `ROADMAP.md` change that only checks a box is execution; a decision log row with "Replaces:" is feature; `agent (questionable)` rows count as agent rows.
- A failing gate blocks without a reviewer run; a trivial diff gets none either.
- Only blocking findings reach the coding agent; a dismissed ID stops blocking and shows as rejected in the digest.
- An unchanged diff costs no reviewer run.
- A review over a token cap stops, says so in one line and in the digest, and sets `needs-human`.
- `hook` blocks with `{"decision":"block","reason":…}`, stops blocking at the round cap, and exits 0 on every failure of its own.
- `pr --create` opens no PR on blocking findings below the round cap and exits non-zero; otherwise the PR has the digest, the label when due and both statuses on its head SHA.
- All tests passing.

## Open questions

None.

## Execution

Gate: `pnpm check && pnpm build`

- [ ] C01 — `parseConfig` accepts the settings of Configuration Changes with their defaults and still rejects `escalators`
      Accept: `pnpm build && node -e "import('./dist/index.js').then(m=>m.parseConfig('gate_timeout_ms=1\n[review]\nmax_rounds=3\nmax_tokens=1\nmax_branch_tokens=1\n[tiers]\ndocs=[\'a/**\']\nloops.feature=[\'b/**\']'))"`
- [ ] C02 — The uncommitted diff (untracked files included) and the branch diff come back with their changed files and a stable hash
      Accept: `pnpm vitest run src/core/git.test.ts`
- [ ] C03 — Gate commands run in order, stop at the first failure and return its output tail; a timeout is a failure
      Accept: `pnpm vitest run src/core/gates.test.ts`
- [ ] C04 — A diff's kind and loop follow PRD-001 and its amendment, decision log rows and box-only changes included
      Accept: `pnpm vitest run src/core/loops.test.ts`
      Depends: C01, C02
- [ ] C05 — A diff's classification (tier, `needsHuman`, reasons, config source) follows the risk tier rows and PRD-001
      Accept: `pnpm vitest run src/core/classify.test.ts`
      Depends: C04
- [ ] C06 — Results by diff hash, rounds, dismissals and usage are saved and read back under `.spiral-review/`, which is git-excluded
      Accept: `pnpm vitest run src/core/state.test.ts`
- [ ] C07 — The reviewer's diff leaves out docs, lockfiles and skipped paths, fits `max_diff_bytes` by priority and reports coverage
      Accept: `pnpm vitest run src/core/selection.test.ts`
      Depends: C05
- [ ] C08 — `runReview` returns a classification, findings and a verdict for a diff, and fails open
      Accept: `pnpm vitest run src/core/review.test.ts`
      Depends: C03, C06, C07
- [ ] C09 — A review stops at the token cap per review or per branch and reports it
      Accept: `pnpm vitest run src/core/limits.test.ts && pnpm vitest run src/adapters/opencode/token-cap.test.ts`
      Depends: C08
- [ ] C10 — The digest renders a review result in the decision log's format, with kind and loop on its first line
      Accept: `pnpm vitest run src/core/digest.test.ts`
      Depends: C09
- [ ] C11 — `spiral-review review` prints one status line or the blocking findings, `--json` for machines, and exits non-zero on blocking
      Accept: `pnpm vitest run src/commands/review.test.ts`
      Depends: C09
- [ ] C12 — `spiral-review dismiss <id> "<reason>"` makes that finding stop blocking on the branch
      Accept: `pnpm vitest run src/commands/dismiss.test.ts`
      Depends: C11
- [ ] C13 — `spiral-review hook` blocks a Claude Code turn on blocking findings, up to the round cap, and never fails closed
      Accept: `pnpm vitest run src/commands/hook.test.ts`
      Depends: C12
- [ ] C14 — `spiral-review pr` updates the digest comment, the `needs-human` label and both commit statuses on an open PR
      Accept: `pnpm vitest run src/commands/pr.test.ts`
      Depends: C10, C13
- [ ] C15 — `spiral-review pr --create` opens the PR only when the review is clear or the round cap is reached
      Accept: `pnpm vitest run src/commands/pr-create.test.ts`
      Depends: C14
- [ ] C16 — This repo runs its gates and the Stop hook through spiral-review
      Accept: `pnpm build && node -e "import('./dist/index.js').then(m=>m.loadConfig('.')).then(c=>process.exit(c.config.gates.length?0:1))"`
      Owner check: link the CLI, set `review.model`, plant a bug in a Claude Code turn and see it blocked with one status line; run `spiral-review pr --create` on a branch and see the digest, label and statuses.
      Depends: C15
