// Kind and loop of a diff (PRD-001 and its amendment; development process, "Loop of a path").
import { matchesGlob } from "node:path";
import type { ListItem } from "mdast";
import { visit } from "unist-util-visit";
import type { Config } from "./config.js";
import { parseMarkdown } from "./docs/markdown.js";
import type { ChangedFile } from "./git.js";

export const kinds = ["docs", "code", "mixed"] as const;
export type Kind = (typeof kinds)[number];

/** Lowest first. */
export const loops = ["execution", "feature", "strategy"] as const;
export type Loop = (typeof loops)[number];

/** One fired rule or escalator result (PRD-001 Data Model). */
export interface Reason {
  readonly source: "rule" | `escalator:${string}`;
  readonly text: string;
}

export const DECISION_LOG = "**/docs/decisions.md";
export const PLANS = "**/docs/plans/**";
export const ROADMAP = "**/ROADMAP.md";
export const ADRS = "**/docs/adr/**";
export const PRDS = "**/docs/prd/**";

/** Built-in docs globs; configured ones are added, never removed. */
export const DEFAULT_DOCS: readonly string[] = [
  "**/*.md",
  "**/*.markdown",
  "**/*.rst",
  "**/*.adoc",
];

/** Built-in loop globs; configured ones are added, never removed. */
export const DEFAULT_LOOPS: Readonly<
  Record<Exclude<Loop, "execution">, readonly string[]>
> = {
  strategy: [ADRS, ROADMAP, "**/STRATEGY.md"],
  feature: [PRDS, PLANS, "**/docs/design/**", DECISION_LOG],
};

export type LoopFile = Pick<
  ChangedFile,
  "path" | "oldPath" | "status" | "before" | "after"
>;

export interface FileLoop {
  readonly path: string;
  readonly oldPath?: string;
  readonly status: ChangedFile["status"];
  readonly docs: boolean;
  readonly loop: Loop;
  /** A modified plan or `ROADMAP.md` whose only change checks boxes. */
  readonly boxOnly: boolean;
  /** A modified decision log with only agent appends or table realignment. */
  readonly agentRowsOnly: boolean;
}

export interface KindAndLoop {
  readonly kind: Kind;
  /** Highest loop among the files. */
  readonly loop: Loop;
  readonly files: readonly FileLoop[];
  readonly reasons: readonly Reason[];
}

// `path.matchesGlob` skips dot segments for `*` and `**`; mark them so dot paths match like others.
const DOT = "";
const undot = (s: string) =>
  s
    .split("/")
    .map((seg) => (seg.startsWith(".") ? DOT + seg.slice(1) : seg))
    .join("/");

/** Whether `path` matches any of `globs`, dot segments included. */
export function matchesAny(path: string, globs: readonly string[]): boolean {
  const p = undot(path);
  return globs.some((g) => matchesGlob(p, undot(g)));
}

/** Whether a file is docs: its path, and old path if renamed, match `docs` (the defaults and configured globs). */
export function isDocs(
  file: Pick<LoopFile, "path" | "oldPath">,
  docs: readonly string[],
): boolean {
  return pathsOf(file).every((p) => matchesAny(p, docs));
}

const pathsOf = (file: Pick<LoopFile, "path" | "oldPath">) =>
  file.oldPath === undefined ? [file.path] : [file.path, file.oldPath];
const rule = (text: string): Reason => ({ source: "rule", text });
const rank = (loop: Loop) => loops.indexOf(loop);

