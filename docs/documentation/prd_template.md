# PRD Template

## Philosophy

PRDs define **what** to build and **why**, grounded in user value and business context. They are product documents, not technical specs — leave architecture to implementation plans and ADRs. Focus on the problem, the scope boundaries, the contract users see, and testable acceptance criteria.

Every statement is a decision the owner made, a fact that can be checked, or an open question. Nothing is invented to fill a section: no persona, metric, threshold or regulation nobody stated. A section with nothing to say is left out.

IDs (`R1`, `INV1`, `AC1`, `OQ1`) are stable: plans, chunks and reviews cite them. An amendment adds new IDs and never renumbers.

## Naming Convention

PRDs follow the pattern `NNN_short-name.md`, where `NNN` is a zero-padded sequential counter. Example: `001_customer-management.md`. PRDs are stored in `docs/prd/`.

## Sizing Guide

| Change Size | Examples                                            | Sections Needed                   |
| ----------- | --------------------------------------------------- | --------------------------------- |
| **Small**   | A flag, a message, one option of a command          | Minimum Viable PRD only           |
| **Medium**  | A new entity, command or workflow                   | Core + relevant optional sections |
| **Large**   | Several users or surfaces, compliance-heavy feature | Full template                     |

### Minimum Viable PRD (Small Features)

```markdown
# PRD-NNN: [Title]

**Status**: Draft | Approved
**Date**: YYYY-MM-DD

## Problem

[What user problem are we solving and why now, in 2-3 sentences]

## Goals

- [Goal 1] — [how we see it is met once shipped]

## Non-Goals

- [Excluded item]

## Acceptance Criteria

- **AC1**: Given [context], when [action], then [outcome]

## Open Questions

None.
```

---

## Full Template

Sections marked **[Required]** must always be included. Sections marked **[If Applicable]** should be included when relevant.

```markdown
# PRD-NNN: [Short Descriptive Title]

**Status**: Draft | Approved
**Date**: YYYY-MM-DD

## Problem [Required]

[What user problem are we solving? Why now? 2-4 sentences grounding the feature
in user value: who has the problem and what it costs them today.]

## Goals [Required]

1. [Business/user outcome, not implementation detail] — [how we see it is met
   once shipped: a check or measure, with a threshold only if the owner set one]
2. [Keep to 3-5 goals max]

## Non-Goals [Required]

- [Excluded item] — [one-line rationale why it's excluded or when it moves in scope]

## References [If Applicable]

- [PRD-XXX: Related Feature](./NNN_related.md)
- [ADR-XXX: Relevant Decision](../adr/ADR-XXX_title.md)
- [External regulation, standard, or spec]

## Domain Concepts [If Applicable]

[Explain domain-specific terms, types, or rules the reader needs to understand the
requirements. Use tables for enums/lookup values.]

## Requirements [Required]

- **R1**: [Actor] can [capability] [under conditions]
- **R2**: ...

[One testable capability each, no implementation.]

## Invariants [If Applicable]

- **INV1**: [What always holds, pass or fail, e.g. "a failed run leaves the user's
  files unchanged"]

[Only rules this feature must keep, each checkable; no generic performance, security
or quality list.]

## Data Model [If Applicable]

| Field | Type | Required | Notes |
| ----- | ---- | -------- | ----- |
| `Id`  | int  | auto     | PK    |
| ...   |      |          |       |

[Include all fields referenced in validation rules and acceptance criteria.
Cross-check: every field mentioned in business logic must appear here.]

## Validation Rules [If Applicable]

| Rule                  | Error Code            |
| --------------------- | --------------------- |
| [Human-readable rule] | `ENTITY_FIELD_REASON` |

[Use consistent error code format: `ENTITY_FIELD_REASON` (e.g., `CUSTOMER_NAME_REQUIRED`).]

## Interface [If Applicable]

[What users or other systems call: endpoints, commands, flags, files, events. Give
inputs, outputs and errors, and at least one example per create or update call.]

`/api/app/v1/[resource]`

| Method | Path           | Notes                   |
| ------ | -------------- | ----------------------- |
| POST   | /resource      | 201 + Location          |
| GET    | /resource/{id} | 200 or 404              |
| PUT    | /resource/{id} | 204 or 404              |
| DELETE | /resource/{id} | Soft delete. 204 or 404 |
| GET    | /resource      | List with filters       |

## Seed Data [If Applicable]

[Pre-populated data for new tenants. Include a table with values.]

## Edge Cases [If Applicable]

[Behavioral edge cases not covered by validation rules. E.g., "What happens when
deleting an entity referenced by another entity?" or "What if the user changes X
after Y is already finalized?"]

## Acceptance Criteria [Required]

Use Given/When/Then format consistently, naming the requirements each one proves:

- **AC1** (R1): Given [context], when [action], then [expected outcome]
- **AC2** (R1, INV1): Given [context], when [action], then [expected outcome]

[Cover: every requirement and invariant, the happy path, failures, edge cases.]

## UI Notes [If Applicable]

[Brief notes on expected UI behavior, or a pointer to the UX design doc in
`docs/design/`. E.g., "Standard CRUD list+detail, no special UX needed" or
"See docs/design/NNN_feature.md for flows."]

## Open Questions [Required]

- **OQ1**: [Question] — Recommended: [answer]; changes: [what in this PRD]

[Choices left to the owner. "None." before the PRD merges.]
```

---

## Amendment Format

PRDs are **immutable after merge** (see [Documentation Update Policies](./README.md#documentation-update-policies)). When requirements change, append an **Amendments** section — do not modify the original content.

```markdown
---

## Amendments

### [YYYY-MM-DD]

**Change**: [Brief description of what changed]

**Reason**: [Why the change was necessary]

**Impact**: [Effect on scope or acceptance criteria]
```

Multiple amendments are appended chronologically.
