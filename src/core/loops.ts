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
> &
  Partial<Pick<ChangedFile, "diff">>;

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
  // A type change is rendered as a deletion and addition under one file.
  const modeChanged = /\n(?:old|deleted file|new file) mode [0-7]{6}\n/.test(
    file.diff ?? "",
  );

  const boxOnly =
    text !== undefined &&
    !modeChanged &&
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
    const edit = modeChanged
      ? "changes file mode"
      : decisionLogEdit(text.before, text.after);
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
const CHUNK_BOX = /^(?:[-*+]|\d+[.)])\s+\[[ xX]\]\s+C\d+\b/;

/** Top-level numbered tasks in Execution, or anywhere in a legacy plan. */
export function planChunkTasks(
  markdown: ReturnType<typeof parseMarkdown>,
  source: string,
): ListItem[] {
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
  const tasks: ListItem[] = [];
  for (const node of nodes.slice(execution + 1)) {
    if (execution !== -1 && node.type === "heading" && node.depth <= 2) break;
    if (node.type !== "list") continue;
    for (const item of node.children) {
      const offset = item.position?.start.offset;
      if (typeof item.checked !== "boolean" || offset === undefined) continue;
      const line = source.slice(offset).split(/\r\n|[\r\n]/, 1)[0] ?? "";
      if (CHUNK_BOX.test(line)) tasks.push(item);
    }
  }
  return tasks;
}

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
    checked.delete(item.position.start.line);
  };
  if (plan) {
    planChunkTasks(markdown, before).forEach(checkTask);
  } else {
    visit(markdown.tree, "listItem", checkTask);
  }
  return checked.size === 0;
}

const AGENT = new Set(["agent", "agent (questionable)"]);
const authorText = (text: string) =>
  text.trim().replace(/\s+/g, " ").toLowerCase();

function decisionLog(text: string) {
  const markdown = parseMarkdown(text);
  const content = text.split(/\r\n|\r|\n/);
  const tableLines = new Map<number, string>();
  let last;
  for (const node of markdown.tree.children) {
    if (node.type !== "table" || !node.position) continue;
    const start = node.position.start.line;
    const end = node.position.end.line;
    tableLines.set(start + 1, JSON.stringify(node.align ?? []));
    for (const row of node.children) {
      if (!row.position) continue;
      // Use parser cell boundaries and preserve the original inline Markdown,
      // including surplus cells and spaces inside code spans or links.
      const cells = row.children.map(({ position }) =>
        text
          .slice(position?.start.offset, position?.end.offset)
          .replace(/^(\|?)[ \t]+|[ \t]+(\|?$)/g, "$1$2"),
      );
      tableLines.set(row.position.start.line, JSON.stringify(cells));
    }
    const rendered = markdown.tables.find(
      (table) => table.line === start && table.endLine === end,
    );
    last = { start, end, rows: rendered?.rows ?? [] };
  }
  return {
    last,
    rows: [...tableLines].sort(([a], [b]) => a - b).map(([, row]) => row),
    content: content.map(
      (line, i) => tableLines.get(i + 1) ?? JSON.stringify(line),
    ),
  };
}

/** Why a decision log change is more than appending agent rows; undefined when it isn't. */
function decisionLogEdit(before: string, after: string): string | undefined {
  const b = decisionLog(before);
  const a = decisionLog(after);
  const same = (x: readonly string[], y: readonly string[]) =>
    x.length === y.length && x.every((v, i) => v === y[i]);
  if (!same(a.rows.slice(0, b.rows.length), b.rows))
    return "edits or removes a row";

  if (same(a.content, b.content)) return undefined; // Table realignment.
  if (a.last === undefined || b.last === undefined)
    return "changes text outside the table";
  const end = b.last.end;
  const added = a.last.end - end;
  const beforeSuffix = b.content.slice(end);
  const afterSuffix = a.content.slice(a.last.end);
  // An appended row at EOF can end with or without a line terminator.
  const atEnd = (suffix: readonly string[]) =>
    suffix.length === 0 || same(suffix, [JSON.stringify("")]);
  if (
    added <= 0 ||
    a.last.start !== b.last.start ||
    !same(a.content.slice(0, end), b.content.slice(0, end)) ||
    (!same(afterSuffix, beforeSuffix) &&
      !(atEnd(beforeSuffix) && atEnd(afterSuffix)))
  )
    return "changes text outside the table";

  const madeBy = b.last.rows[0]?.cells.findIndex(
    (cell) => authorText(cell) === "made by",
  );
  const appended = a.last.rows.filter(({ line }) => line > end);
  if (appended.length !== added) return "changes text outside the table";
  for (const { cells } of appended) {
    if (cells.some((cell) => /\breplaces:/i.test(cell)))
      return "adds a row that replaces another";
    if (madeBy === undefined || !AGENT.has(authorText(cells[madeBy] ?? "")))
      return "adds a row not made by agent";
  }
  return undefined;
}