/** The kind and loop of a diff's files, each fired rule a reason. */
export function kindAndLoop(
  files: readonly LoopFile[],
  tiers: Pick<Config["tiers"], "docs" | "loops">,
): KindAndLoop {
  const docsGlobs = [...DEFAULT_DOCS, ...tiers.docs];
  const loopGlobs = {
    strategy: [...DEFAULT_LOOPS.strategy, ...tiers.loops.strategy],
    feature: [...DEFAULT_LOOPS.feature, ...tiers.loops.feature],
  };
  const reasons: Reason[] = [];
  const results = files.map((file) => {
    const { reason, ...facts } = fileLoop(file, loopGlobs);
    if (reason !== undefined) reasons.push(rule(reason));
    return {
      path: file.path,
      ...(file.oldPath === undefined ? {} : { oldPath: file.oldPath }),
      status: file.status,
      docs: isDocs(file, docsGlobs),
      ...facts,
    };
  });

  const docs = results.filter((f) => f.docs).length;
  const kind: Kind =
    docs === 0 ? "code" : docs === results.length ? "docs" : "mixed";
  reasons.unshift(
    rule(
      kind === "code"
        ? "kind code: no docs files"
        : kind === "docs"
          ? `kind docs: all ${String(docs)} files are docs`
          : `kind mixed: ${String(docs)} of ${String(results.length)} files are docs`,
    ),
  );
  const loop = results.reduce<Loop>(
    (max, f) => (rank(f.loop) > rank(max) ? f.loop : max),
    "execution",
  );
  return { kind, loop, files: results, reasons };
}

function fileLoop(
  file: LoopFile,
  globs: Record<Exclude<Loop, "execution">, readonly string[]>,
): Pick<FileLoop, "loop" | "boxOnly" | "agentRowsOnly"> & { reason?: string } {
  const paths = pathsOf(file);
  const matches = (["strategy", "feature"] as const).flatMap((loop) =>
    globs[loop].flatMap((glob) =>
      paths
        .filter((p) => matchesAny(p, [glob]))
        .map((path) => ({ loop, glob, path })),
    ),
  );
  const top = matches[0];
  const noExemption = { boxOnly: false, agentRowsOnly: false };
  if (top === undefined) return { loop: "execution", ...noExemption };
  const only = (glob: string) => matches.every((m) => m.glob === glob);
  const text =
    file.status === "modified" && file.before !== null && file.after !== null
      ? { before: file.before, after: file.after }
      : undefined;

  const boxOnly =
    text !== undefined &&
    (only(PLANS) || only(ROADMAP)) &&
    checksBoxesOnly(text.before, text.after, only(PLANS));
  if (boxOnly)
    return {
      loop: "execution",
      boxOnly,
      agentRowsOnly: false,
      reason: `loop execution: ${file.path} only checks boxes`,
    };

  if (text !== undefined && only(DECISION_LOG)) {
    const edit = decisionLogEdit(text.before, text.after);
    return edit === undefined
      ? {
          loop: "execution",
          boxOnly: false,
          agentRowsOnly: true,
          reason: `loop execution: ${file.path} only appends agent rows`,
        }
      : {
          loop: "feature",
          ...noExemption,
          reason: `loop feature: ${file.path} ${edit}`,
        };
  }
  return {
    loop: top.loop,
    ...noExemption,
    reason: `loop ${top.loop}: ${top.path} matches ${top.glob}`,
  };
}

const lines = (text: string) => text.split(/\r?\n/);
const BOX = /^(\s*(?:[-*+]|\d+[.)])\s+)\[ \]/;
const CHUNK_BOX = /^\s*(?:[-*+]|\d+[.)])\s+\[ \]\s+C\d+\b/;

