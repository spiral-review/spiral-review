# Roadmap

## North star: developer experience

The target flow. Requirements below are binding for design; numbers and thresholds are decided separately.

```mermaid
flowchart LR
    S[init<br/>once per machine] --> C[Code with the agent]
    C -- "ship it" --> P[pr --create<br/>full review on branch diff]
    P -- blocking --> C
    P -- clear --> G[PR opened<br/>digest + label]
    G --> W[CI and watch<br/>each push reviewed]
    W -- blocking --> C
    W -- needs-human --> D[Owner decides<br/>approve / ask for changes]
    W -- otherwise --> M[Merges without the owner]
    D -- changes --> C
```

1. **Set up once.** `spiral-review init` checks prerequisites (OpenCode, `gh`, auth) and installs the coding-agent integration: the ship procedure and the `gh pr create` guard (R12). Works with defaults; repo config is optional (R13). Scriptable, so a personal setup tool or a cloud machine's setup script can run it (R14).
2. **Code.** You only talk to the agent. spiral-review doesn't review its turns (R4): work is reviewed once it is done, at ship. Under `execute-plan` each chunk is one branch, shipped by the orchestrator.
3. **Ship.** You tell the agent to ship (or type `/ship`); the installed ship procedure makes it run `spiral-review pr --create`. That reviews the whole branch against its base at the tier of the branch diff (gauntlet if high-risk).
   - Blocking findings: no PR is opened; the command prints them, saves them to `.spiral-review/`, exits non-zero. The agent fixes and reruns.
   - Clear, or round cap reached: pushes the branch, opens the PR, posts the digest, adds `needs-human` by R10. Unresolved findings are listed in the digest, never hidden.
4. **Watch.** The session that opened the PR watches it. Every push is reviewed again, in CI by the GitHub Action and locally by `spiral-review pr`: same digest comment, cached results when the diff is unchanged, findings returned to the session (R2), rounds counted across pushes (R6).
5. **Decide.** Only a `needs-human` PR waits for you (R10). You read one screen: what changed, tier, open findings, rejected findings with reasons, changes needing your decision. You approve or ask the agent for changes. Any other PR merges without you, once green.

### Requirements

