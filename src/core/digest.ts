// The digest: one PR comment rendering a review result (decision log, digest; PRD-001 Interface).
import { severities, type Finding } from "./findings.js";
import { DIGEST_MARKER } from "./github.js";
import type { ReviewOutcome } from "./review.js";
import { totalTokens } from "./reviewer.js";
import { formatCoverage } from "./selection.js";

export interface DigestOptions {
  /** Nits listed; the rest are only counted. */
  readonly nitCap: number;
}

/** Characters kept of untrusted text. */
const MAX_TITLE = 200;
const MAX_TEXT = 1000;
const MAX_PATH = 300;

const NEEDS_HUMAN = "needs-human: ";
const ZWSP = "​";
const entities: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
};

/** One line, at most `max` characters. */
function clip(text: string, max: number): string {
  const chars = Array.from(text.replace(/\s+/g, " ").trim());
  return chars.length > max
    ? `${chars.slice(0, max - 1).join("")}…`
    : chars.join("");
}

/**
 * Untrusted text as inline Markdown: one line, no HTML, no emphasis, links or code,
 * no @-mention or issue reference; at a line's start, no block (heading, list, setext underline).
 */
function md(text: string, max = MAX_TEXT): string {
  return clip(text, max)
    .replace(/[&<>]/g, (c) => entities[c] ?? c)
    .replace(/[\\`*_[\]~|]/g, "\\$&")
    .replace(/^[#+\-=]/, "\\$&")
    .replace(/^(\d+)([.)])/, "$1\\$2")
    .replace(/[@#](?=\w)/g, `$&${ZWSP}`)
    .replace(/\b(gh-)(?=\d)/gi, `$1${ZWSP}`);
}

/** Untrusted text as a code span its backticks can't close. */
function code(text: string): string {
  const t = clip(text, MAX_PATH);
  const run = Math.max(0, ...(t.match(/`+/g) ?? []).map((r) => r.length));
  const fence = "`".repeat(run + 1);
  const pad = run > 0 ? " " : "";
  return `${fence}${pad}${t}${pad}${fence}`;
}

/** A fenced block its content can't close. */
function fenced(text: string): string {
  const run = Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length));
  const fence = "`".repeat(Math.max(3, run + 1));
  return `${fence}\n${text}\n${fence}`;
}

const place = (file: string, line?: number) =>
  code(line ? `${file}:${String(line)}` : file);

const plural = (n: number, word: string) =>
  `${String(n)} ${word}${n === 1 ? "" : "s"}`;

const collapsed = (summary: string, body: string) =>
  `<details><summary>${summary}</summary>\n\n${body}\n\n</details>`;

function item(f: Finding): string {
  const flags = [
    f.preExisting ? "pre-existing" : undefined,
    f.cited ? undefined : "uncited",
  ].filter((x) => x !== undefined);
  const head = `- **${md(f.id)}** ${place(f.file, f.line)} ${f.severity} · ${f.confidence} · ${f.category}${flags.length > 0 ? ` (${flags.join(", ")})` : ""}: ${md(f.title, MAX_TITLE)}`;
  const rest = [md(f.body)];
  if (f.failureScenario?.trim())
    rest.push(`Fails when: ${md(f.failureScenario)}`);
  // A trailing backslash is a hard line break inside the list item.
  return [head, ...rest.map((r) => `  ${r}`)].join("\\\n");
}

function firstLine(o: ReviewOutcome, open: number): string {
  const parts: string[] = [o.verdict];
  if (o.gates?.ok === false) parts.push("gate failed");
  parts.push(`${String(open)} open`);
  const c = o.classification;
  if (c) {
    parts.push(c.kind, c.loop, c.tier);
    if (c.needsHuman) parts.push("needs-human");
  }
  const s = o.selection;
  if (s && s.code.total > 0)
    parts.push(
      o.reviewer.ran && o.verdict !== "error"
        ? formatCoverage(s.code)
        : "code: not reviewed",
    );
  // Until PRD-002, docs get no review (PRD-001 Routing).
  if (s && s.docs.length > 0) parts.push("docs: not reviewed");
  if (o.head !== undefined) parts.push(md(o.head.slice(0, 7)));
  return `**spiral-review** ${parts.join(" · ")}`;
}