/** True when `after` is `before` with one or more `[ ]` boxes checked and nothing else changed. */
function checksBoxesOnly(
  before: string,
  after: string,
  plan: boolean,
): boolean {
  const b = lines(before);
  const a = lines(after);
  if (a.length !== b.length) return false;
  const checked = new Set<number>();
  for (const [i, line] of b.entries()) {
    if (line === a[i]) continue;
    if (!BOX.test(line)) return false;
    const next = a[i] ?? "";
    if (
      next !== line.replace(BOX, "$1[x]") &&
      next !== line.replace(BOX, "$1[X]")
    )
      return false;
    checked.add(i + 1);
  }
  if (checked.size === 0) return false;
  const markdown = parseMarkdown(before);
  const checkTask = (item: ListItem) => {
    if (item.checked !== false || !item.position) return;
    const line = item.position.start.line;
    if (!plan || CHUNK_BOX.test(b[line - 1] ?? "")) checked.delete(line);
  };
  if (plan) {
    const executionHeadings = new Set(
      markdown.headings
        .filter((h) => h.depth === 2 && h.text.toLowerCase() === "execution")
        .map((h) => h.line),
    );
    const nodes = markdown.tree.children;
    const execution = nodes.findIndex(
      (node) =>
        node.type === "heading" &&
        executionHeadings.has(node.position?.start.line ?? 0),
    );
    // Older plans can list numbered chunks without an Execution section.
    for (const node of nodes.slice(execution + 1)) {
      if (execution !== -1 && node.type === "heading" && node.depth <= 2) break;
      if (node.type === "list") node.children.forEach(checkTask);
    }
  } else {
    visit(markdown.tree, "listItem", checkTask);
  }
  return checked.size === 0;
}

const isRow = (line: string) => line.trimStart().startsWith("|");
const trimPadding = (text: string) => text.replace(/^[ \t]+|[ \t]+$/g, "");
const cells = (row: string) =>
  trimPadding(row)
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map(trimPadding);
const AGENT = new Set(["agent", "agent (questionable)"]);
const authorText = (text: string) =>
  text.trim().replace(/\s+/g, " ").toLowerCase();

function decisionLogLines(text: string) {
  const parsed = lines(text).map((text) => ({
    text,
    row: false,
    delimiter: false,
  }));
  for (const node of parseMarkdown(text).tree.children) {
    if (node.type !== "table" || !node.position) continue;
    for (
      let i = node.position.start.line - 1;
      i < node.position.end.line;
      i++
    ) {
      const line = parsed[i];
      if (line && isRow(line.text)) {
        line.row = true;
        line.delimiter = i === node.position.start.line;
      }
    }
  }
  return parsed;
}

/** Why a decision log change is more than appending agent rows; undefined when it isn't. */
function decisionLogEdit(before: string, after: string): string | undefined {
  const b = decisionLogLines(before);
  const a = decisionLogLines(after);
  const normalise = (line: (typeof b)[number]) => {
    if (!line.row) return JSON.stringify(line.text);
    const content = cells(line.text);
    return JSON.stringify(
      line.delimiter
        ? content.map((cell) => cell.replace(/-+/, "---"))
        : content,
    );
  };
  const bn = b.map(normalise);
  const an = a.map(normalise);
  const same = (x: readonly string[], y: readonly string[]) =>
    x.length === y.length && x.every((v, i) => v === y[i]);
  const rowsOf = (l: typeof b, n: readonly string[]) =>
    n.filter((_, i) => l[i]?.row);
  const bRows = rowsOf(b, bn);
  if (!same(rowsOf(a, an).slice(0, bRows.length), bRows))
    return "edits or removes a row";

  const last = b.findLastIndex((line) => line.row);
  if (last === -1)
    return same(an, bn) ? undefined : "changes text outside the table";
  const end = last + 1;
  const added = a.length - b.length;
  if (
    added < 0 ||
    !same(an.slice(0, end), bn.slice(0, end)) ||
    !same(an.slice(end + added), bn.slice(end))
  )
    return "changes text outside the table";

  let header = last;
  while (header > 0 && b[header - 1]?.row) header--;
  const madeBy = cells(b[header]?.text ?? "").findIndex(
    (c) => authorText(c.replace(/\*/g, "")) === "made by",
  );
  for (const row of a.slice(end, end + added)) {
    if (!row.row) return "changes text outside the table";
    const c = cells(row.text);
    if (c.some((x) => /\breplaces:/i.test(x)))
      return "adds a row that replaces another";
    if (madeBy === -1 || !AGENT.has(authorText(c[madeBy] ?? "")))
      return "adds a row not made by agent";
  }
  return undefined;
}
