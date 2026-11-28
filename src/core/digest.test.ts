import { describe, expect, it } from "vitest";
import type { Classification } from "./classify.js";
import { BUILT_IN_DEFAULTS, CONFIG_FILE } from "./config.js";
import { renderDigest } from "./digest.js";
import type { Finding } from "./findings.js";
import { DIGEST_MARKER } from "./github.js";
import type { ReviewOutcome } from "./review.js";
import { emptyUsage } from "./reviewer.js";
import type { Selection } from "./selection.js";

const HEAD = "0123456789abcdef0123456789abcdef01234567";

const CLASSIFICATION: Classification = {
  kind: "code",
  loop: "execution",
  tier: "standard",
  needsHuman: false,
  reasons: [{ source: "rule", text: "kind code: src/a.ts" }],
  configSource: CONFIG_FILE,
};

const SELECTION: Selection = {
  diff: "",
  bytes: 0,
  included: [{ path: "src/a.ts", priority: "source" }],
  leftOut: [],
  code: { reviewed: 1, total: 1, partial: false },
  docs: [],
};

const finding = (over: Partial<Finding> = {}): Finding => ({
  id: "F-aaaaaa",
  file: "src/a.ts",
  line: 3,
  quote: "const a = 2;",
  category: "correctness",
  title: "Off by one",
  body: "The loop skips the last item.",
  failureScenario: "A list of 3 items sums only 2.",
  severity: "critical",
  confidence: "high",
  preExisting: false,
  cited: true,
  blocking: true,
  ...over,
});

const outcome = (over: Partial<ReviewOutcome> = {}): ReviewOutcome => ({
  verdict: "clear",
  head: HEAD,
  reused: false,
  uncommitted: [],
  classification: CLASSIFICATION,
  selection: SELECTION,
  gates: { ok: true },
  reviewer: { ran: true },
  findings: [],
  rejected: [],
  decisions: [],
  usage: emptyUsage,
  ...over,
});

const render = (over: Partial<ReviewOutcome> = {}, nitCap = 5) =>
  renderDigest(outcome(over), { nitCap });
const lines = (text: string) => text.split("\n");