function nonBlocking(findings: readonly Finding[], nitCap: number): string {
  const sorted = [...findings].sort(
    (a, b) => severities.indexOf(a.severity) - severities.indexOf(b.severity),
  );
  const nits = sorted.filter((f) => f.severity === "nit");
  const listed = [
    ...sorted.filter((f) => f.severity !== "nit"),
    ...nits.slice(0, nitCap),
  ].map(item);
  const more = nits.length - Math.min(nits.length, nitCap);
  if (more > 0) listed.push(`- ${String(more)} more nits, not listed`);
  return collapsed(
    `Non-blocking findings (${String(findings.length)})`,
    listed.join("\n"),
  );
}

function gates(o: ReviewOutcome): string {
  const g = o.gates;
  if (g === undefined) return "**Gates:** not run";
  if (g.ok) return "**Gates:** passed";
  const how = g.timedOut
    ? "timed out"
    : g.exitCode === null
      ? "killed"
      : `exit ${String(g.exitCode)}`;
  const line = `**Gates:** ${code(g.command)} failed (${how})`;
  return g.tail.trim() === ""
    ? line
    : `${line}\n\n${collapsed("Output tail", fenced(g.tail))}`;
}

function reviewer(o: ReviewOutcome): string {
  const r = o.reviewer;
  const run = !r.ran
    ? `not run (${md(r.why)})`
    : o.reused
      ? "ran"
      : `ran · ${String(totalTokens(o.usage.tokens))} tokens`;
  return `**Reviewer:** ${run}${o.reused ? " · reused (same diff and config)" : ""}`;
}

/** The digest comment's Markdown, starting with `DIGEST_MARKER`. Reviewer, path and gate text is escaped. */
export function renderDigest(
  outcome: ReviewOutcome,
  { nitCap }: DigestOptions,
): string {
  const open = outcome.findings.filter((f) => f.blocking);
  const others = outcome.findings.filter((f) => !f.blocking);
  const blocks: string[] = [
    `${DIGEST_MARKER}\n${firstLine(outcome, open.length)}`,
  ];
  if (outcome.verdict === "error")
    blocks.push(
      `**Review failed open:** ${md(outcome.error ?? "unknown error")}`,
    );
  const c = outcome.classification;
  const human = (c?.reasons ?? [])
    .filter((r) => r.text.startsWith(NEEDS_HUMAN))
    .map((r) => r.text.slice(NEEDS_HUMAN.length))
    // The error line already says it.
    .filter((why) => outcome.verdict !== "error" || why !== outcome.error)
    .map((why) => md(why));
  if (human.length > 0) blocks.push(`**Needs human:** ${human.join("; ")}`);
  if (open.length > 0)
    blocks.push(
      `### Open findings (${String(open.length)})\n\n${open.map(item).join("\n")}`,
    );
  if (outcome.decisions.length > 0)
    blocks.push(
      `### Decisions (${String(outcome.decisions.length)})\n\n${outcome.decisions
        .map(
          (d) =>
            `- **${md(d.title, MAX_TITLE)}**${d.file === undefined ? "" : ` ${place(d.file, d.line)}`}: ${md(d.why)}`,
        )
        .join("\n")}`,
    );
  if (outcome.rejected.length > 0)
    blocks.push(
      `### Rejected (${String(outcome.rejected.length)})\n\n${outcome.rejected
        .map(
          (f) =>
            `- **${md(f.id)}** ${place(f.file, f.line)} ${md(f.title, MAX_TITLE)}. Dismissed: ${md(f.reason)}`,
        )
        .join("\n")}`,
    );
  if (others.length > 0) blocks.push(nonBlocking(others, nitCap));
  if (c)
    blocks.push(
      collapsed(
        `Classification: ${plural(c.reasons.length, "reason")} · config ${md(c.configSource)}`,
        c.reasons.map((r) => `- ${md(r.source)}: ${md(r.text)}`).join("\n"),
      ),
    );
  blocks.push(gates(outcome), reviewer(outcome));
  return `${blocks.join("\n\n")}\n`;
}