- **R1 - No new habits:** day to day you use only the agent and the PR page; `pr --create` replaces `gh pr create`.
- **R2 - Findings never need a human relay:** they reach the coding agent through the integration or through command output it reads. Exception: only blocking findings are sent; the rest go to the digest (ADR-003 D3).
- **R3 - Quiet when fine:** a passing review is one status line.
- **R4 - Review finished work, not turns:** a branch is reviewed when its work is done (`pr --create`, `review`), never per turn: a turn is not a unit of work ([decision log](decisions.md), 2026-11-28).
- **R5 - Agent-runnable commands:** machine-readable output, non-zero exit on blocking findings, results saved under `.spiral-review/`, never committed (R13).
- **R6 - Bounded:** round caps end every review, on a PR counted across its pushes; token caps bound every review and every PR; after a cap, the decision moves to the human via the digest.
- **R7 - Never fail closed:** reviewer errors, timeouts and budget degradation are reported in one line and in the digest; work is never blocked by spiral-review failing.
- **R8 - No double spend:** results are cached by diff hash; re-running on an unchanged diff costs no quota.
- **R9 - One digest per PR,** updated in place.
- **R10 - `needs-human` is the owner-approval gate:** high-risk changes get the full review within budget without asking first. `needs-human` is set when the PR is a strategy PR or a PRD, is high-risk, changes an earlier loop's merged documents, lists changes needing a human decision, or has unresolved findings (R6); a plan sets it by risk ([PRD-001](prd/001_review-classification.md), Amendments). A PR without it needs no owner approval. A PR or push without a classification reads as unreviewed and is the owner's. spiral-review never merges: the repo's process does (the owner, the PR's session, or the opt-in merge policy, default off; see [Later](#later)).
- **R11 - Same flow on every coding agent** (Claude Code, OpenCode, Codex).
- **R12 - Agent behavior is installed, not instructed:** the user never writes prompts or rules to make the agent follow this flow. `init` installs, per coding agent:
  - **Ship procedure:** run `spiral-review pr --create`; on non-zero exit, read the findings, fix each or reject it with `spiral-review dismiss <id> "<reason>"`, rerun; when the PR opens, report link and tier.
  - **Guard:** a pre-tool hook blocks `gh pr create` (and equivalents) and points the agent to `spiral-review pr --create`. Deterministic: works even if the agent ignores the procedure.

  |                | Claude Code                | OpenCode                                                 | Codex                         |
  | -------------- | -------------------------- | -------------------------------------------------------- | ----------------------------- |
  | Packaging      | one plugin (skill + hooks) | one plugin (+ command)                                   | one plugin (skill + hooks)    |
  | Ship procedure | skill `ship`, also `/ship` | custom command or `AGENTS.md` (skill support unverified) | skill `ship`                  |
  | Guard          | `PreToolUse` hook          | `tool.execute.before`                                    | `PreToolUse` hook (Bash only) |

  The plugins only call the CLI; logic stays in the core (ADR-001 D7).

- **R13 - No trace in repos you don't own:** spiral-review works fully in a repo you only contribute to without writing anything it would commit: personal settings and per-repo settings live in user-level config, and `.spiral-review/` is excluded through `.git/info/exclude`, not `.gitignore`.
- **R14 - Scriptable setup:** `init` runs non-interactively (all answers as flags) and is idempotent, so an external setup tool or a fresh cloud machine can install the integration with one command.

## Planned work

The next priorities are Docs review → OpenCode plugin adapter for first local use → minimum reviewer evals → Gauntlet and consolidator. Prerequisites are called out below. This supersedes the December 13 sequencing in the [decision log](decisions.md). D-numbers refer to [ADR-001](adr/ADR-001_general-design.md).

- [x] **Scaffold** (D1, D7): strict TypeScript, npm package `spiral-review` exporting a programmatic API, thin CLI with stubs for `init`, `review`, `hook`, `pr`, `stats`; lint, tests and CI for this repo.
- [x] **OpenCode adapter** (D2): reviewer adapter interface; OpenCode 2.x via its HTTP API, read-only on a best-effort basis (only `read` and `glob`, `.env` and symlinks denied), findings as zod-validated JSON ([plan 001](plans/001_opencode-adapter.md)).
- [x] **MVP** · **Configuration** (D6): defaults < `~/.config/spiral-review` < `.spiral-review.toml` for structured settings (gate commands, nit cap, paths to skip); a per-repo instructions file, free text added to every reviewer prompt, like Anthropic's `REVIEW.md` ([source][anthropic-review]). MVP done without user-level config ([plan 002](plans/002_configuration.md)).
- [x] **MVP** · **Deterministic gates:** run the repo's lint, type check and tests before any LLM review; commands come from config.
- [x] **MVP** · **Change classifier** ([PRD-001](prd/001_review-classification.md)): kind (docs / code / mixed), loop (strategy / feature / execution) and tier (trivial / standard / high-risk) from the diff, plus `needs-human`; deterministic rules, each fired rule recorded. Thresholds: [decision log](decisions.md).
- [x] **MVP** · **`review`, standard tier:** one reviewer, one round, findings and verdict from the core ([ADR-003](adr/ADR-003_findings-and-review-policy.md)).
- [x] **MVP** · **Limits** (R6, plan 003): a token cap per review and per PR, enforced from the usage every reviewer run returns; reviewer steps and timeouts from config. At a cap the review stops, says so in one line and in the digest, and sets `needs-human`, like partial coverage (R7).
- [x] **MVP** · **`pr` and `pr --create`** (D5, north star 3–5): branch review, PR creation, digest comment updated in place, `needs-human` label, commit statuses `spiral-review/classification` and `spiral-review/verdict` (PRD-001), result cache; digest format in the [decision log](decisions.md).
- [x] **MVP** · **`dismiss`** (ADR-003 D5): `spiral-review dismiss <id> "<reason>"` records a rejection per branch; dismissed IDs stop blocking and show as rejected in the digest.

- [ ] **MVP** · **Docs review** (PRD-002): finish active [Plan 004](plans/004_docs-review.md); see the [handover](HANDOVER.md#active-chunk) for C02. Route docs and the docs part of mixed changes to docs review.
- [ ] **MVP** · **OpenCode plugin adapter** (R11, R12): ship procedure and `gh pr create` guard (`tool.execute.before`). For first local use, install the plugin manually and add minimal user-level config for the reviewer model. Ship a real PR on this repo through the plugin, with agentfiles' `watch-pr` handling the watch.
- [ ] **Minimum reviewer evals** (PRD-006): use a small, repeatable set of diffs with confirmed bugs and clean diffs. Record the standard reviewer's baseline for bugs caught and findings that would prompt harmful edits. Use the same cases to evaluate the Gauntlet and consolidator; expand the suite and add metrics later.
- [ ] **Gauntlet and consolidator** (PRD-007): lenses fan out in parallel, each with its own prompt and one model; a consolidator model merges and verifies findings and drops false positives. Lenses are configurable (D6): built-in ones overridden, custom ones added. Needs: the minimum reviewer evals. Use the existing OpenCode reviewer adapter; additional reviewer adapters can follow.

- [ ] **MVP** · **User-level config** (D6, R13): `~/.config/spiral-review/config.toml` for personal settings and per-repo entries for repos without a `.spiral-review.toml`. Needs: [repo-level config](#open-questions) decided, then an ADR superseding D6.
- [ ] **MVP** · **`init`** (north star 1, R12, R14): checks prerequisites (OpenCode, `gh`, auth, `spiral-review` on `PATH`), asks for the reviewer model (no built-in default) or takes it as a flag, writes it to user-level config, installs the coding-agent plugin (ship procedure, `gh pr create` guard). Needs: user-level config and the OpenCode plugin adapter.
- [ ] **MVP** · **GitHub Action** (north star 4, PRD-004): runs `spiral-review pr` in CI on every push of a PR; digest and commit statuses come from an identity the coding agent can't use. Needs: [subscription terms](#open-questions); an ADR superseding ADR-001 D5 (no CI at first; reviewer auth on the runner); the PR round count ([round guards](#open-questions)).
- [ ] **Fast-path check:** `pr` takes the PR's fast-path claim ([development process](documentation/development_process.md#fast-path)); the reviewer checks what the loop rule can't (no product behaviour change except a defect fix, no architecture-level decision, fits one PR) and reports a breach as a decision, so `needs-human`.
- [ ] **Escalators** (PRD-001): commands (protocol v1) or library functions that run after the rules and can only raise the tier or set `needs-human`, each with a reason; `defineEscalator` helper. A result may also carry findings, so a repo plugs in its own docs checks (PRD-002 R18). Needs: a concrete escalator (see learned escalator); [ADR-004](adr/ADR-004_escalator-protocol.md) (proposed) accepted before it ships.
- [ ] **Codex reviewer adapter** (D2): a second model family behind the `Reviewer` interface, e.g. a GPT reviewer for Claude Code users on a ChatGPT plan. `codex exec --output-schema` returns schema-checked JSON ([source][codex-exec]); a read-only sandbox may cover reviewer isolation for this backend. Needs: ChatGPT-plan terms for automated use; score it with reviewer evals.
- [ ] **Pi reviewer adapter** (D2): evaluate Pi's minimal harness behind the `Reviewer` interface. Compare it with OpenCode using the same model and diffs: finding quality, context tokens, latency and cost. Needs: reviewer evals.
- [ ] **Chunk review** (PRD-009): spiral-review checks a chunk PR against its plan, and agentfiles' `review-chunk` shrinks to calling it: scope (the chunk's files, judged by a lens: a file outside them is evidence, never a deterministic block; tests, decision log, handover and generated files always in scope), `Accept:` failing at base and passing at head, tests not weakened, decision rows, the plan box, the code against the chunk's sentence. Deterministic parts are docs checks (PRD-002 R17, R18), among them chunks with no `Depends:` path listing the same file; the rest is a lens with the chunk as intent (PRD-007). Needs: a Chunk column in the plan template's Files tables (agentfiles), not a per-chunk line; the gauntlet.
- [ ] **Codex integration** (R11, R12): plugin with the ship procedure and a `PreToolUse` guard. Spike first — hooks are behind a feature flag.
- [ ] **Reviewer isolation:** OpenCode permissions are not a sandbox (its threat model), so the read-only reviewer is best effort. Give reviewers no file tools (the diff plus files the core sends). Containment is not spiral-review's job: see Sandboxing in [Out of scope](#out-of-scope).
- [ ] **Budget ledger and degradation** (PRD-003): per-reviewer, per-task and global budgets; degrade instead of skipping. Needs: budget units, ledger concurrency, degradation order, shared quota.
- [ ] **Expanded reviewer evals, `stats` and reviewer metrics** (PRD-006): score prompt, model and lens changes against a broader eval set. Track accept/reject rates per lens and model, rounds to pass, tokens and cost per PR against its size, owner time and repeated findings. Metrics need the accept/reject protocol.
- [ ] **Single binary** (D1, optional): `bun build --compile`.

### MVP milestone

First local use is the OpenCode ship flow above. The full MVP adds full user-level config, `init` and CI review for daily use on this repo. Items marked **MVP** above, reduced to:

- configuration: built-in defaults, user-level config, `.spiral-review.toml` and the instructions file;
- classification: rules only, no escalators;
- until the gauntlet lands, high-risk changes get the standard review plus `needs-human` (temporary exception to R10 and north star 3);
- `init` and integration: OpenCode first. R11 still applies to the target flow; the core stays agent-neutral (D7).

No budget ledger: the token caps (Limits) and the OpenCode adapter's per-reviewer limits (max steps, timeouts) suffice.

Review policy: [ADR-003](adr/ADR-003_findings-and-review-policy.md) and the [decision log](decisions.md).

### PRDs

Each is written, grilled and merged before the plans of its items. The roadmap above sets priority.

| PRD                    | Items                                        | Settles                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PRD-002 Docs review    | Docs review (MVP)                            | docs lenses and finding categories; deterministic docs checks; when a plan is `needs-human`                                                                                                                                                                                                                                                                                                                                                                                                   |
| PRD-003 Budgets        | Budget ledger and degradation                | budget units, ledger concurrency, degradation order, shared quota; the MVP caps (plan 003) revisited with measured usage; whether execution-loop docs in code PRs keep their own docs reviewer run                                                                                                                                                                                                                                                                                            |
| PRD-004 Review in CI   | GitHub Action (MVP)                          | trigger; the identity that posts; reviewer auth on the runner; config and instructions read from the base branch, not the PR; which of local `pr` and the Action posts statuses; the PR round count and round guards across pushes                                                                                                                                                                                                                                                            |
| PRD-005 PR watch       | Native PR watch (Later)                      | where it runs (the session, an always-on machine, CI) and PRs with no live session; unattended permissions; the push cap per problem; untrusted comments; how it is stopped                                                                                                                                                                                                                                                                                                                   |
| PRD-006 Review quality | Reviewer evals; `stats` and reviewer metrics | first: baseline cases and scoring; later: expanded eval sets, accept/reject protocol, metrics and the outcome guardrail (reverts of reviewed changes)                                                                                                                                                                                                                                                                                                                                         |
| PRD-007 Gauntlet       | Gauntlet and consolidator                    | built-in lenses, PRD-002's docs lenses as separate reviewers; custom lenses (name, prompt, one model each) and overrides of built-in ones; where a lens's model is set, given the repo-level config question (prompt a repo fact, model personal); the consolidator's verification rule; the change's intent (PR body, plan chunk) and the repo's conventions file as reviewer input; security pass; same-model review; asking for a higher tier from the command line; cost under the limits |
| PRD-008 Merge policy   | Merge policy (Later)                         | an observe mode before it enforces; policy read from the base branch; rules per path and approvals needed; trusted authors; the approving identity where branch rules require a review; reviews swayed by PR text; tightening when reverts rise; requesting the owner's review on `needs-human`                                                                                                                                                                                               |
| PRD-009 Chunk review   | Chunk review                                 | which `review-chunk` checks move and how it calls spiral-review; the Files tables' Chunk column and `Accept:` as input; plan-conformance findings in the digest; triage classes (fix, defer, wrong plan, owner question) as findings and decisions                                                                                                                                                                                                                                            |

No PRD: the Codex reviewer adapter (the `Reviewer` interface defines it) and the OpenCode and Codex integrations (R11 and R12 define them); a spike, then a plan each.

## Out of scope

Not planned now; to be re-evaluated later.

- **Sandboxing:** spiral-review runs gates, escalators and reviewers with the user's permissions; isolation comes from the environment the user runs it in (devcontainer, VM, the coding agent's sandbox). Reviewing untrusted PRs requires such an environment.
- **Verification before review:** running the app, end-to-end and design checks are the coding agent's process; spiral-review runs gates only.
- **Delivery after merge:** merge queue, feature flags, staged release, rollback.

## Later

Follow-ups with a known trigger.

- **TypeScript 7:** move from 6.0 once typescript-eslint supports it ([#10940](https://github.com/typescript-eslint/typescript-eslint/issues/10940)).
- **Native PR watch** (north star 4, R12, PRD-005): use agentfiles' `watch-pr` meanwhile. Revisit when that workflow leaves a concrete gap. The native command would return red CI, conflicts, review comments and new findings to the coding agent in machine-readable form, with bounded fix rounds.
- **Merge policy** ([PRD-001](prd/001_review-classification.md) with its amendments, direction; PRD-008): opt-in, default off; merges PRs without `needs-human`, plans included. Triggers: reviewer metrics show low-risk reviews reliable; classifier proven; statuses from the GitHub Action (those posted with the user's `gh` token can be forged by the coding agent). The default is revisited once merges under the owner's supervision have earned trust.
- **Per-turn review** (ADR-001 D3, D4): a Stop hook (Claude Code, Codex) or `session.idle` plugin (OpenCode) reviewing each turn's changes. Left the MVP ([decision log](decisions.md), 2026-11-28). Trigger: MVP use shows branch review comes too late.
- **Scheduled review** of existing code (e.g. nightly), so old bugs surface before a PR's rounds find them. Trigger: the GitHub Action.

## Open questions

Undecided. Each one closes with an ADR or a [decision log](decisions.md) entry.

- **Repo-level config:** keep `.spiral-review.toml` at all, now that spiral-review must work in repos you don't own (R13)? Leaning: keep it, split by whose setting it is.
  - Personal (`[review]`: model, diff size, nit cap): user-level only. Quotas belong to the account, not the repo (ADR-001); a repo must not pick the model that spends your quota.
  - Repo facts (`gates`, `skip`, `[tiers]`, instructions file): `.spiral-review.toml` in repos you own, or a user-level entry for the repo; the user-level entry wins.
  - Why keep the repo file: it travels with the repo to cloud machines and the GitHub Action, and edits to it are in the diff, so the tier rules flag an agent weakening its own review. User-level config is outside the diff: the guard must block agent writes to it, and the digest names the config source.
  - Unverified: keying user-level entries (normalized remote URL, path fallback); whether gate autodetection (e.g. `package.json` scripts) makes most per-repo entries unnecessary.
- **Learned escalator:** e.g. TypeSafe's Jev (calibrated yes/no, label and score answers). Unverified: whether it runs locally (a hosted API sends the diff to another vendor and needs its own key), licensing for an npm CLI, accuracy (measure with reviewer evals first).
- **Security pass** (PRD-007): a separate security review on the standard tier too (Anthropic runs one on every PR, and its findings block), or only the gauntlet's security lens?
- **Accept/reject protocol** (PRD-006): how the coding agent reports per-finding accepted/rejected/fixed by finding ID. Reviewer metrics depend on it. Leaning: four outcomes, fixed / wrong / intentional / doesn't matter ([source][anthropic-review]); "doesn't matter" marks noisy lenses. The MVP's `dismiss` (ADR-003 D5) is the first subset.
- **Budget units** (PRD-003, as are the next three; the MVP caps tokens only, plan 003): subscriptions don't expose remaining quota. OpenCode 2.x reports per message, and as session totals, tokens (input, output, reasoning, cache read/write) and `cost` in USD. `cost` is OpenCode's estimate from its price catalog, not the provider's, and is 0 for free models ([plan 001](plans/001_opencode-adapter.md)). Not yet compared with the Zen/Go console.
- **Ledger concurrency:** sessions in different repos may write the global ledger at the same time (file lock, SQLite?).
- **Degradation order** when a budget is exhausted.
- **Shared quota:** with OpenCode for coding and reviewing, how the ledger accounts for coding usage so reviews don't starve it (or vice versa).
- **Claude Code `/code-review`:** overlaps the review step (same-model, Claude quota, user-triggered). Compare against it in reviewer evals: spiral-review earns its keep only if a second model catches bugs it misses.
- **Background and cloud agents:** `pr --create` runs where the coding agent runs. A cloud session (e.g. Claude Code on the web) lacks the user-level plugin, OpenCode and the CLI, so it fails open and opens PRs with plain `gh pr create`: no review, no digest, no `needs-human`. The GitHub Action (MVP) reviews those PRs in CI; a PR without a digest reads as unreviewed, not as clear. Open: the PR watch when no session is alive (PRD-005).
- **Same-model review** (PRD-007): enforce or warn when a reviewer uses the coding agent's model?
- **Round guards:** the MVP counts its own rounds per branch, cap 3 ([decision log](decisions.md)). Open: Anthropic adds ([source][anthropic-review]): never repeat a finding already raised; after the first rounds, review only what changed since; in the last round before the cap, ask the author to reconsider the approach; flag the class of bug, so every instance is fixed at once. At the cap, R6 applies. On a PR the cap counts rounds across pushes: where the count lives, so that the GitHub Action and local `pr` share it (leaning: the digest comment).
- **Outcome guardrail** (PRD-006): track reverts of reviewed changes, so fewer findings can't hide more escaped bugs (Anthropic's guardrail is revert and incident rates, [source][anthropic-review])?
- **Owner backlog:** cap the open `needs-human` PRs, so coding agents don't outpace the owner? Detect duplicate PRs? spiral-review's or the development process's?
- **Subscription terms:** whether OpenCode Go and ChatGPT plans (Codex) allow automated use. OpenAI recommends API keys for CI and ChatGPT auth only on trusted runners ([source][codex-exec]); decide before the GitHub Action (MVP).

[anthropic-review]: https://claude.dev/blog/solving-code-review-at-anthropic/
[codex-exec]: https://developers.openai.com/codex/noninteractive