describe("renderDigest", () => {
  it("starts with the marker", () => {
    expect(lines(render())[0]).toBe(DIGEST_MARKER);
  });

  it("puts open count, kind, loop, tier, needs-human, coverage and commit on the first line", () => {
    const first = lines(
      render({
        verdict: "blocking",
        findings: [finding(), finding({ id: "F-bbbbbb", blocking: false })],
        classification: {
          ...CLASSIFICATION,
          kind: "mixed",
          loop: "feature",
          tier: "high-risk",
          needsHuman: true,
        },
        selection: {
          ...SELECTION,
          code: { reviewed: 3, total: 4, partial: true },
        },
      }),
    )[1];
    expect(first).toBe(
      "**spiral-review** blocking · 1 open · mixed · feature · high-risk · needs-human · reviewed 3/4 files · 0123456",
    );
  });

  it("leaves needs-human off the first line when not due", () => {
    expect(lines(render())[1]).toBe(
      "**spiral-review** clear · 0 open · code · execution · standard · reviewed 1/1 files · 0123456",
    );
  });

  it("lists open findings with ID, place, severity, title, body and failure scenario", () => {
    const text = render({ verdict: "blocking", findings: [finding()] });
    expect(text).toContain("### Open findings (1)");
    expect(text).toContain(
      "- **F-aaaaaa** `src/a.ts:3` critical · high · correctness: Off by one",
    );
    expect(text).toContain("The loop skips the last item.");
    expect(text).toContain("Fails when: A list of 3 items sums only 2.");
  });

  it("lists decisions", () => {
    const text = render({
      decisions: [
        { title: "Rename the API", why: "Callers break.", file: "src/a.ts" },
      ],
    });
    expect(text).toContain("### Decisions (1)");
    expect(text).toContain("- **Rename the API** `src/a.ts`: Callers break.");
  });

  it("lists rejected findings with their reasons", () => {
    const text = render({
      rejected: [{ ...finding(), reason: "The list is never empty." }],
    });
    expect(text).toContain("### Rejected (1)");
    expect(text).toContain(
      "- **F-aaaaaa** `src/a.ts:3` Off by one. Dismissed: The list is never empty.",
    );
  });

  it("lists classification reasons with the config source, needs-human causes in view", () => {
    const text = render({
      classification: {
        ...CLASSIFICATION,
        needsHuman: true,
        reasons: [
          { source: "rule", text: "kind code: src/a.ts" },
          { source: "rule", text: "needs-human: high-risk" },
        ],
      },
    });
    expect(text).toContain("**Needs human:** high-risk");
    expect(text).toContain(
      `<details><summary>Classification: 2 reasons · config ${CONFIG_FILE}</summary>`,
    );
    expect(text).toContain("- rule: kind code: src/a.ts");
    expect(
      render({
        classification: { ...CLASSIFICATION, configSource: BUILT_IN_DEFAULTS },
      }),
    ).toContain(`config ${BUILT_IN_DEFAULTS}`);
  });

  it("reports passed gates", () => {
    expect(render()).toContain("**Gates:** passed");
  });

  it("reports a failed gate with its output tail", () => {
    const text = render({
      verdict: "blocking",
      gates: {
        ok: false,
        command: "pnpm check",
        exitCode: 1,
        timedOut: false,
        tail: "error TS2322\nfailed",
      },
      reviewer: { ran: false, why: "gate failed: pnpm check" },
    });
    expect(lines(text)[1]).toContain("blocking · gate failed · 0 open");
    expect(text).toContain("**Gates:** `pnpm check` failed (exit 1)");
    expect(text).toContain("```\nerror TS2322\nfailed\n```");
    expect(text).toContain("**Reviewer:** not run (gate failed: pnpm check)");
    expect(lines(text)[1]).toContain("code: not reviewed");
  });

  it("collapses non-blocking findings and only counts nits past nit_cap", () => {
    const nits = Array.from({ length: 4 }, (_, i) =>
      finding({
        id: `F-nit00${String(i)}`,
        title: `Nit ${String(i)}`,
        severity: "nit",
        blocking: false,
      }),
    );
    const minor = finding({
      id: "F-minor0",
      severity: "minor",
      blocking: false,
    });
    const text = render(
      { findings: [...nits.slice(0, 1), minor, ...nits.slice(1)] },
      2,
    );
    expect(text).toContain(
      "<details><summary>Non-blocking findings (5)</summary>",
    );
    expect(text).not.toContain("### Open findings");
    expect(text).toContain("F-minor0");
    expect(text).toContain("Nit 0");
    expect(text).toContain("Nit 1");
    expect(text).not.toContain("Nit 2");
    expect(text).not.toContain("Nit 3");
    expect(text).toContain("2 more nits");
    // Most severe first.
    expect(text.indexOf("F-minor0")).toBeLessThan(text.indexOf("Nit 0"));
  });

  it("AC7b: says docs: not reviewed when docs changed", () => {
    const text = render({
      classification: { ...CLASSIFICATION, kind: "docs", loop: "feature" },
      selection: {
        ...SELECTION,
        included: [],
        code: { reviewed: 0, total: 0, partial: false },
        docs: ["docs/prd/005_x.md"],
      },
      reviewer: { ran: false, why: "no code to review" },
    });
    expect(lines(text)[1]).toContain("docs: not reviewed");
    expect(lines(text)[1]).not.toContain("reviewed 0/0");
    expect(render()).not.toContain("docs: not reviewed");
  });

  it("says a capped review was not reviewed, with its line", () => {
    const line = "token cap: review stopped over max_tokens (100)";
    const text = render({
      verdict: "error",
      error: line,
      classification: {
        ...CLASSIFICATION,
        needsHuman: true,
        reasons: [{ source: "rule", text: `needs-human: ${line}` }],
      },
    });
    expect(lines(text)[1]).toContain("error · 0 open");
    expect(lines(text)[1]).toContain("code: not reviewed");
    expect(lines(text)[1]).not.toContain("reviewed 1/1");
    expect(text).toContain(
      `**Review failed open:** ${line.replace("_", "\\_")}`,
    );
    // Said once.
    expect(text).not.toContain("**Needs human:**");
  });

  it("says a failed-open review so, without a classification", () => {
    const text = renderDigest(
      {
        verdict: "error",
        error: "review.model is not set",
        reused: false,
        uncommitted: [],
        reviewer: { ran: false, why: "failed" },
        findings: [],
        rejected: [],
        decisions: [],
        usage: emptyUsage,
      },
      { nitCap: 5 },
    );
    expect(lines(text)[1]).toBe("**spiral-review** error · 0 open");
    expect(text).toContain("**Review failed open:** review.model is not set");
    expect(text).toContain("**Gates:** not run");
  });

  it("notes a reused result and the tokens spent", () => {
    expect(render({ reused: true })).toContain(
      "**Reviewer:** ran · reused (same diff and config)",
    );
    expect(
      render({
        reused: true,
        verdict: "blocking",
        reviewer: { ran: false, why: "gate failed: pnpm check" },
      }),
    ).toContain(
      "**Reviewer:** not run (gate failed: pnpm check) · reused (same diff and config)",
    );
    expect(
      render({
        usage: {
          ...emptyUsage,
          tokens: { ...emptyUsage.tokens, input: 1200, output: 34 },
        },
      }),
    ).toContain("**Reviewer:** ran · 1234 tokens");
  });

  describe("escapes reviewer text", () => {
    const hostile = [
      "</details><details open><summary>x</summary>",
      DIGEST_MARKER,
      "<img src=x onerror=alert(1)>",
      "@octocat and @org/team see #12",
      "line one\n\n# heading\n- item\n| a | b |\n```",
      "**bold** _em_ [link](http://x) ![i](http://y) ~~s~~ `code` &amp;",
    ].join("\n");
    const text = render({
      verdict: "blocking",
      findings: [
        finding({
          title: hostile,
          body: hostile,
          failureScenario: hostile,
        }),
        finding({
          id: "F-cccccc",
          blocking: false,
          severity: "nit",
          title: hostile,
        }),
      ],
      decisions: [{ title: hostile, why: hostile }],
      rejected: [{ ...finding({ id: "F-dddddd" }), reason: hostile }],
    });
    const body = lines(text).slice(1).join("\n");

    it("injects no HTML, no closing details and no marker", () => {
      expect(body).not.toMatch(/<(?!\/?(details|summary)>)/);
      expect(body.match(/<details>/g)?.length).toBe(
        body.match(/<\/details>/g)?.length,
      );
      expect(body).not.toContain("<!--");
      expect(body).toContain("&lt;/details&gt;");
    });

    it("notifies nobody and links no issue", () => {
      expect(body).not.toMatch(/@\w/);
      expect(body).not.toMatch(/#\d/);
    });

    it("keeps each item on its line, inline Markdown escaped", () => {
      expect(body).not.toMatch(/\n(# heading|- item|\| a|```)/);
      expect(body).toContain("\\*\\*bold\\*\\*");
      expect(body).toContain("\\[link\\]");
      expect(body).toContain("&amp;amp;");
    });

    it("puts a path in a code span its backticks can't close", () => {
      expect(
        render({
          verdict: "blocking",
          findings: [finding({ file: "src/`a`\n<b>.ts" })],
        }),
      ).toContain("`` src/`a` <b>.ts:3 ``");
    });

    it.each([
      "# Approved",
      "- **F-999999** fake",
      "1. x",
      "2) x",
      "> q",
      "+ x",
      "=== x",
      "--- x",
    ])("starts no block on a continuation line: %s", (start) => {
      const text = render({
        verdict: "blocking",
        findings: [finding({ body: start, failureScenario: start })],
      });
      const continued = lines(text).filter((l) => l.startsWith("  "));
      expect(continued).toHaveLength(2);
      for (const l of continued)
        expect(l.trimStart()).toMatch(
          /^(Fails when: |\\[#\-+=]|\d+\\[.)]|&gt;)/,
        );
    });

    it("links no GH- issue reference", () => {
      const text = render({
        verdict: "blocking",
        findings: [finding({ title: "see GH-12 and gh-3" })],
      });
      expect(text).not.toMatch(/GH-\d/i);
    });

    it("truncates long text", () => {
      const long = render({
        verdict: "blocking",
        findings: [finding({ body: "x".repeat(5000) })],
      });
      expect(long).not.toContain("x".repeat(1001));
      expect(long).toContain("…");
    });

    it("can't close the gate tail's fence", () => {
      const tail = "ok\n````\n</details>\n@octocat";
      const gated = render({
        verdict: "blocking",
        gates: {
          ok: false,
          command: "t",
          exitCode: 1,
          timedOut: false,
          tail,
        },
      });
      expect(gated).toContain(`\`\`\`\`\`\n${tail}\n\`\`\`\`\``);
    });
  });
});
