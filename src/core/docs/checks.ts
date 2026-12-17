import { isDeepStrictEqual } from "node:util";
import { raw } from "hast-util-raw";
import { Parser } from "htmlparser2";
import type { Code, Nodes, Root } from "mdast";
import { visit } from "unist-util-visit";
import { CONFIG_FILE, parseDocsConfig, type DocsCheckName } from "../config.js";
import {
  deduplicateFindings,
  isRepoPath,
  resolvedFinding,
  type Finding,
  type ReviewerFinding,
} from "../findings.js";
import type { ChangedFile } from "../git.js";
import { ADRS, matchesAny, planChunkTasks, PLANS, PRDS } from "../loops.js";
import { filterHtmlTags, parseMarkdown } from "./markdown.js";

type Snapshot = "base" | "head";

export interface DocsCheckInput {
  /** All changed files, including both paths of cross-kind renames. */
  readonly files: readonly ChangedFile[];
  readonly headFiles: readonly string[];
  /** The committed root AGENTS.md at head, or an empty string. */
  readonly agents: string;
  /** Reads from inventories of the captured Git snapshots; undefined if absent. */
  readonly readCommitted: (side: Snapshot, file: string) => string | undefined;
}

interface LineEvidence {
  readonly side: Snapshot;
  readonly line: number;
  readonly endLine?: number;
}

type Evidence = LineEvidence | { readonly side: "deleted" };

export interface DocsCheckFinding extends Omit<
  ReviewerFinding,
  "line" | "quote"
> {
  readonly evidence: Evidence;
}

export interface DocsCheck {
  readonly name: DocsCheckName;
  readonly run: (input: DocsCheckInput) => readonly DocsCheckFinding[];
}

const docsChecks: readonly DocsCheck[] = [
  { name: "immutable-doc", run: immutableDoc },
];

/** Run enabled built-ins, quoting only committed lines and adding provenance in core. */
export function runDocsChecks(input: DocsCheckInput): Finding[] {
  const { disableChecks } = parseDocsConfig(
    input.readCommitted("base", CONFIG_FILE),
  );
  const changed = new Map(input.files.map((file) => [file.path, file]));
  const findings: Finding[] = [];
  for (const check of docsChecks) {
    if (disableChecks.includes(check.name)) continue;
    for (const { evidence, ...finding } of check.run(input)) {
      if (!isRepoPath(finding.file) || finding.file === "") continue;
      const file = changed.get(finding.file);
      if (evidence.side === "deleted") {
        if (
          file?.status === "deleted" &&
          committedText(input, file, "base", finding.file) === ""
        ) {
          findings.push({
            ...resolvedFinding({ ...finding, line: 0, quote: "" }, true),
            docsCheck: check.name,
          });
        }
        continue;
      }

      const text = committedText(input, file, evidence.side, finding.file);
      if (text === undefined || text === "") continue;
      const lines = sourceLines(text);
      const { line, endLine = line } = evidence;
      if (
        !Number.isInteger(line) ||
        !Number.isInteger(endLine) ||
        line < 1 ||
        endLine < line ||
        endLine - line > 2 ||
        endLine > lines.length
      )
        continue;
      findings.push({
        ...resolvedFinding(
          {
            ...finding,
            line: evidence.side === "base" ? 0 : line,
            quote: lines.slice(line - 1, endLine).join("\n"),
          },
          true,
        ),
        docsCheck: check.name,
      });
    }
  }
  return deduplicateFindings(findings);
}

function committedText(
  input: DocsCheckInput,
  file: ChangedFile | undefined,
  side: Snapshot,
  path: string,
): string | undefined {
  if (side === "base") {
    return file?.before ?? input.readCommitted(side, file?.oldPath ?? path);
  }
  return file?.after ?? input.readCommitted(side, path);
}

const markdown = ["**/*.md", "**/*.markdown"];

function immutableDoc(input: DocsCheckInput): DocsCheckFinding[] {
  const findings: DocsCheckFinding[] = [];
  for (const file of input.files) {
    if (file.status === "added") continue;
    const paths = [file.oldPath ?? file.path, file.path];
    const is = (glob: string) =>
      paths.some(
        (path) => matchesAny(path, markdown) && matchesAny(path, [glob]),
      );
    const adr = is(ADRS);
    const plan = is(PLANS);
    const prd = is(PRDS);
    if (!adr && !plan && !prd) continue;

    // Git can omit text from the diff even for a readable Markdown blob.
    const before = committedText(input, file, "base", file.path);
    if (before === undefined) continue;
    let evidence: Evidence | undefined;
    if (file.status === "deleted") {
      const firstText = sourceLines(before).findIndex(
        (line) => line.trim() !== "",
      );
      evidence =
        before === ""
          ? { side: "deleted" }
          : { side: "base", line: Math.max(0, firstText) + 1 };
    } else {
      const after = committedText(input, file, "head", file.path);
      if (after === undefined || before === after) continue;
      if (adr) evidence = immutableEdit(file, before, after, "adr");
      if (!evidence && (prd || plan))
        evidence = immutableEdit(file, before, after, prd ? "prd" : "plan");
    }
    if (!evidence) continue;

    findings.push({
      file: file.path,
      evidence,
      category: "immutable-doc",
      title:
        file.status === "deleted"
          ? "Merged document deleted"
          : "Merged document edited in place",
      body:
        file.status === "deleted"
          ? "Keep the merged document as a record of the original decision."
          : "Keep existing content intact. Append plan or PRD amendments, or supersede an ADR by changing only its status.",
      failureScenario:
        "A later loop following the document loses or reverses a previously agreed decision.",
      severity: "critical",
      confidence: "high",
      preExisting: false,
    });
  }
  return findings;
}

function sourceLines(text: string): string[] {
  return text.replace(/(?:\r\n|[\n\r])$/, "").split(/\r\n|[\r\n]/);
}

interface SourceEdit {
  line: number;
  startColumn: number;
  endColumn: number;
  value: string;
}

interface StatusEdit {
  edit: SourceEdit;
  cellSource: string;
  column: number;
  tableOffset: number;
  rowOffset: number;
  cellOffset: number | undefined;
}

function normalizeStatus(
  doc: ReturnType<typeof parseMarkdown>,
  source: string,
): StatusEdit | undefined {
  // The ADR template places its metadata table directly after the title.
  const table = doc.tree.children.find(
    (node) => node.type !== "heading" || node.depth !== 1,
  );
  if (table?.type !== "table" || table.children.length !== 2) return;
  const parsed = doc.tables.find(
    (candidate) => candidate.line === table.position?.start.line,
  );
  const column = parsed?.rows[0]?.cells.findIndex(
    (cell) => cell.toLowerCase() === "status",
  );
  if (column === undefined || column < 0) return;
  const row = table.children[1];
  if (!row?.position) return;
  const { start, end } = row.position;
  const tableOffset = table.position?.start.offset;
  if (tableOffset === undefined || start.offset === undefined) return;
  const status = row.children[column];
  const statusStart = status?.children[0]?.position?.start.offset;
  const statusEnd = status?.children.at(-1)?.position?.end.offset;
  const width = Math.max(
    row.children.length,
    table.children[0]?.children.length ?? 0,
  );
  const cells: string[] = [];
  // GFM renders omitted cells as empty. Pad the row before masking its status,
  // preserving the source inside other cells, including escaped pipes.
  for (let index = 0; index < width; index++) {
    const cell = (row.children[index] ??= { type: "tableCell", children: [] });
    const first = cell.children[0]?.position?.start.offset;
    const last = cell.children.at(-1)?.position?.end.offset;
    if (index === column) cell.children = [];
    cells.push(
      index === column
        ? "StatusValue"
        : first === undefined || last === undefined
          ? ""
          : source.slice(first, last),
    );
  }
  return {
    edit: {
      line: start.line,
      startColumn: start.column,
      endColumn: end.column,
      value: `|${cells.join("|")}|`,
    },
    cellSource:
      statusStart === undefined || statusEnd === undefined
        ? ""
        : source.slice(statusStart, statusEnd),
    column,
    tableOffset,
    rowOffset: start.offset,
    cellOffset: status?.position?.start.offset,
  };
}

function maskRenderedStatus(
  doc: ReturnType<typeof parseMarkdown>,
  status: StatusEdit,
): boolean {
  let table: Extract<HtmlChildren[number], { type: "element" }> | undefined;
  visit(doc.rendered, "element", (node) => {
    if (
      node.tagName === "table" &&
      node.position?.start.offset === status.tableOffset
    )
      table = node;
  });
  const body = table?.children.find(
    (node) => node.type === "element" && node.tagName === "tbody",
  );
  if (body?.type !== "element") return false;
  const row = body.children.find(
    (node) =>
      node.type === "element" &&
      node.tagName === "tr" &&
      node.position?.start.offset === status.rowOffset,
  );
  if (row?.type !== "element") return false;
  const cell = row.children.filter((node) => node.type === "element")[
    status.column
  ];
  if (
    cell?.tagName !== "td" ||
    cell.position?.start.offset !== status.cellOffset
  )
    return false;
  cell.children = [];
  return true;
}

function renderedAnchorTargets(doc: ReturnType<typeof parseMarkdown>) {
  const targets: (readonly string[] | undefined)[] = [];
  visit(doc.rendered, "element", (node) => {
    targets.push(doc.anchorsByElement.get(node));
  });
  return targets;
}

function compactSource(
  source: string,
  edits: readonly SourceEdit[],
  tree: Root,
) {
  const lines = sourceLines(source);
  visit(tree, "table", (table) => {
    const header = table.children[0]?.position;
    if (!header) return;
    const index = header.end.line;
    // Only GFM delimiter rows use dash counts as formatting.
    lines[index] = (lines[index] ?? "").replace(/-+/g, "-");
  });
  for (const edit of edits) {
    const index = edit.line - 1;
    const line = lines[index];
    if (line !== undefined) {
      lines[index] =
        line.slice(0, edit.startColumn - 1) +
        edit.value +
        line.slice(edit.endColumn - 1);
    }
  }
  return lines.map((line) => line.replace(/[ \t]/g, ""));
}

/** Check the source prefix as well as its parsed structure: spaces can change either. */
function immutableEdit(
  file: ChangedFile,
  before: string,
  after: string,
  policy: "adr" | "prd" | "plan",
): Evidence | undefined {
  const base = parseMarkdown(before);
  const head = parseMarkdown(after);
  const baseEdits: SourceEdit[] = [];
  const headEdits: SourceEdit[] = [];
  let statusChange: { before: StatusEdit; after: StatusEdit } | undefined;
  if (policy === "adr") {
    const oldStatus = normalizeStatus(base, before);
    const newStatus = normalizeStatus(head, after);
    if (oldStatus && newStatus) {
      baseEdits.push(oldStatus.edit);
      headEdits.push(newStatus.edit);
      if (oldStatus.cellSource !== newStatus.cellSource)
        statusChange = { before: oldStatus, after: newStatus };
    }
  } else if (policy === "plan") {
    const oldItems = planChunkTasks(base, before);
    for (const [index, item] of planChunkTasks(head, after).entries()) {
      const start = item.position?.start;
      if (
        oldItems[index]?.checked !== false ||
        item.checked !== true ||
        start?.offset === undefined
      )
        continue;
      const marker = /^(?:[-*+]|\d+[.)])[ \t]+\[[xX]\]/.exec(
        after.slice(start.offset),
      );
      if (marker) {
        const column = start.column + marker[0].length - 2;
        headEdits.push({
          line: start.line,
          startColumn: column,
          endColumn: column + 1,
          value: " ",
        });
        item.checked = false;
      }
    }
  }

  const b = compactSource(before, baseEdits, base.tree);
  const h = compactSource(after, headEdits, head.tree);
  const oldText = b.join("");
  const newText = h.join("");
  const lineAt = (lines: readonly string[], offset: number) => {
    for (const [index, line] of lines.entries()) {
      if (offset < line.length) return index + 1;
      offset -= line.length;
    }
    return lines.length;
  };
  let offset = 0;
  while (offset < oldText.length && oldText[offset] === newText[offset])
    offset++;
  if (offset < oldText.length) {
    const baseLine = lineAt(b, offset);
    const headLine = lineAt(h, offset);
    if (
      oldText.slice(offset).endsWith(newText.slice(offset)) ||
      (changedLineInRange(file.diff, "base", baseLine, baseLine) !==
        undefined &&
        changedLineInRange(file.diff, "head", headLine, headLine) ===
          undefined) ||
      retainsSuffixAfterRemoval(b, baseLine, oldText, newText)
    )
      return { side: "base", line: baseLine };
    return { side: "head", line: headLine };
  }
  const boundary = oldText === "" ? 0 : lineAt(h, oldText.length - 1);
  if (
    newText.length > oldText.length &&
    (policy === "adr" || lineAt(h, offset) <= boundary)
  )
    return { side: "head", line: lineAt(h, offset) };

  const shapeEdit = changedStructure(base.tree, head.tree, {
    boundary,
    base: structureSnapshot(base, before),
    head: structureSnapshot(head, after),
  });
  if (shapeEdit) {
    if (shapeEdit.side === "base") return shapeEdit;
    const { line, endLine = line, baseLine, baseEndLine, payload } = shapeEdit;
    if (payload) {
      if (
        payload.head !== undefined &&
        payload.head <= boundary &&
        changedLineInRange(file.diff, "head", payload.head, payload.head)
      )
        return { side: "head", line: payload.head };
      if (
        payload.base !== undefined &&
        changedLineInRange(file.diff, "base", payload.base, payload.base)
      )
        return { side: "base", line: payload.base };
    }
    const end = Math.min(endLine, boundary);
    const hardBreak = changedHardBreak(
      file.diff,
      base.tree,
      head.tree,
      b,
      h,
      boundary,
    );
    if (hardBreak) return hardBreak;
    const added = changedLineInRange(file.diff, "head", line, end);
    if (added !== undefined) return { side: "head", line: added };
    // A deletion can change how untouched head lines parse. Find the removed
    // line by its position in that head range, then cite it on the base side.
    const removed = changedLineInRange(file.diff, "base", line, end, "head");
    if (removed !== undefined) return { side: "base", line: removed };
    // An insertion can split the old node, leaving the new node above the gap.
    const inserted = changedLineInRange(
      file.diff,
      "head",
      baseLine,
      baseEndLine,
      "base",
    );
    if (inserted !== undefined && inserted <= boundary)
      return { side: "head", line: inserted };
    return { side: "head", line };
  }

  // Inline HTML can affect the document outside its Markdown table cell.
  if (statusChange) {
    if (
      !maskRenderedStatus(base, statusChange.before) ||
      !maskRenderedStatus(head, statusChange.after) ||
      !preservesHtmlChildren(
        base.rendered.children,
        head.rendered.children,
        "exact",
      ) ||
      !isDeepStrictEqual(
        renderedAnchorTargets(base),
        renderedAnchorTargets(head),
      )
    )
      return { side: "head", line: statusChange.after.edit.line };
  } else {
    const literalEdit = changedLiteralHtml(file.diff, base, head, boundary);
    if (literalEdit) return literalEdit;
    // Heading slugs can change even when consecutive spaces render as one.
    for (const [index, heading] of base.headings.entries()) {
      const next = head.headings[index];
      if (next && heading.anchor !== next.anchor)
        return { side: "head", line: next.line };
    }
  }
}

/** A hard break can split a text node whose opening line is unrelated to the change. */
function changedHardBreak(
  diff: string,
  base: Root,
  head: Root,
  baseLines: readonly string[],
  headLines: readonly string[],
  boundary: number,
): LineEvidence | undefined {
  const breaks = (tree: Root, lines: readonly string[], lastLine: number) => {
    let offset = 0;
    const lineEnds = lines.map((line) => (offset += line.length));
    const positions = new Map<number, number>();
    visit(tree, "break", (node) => {
      const line = node.position?.start.line;
      if (line === undefined || line > lastLine) return;
      // The end of the compact line identifies the break even after rewrapping.
      const end = lineEnds[line - 1];
      if (end !== undefined) positions.set(end, line);
    });
    return positions;
  };
  const old = breaks(base, baseLines, baseLines.length);
  const next = breaks(head, headLines, boundary);
  for (const [offset, line] of next) {
    if (!old.has(offset) && changedLineInRange(diff, "head", line, line))
      return { side: "head", line };
  }
  for (const [offset, line] of old) {
    if (!next.has(offset) && changedLineInRange(diff, "base", line, line))
      return { side: "base", line };
  }
}

/** A whole-line deletion can shift an intact suffix up, even if an append follows it. */
function retainsSuffixAfterRemoval(
  baseLines: readonly string[],
  baseLine: number,
  before: string,
  after: string,
): boolean {
  const start = baseLines
    .slice(0, baseLine - 1)
    .reduce((offset, line) => offset + line.length, 0);
  let suffix = start + (baseLines[baseLine - 1]?.length ?? 0);
  for (const line of baseLines.slice(baseLine)) {
    if (
      line !== "" &&
      after.startsWith(line, start) &&
      after.startsWith(before.slice(suffix), start)
    )
      return true;
    suffix += line.length;
  }
  return false;
}

function changedLineInRange(
  diff: string,
  side: Snapshot,
  start: number,
  end: number,
  rangeSide = side,
): number | undefined {
  const marker = side === "base" ? "-" : "+";
  let lines: Record<Snapshot, number> | undefined;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) lines = undefined;
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) lines = { base: Number(hunk[1]), head: Number(hunk[2]) };
    else if (lines) {
      const at = lines[rangeSide];
      if (line.startsWith(marker) && at >= start && at <= end)
        return lines[side];
      if (line.startsWith("-") || line.startsWith(" ")) lines.base++;
      if (line.startsWith("+") || line.startsWith(" ")) lines.head++;
    }
  }
}

const literalHtml = new Set([
  "iframe",
  "listing",
  "noembed",
  "noframes",
  "plaintext",
  "pre",
  "script",
  "style",
  "textarea",
  "xmp",
]);
const collapseWhitespace = (text: string) => text.replace(/[ \t\r\n]+/g, " ");
const normalizeLineEndings = (text: string) => text.replace(/\r\n?/g, "\n");

/** Match literal Markdown text and discarded initial newlines to the rendered tree. */
function structureSnapshot(
  doc: ReturnType<typeof parseMarkdown>,
  source: string,
): StructureSnapshot {
  const literal = new Set<number>();
  const openers = new Map<number, RenderedElement>();
  visit(doc.rendered, "element", (node) => {
    if (!literalHtml.has(node.tagName)) return;
    const { start } = node.position ?? {};
    const offset = start?.offset;
    if (
      offset !== undefined &&
      (node.tagName === "pre" || node.tagName === "listing")
    )
      openers.set(offset, node);
    visit(node, "text", (text) => {
      const { start } = text.position ?? {};
      const offset = start?.offset;
      if (offset !== undefined) literal.add(offset);
    });
  });
  const discardedNewlines = new Set<number>();
  visit(doc.tree, "text", (node, index, parent) => {
    const value = normalizeLineEndings(node.value);
    if (!value.startsWith("\n") || !node.position || !parent || !index) return;
    const { start, end } = node.position;
    const previous = parent.children[index - 1];
    if (
      start.offset === undefined ||
      end.offset === undefined ||
      previous?.type !== "html" ||
      previous.position?.end.offset !== start.offset
    )
      return;
    const rendered = openers.get(previous.position.start.offset ?? -1);
    if (!rendered) return;
    const first = rendered.children.at(0);
    const { start: firstStart, end: firstEnd } = first?.position ?? {};
    // The entire node may disappear, or the renderer may drop only its first
    // character. Verify its position so merged text is not mistaken for it.
    const discarded =
      value === "\n"
        ? !first || (firstStart?.offset ?? -1) >= end.offset
        : first?.type === "text" &&
          firstStart?.offset === start.offset &&
          firstEnd?.offset === end.offset &&
          normalizeLineEndings(first.value) === value.slice(1);
    if (discarded) discardedNewlines.add(start.offset);
  });
  return { source, literal, discardedNewlines };
}

/** The rendered document retains literal nesting even across Markdown blocks. */
function changedLiteralHtml(
  diff: string,
  base: ReturnType<typeof parseMarkdown>,
  head: ReturnType<typeof parseMarkdown>,
  boundary: number,
): LineEvidence | undefined {
  const literalElements = (doc: ReturnType<typeof parseMarkdown>) => {
    const elements: RenderedElement[] = [];
    visit(doc.rendered, "element", (node) => {
      if (literalHtml.has(node.tagName)) elements.push(node);
    });
    return elements;
  };
  const next = literalElements(head);
  for (const [index, old] of literalElements(base).entries()) {
    const node = next[index];
    const position = node?.position;
    if (!node || !position || position.start.line > boundary) continue;
    if (preservesHtmlChildren(old.children, node.children, "exact", true))
      continue;
    const end = Math.min(position.end.line, boundary);
    const line = changedLineInRange(diff, "head", position.start.line, end);
    if (line !== undefined) return { side: "head", line };
    const removed = changedLineInRange(
      diff,
      "base",
      position.start.line,
      end,
      "head",
    );
    if (removed !== undefined) return { side: "base", line: removed };
    return { side: "head", line: position.start.line };
  }
}

/** Tokenize through the append, comparing only the original prefix. */
function htmlTokens(source: string, prefixEnd = source.length) {
  // An inline closing tag can be its own Markdown node, without its opener.
  const closing = /^<\/([a-z][\w:-]*)[ \t\r\n]*>$/i.exec(source);
  if (closing) return [["close", closing[1]]];

  const tokens: unknown[] = [];
  const elements: { name: string; literal: boolean }[] = [];
  let offset = 0;
  let discardNewlineAt = -1;
  function pushToken(token: unknown, end = parser.endIndex + 1) {
    const start = parser.startIndex;
    if (start < prefixEnd && end <= prefixEnd) {
      tokens.push(source.slice(offset, start), token);
      offset = end;
    }
  }
  const parser = new Parser(
    {
      onopentag(name, attributes, implied) {
        if (!implied) {
          const selfClosing = source[parser.endIndex - 1] === "/";
          pushToken(["open", name, attributes, selfClosing]);
          elements.push({ name, literal: literalHtml.has(name) });
          if (name === "pre" || name === "listing")
            discardNewlineAt = parser.endIndex + 1;
        }
      },
      onclosetag(name, implied) {
        if (!implied) pushToken(["close", name]);
        if (parser.endIndex < source.length && elements.at(-1)?.name === name)
          elements.pop();
      },
      oncomment() {
        if (source.slice(parser.endIndex - 2, parser.endIndex + 1) === "-->")
          pushToken(source.slice(parser.startIndex, parser.endIndex + 1));
      },
      ontext(text) {
        const skip =
          discardNewlineAt === parser.startIndex && text.startsWith("\n")
            ? 1
            : 0;
        const prefix = text.slice(
          skip,
          Math.max(skip, prefixEnd - parser.startIndex),
        );
        if (prefix === "" && skip === 1 && discardNewlineAt < prefixEnd) {
          offset = discardNewlineAt + 1;
          return;
        }
        pushToken(
          elements.some(({ literal }) => literal)
            ? prefix
            : collapseWhitespace(prefix),
          Math.min(parser.endIndex + 1, prefixEnd),
        );
      },
    },
    { decodeEntities: false },
  );
  parser.end(source);
  tokens.push(source.slice(offset, prefixEnd));
  return tokens;
}

function renderHtmlFragment(value: string) {
  // `raw` preserves the input root for fragments.
  return raw({
    type: "root",
    children: [{ type: "raw", value: filterHtmlTags(value) }],
  }) as Extract<ReturnType<typeof raw>, { type: "root" }>;
}

type HtmlChildren = ReturnType<typeof parseMarkdown>["rendered"]["children"];
type RenderedElement = Extract<HtmlChildren[number], { type: "element" }>;

/** An append can add siblings within an existing list or table. */
function preservesHtmlChildren(
  before: HtmlChildren,
  after: HtmlChildren,
  mode: "prefix" | "exact" = "prefix",
  literal = false,
): boolean {
  const content = (children: HtmlChildren) =>
    literal
      ? children
      : children.filter(
          (node) => node.type !== "text" || !/^[ \t\r\n]*$/.test(node.value),
        );
  const old = content(before);
  const next = content(after);
  if ((mode === "exact" || literal) && old.length !== next.length) return false;
  return old.every((node, index) => {
    const other = next[index];
    if (node.type !== other?.type) return false;
    if (node.type === "element" && other.type === "element")
      return (
        node.tagName === other.tagName &&
        isDeepStrictEqual(node.properties, other.properties) &&
        preservesHtmlChildren(
          node.children,
          other.children,
          mode,
          literal || literalHtml.has(node.tagName),
        )
      );
    if (node.type === "text" && other.type === "text") {
      if (literal)
        return (
          normalizeLineEndings(node.value) === normalizeLineEndings(other.value)
        );
      return (
        collapseWhitespace(node.value).replace(/ $/, "") ===
        collapseWhitespace(other.value).replace(/ $/, "")
      );
    }
    const oldFields = { ...node };
    const newFields = { ...other };
    delete oldFields.position;
    delete newFields.position;
    return isDeepStrictEqual(oldFields, newFields);
  });
}

function originalLines(value: string, extraLines: number): string {
  if (extraLines <= 0) return value;
  const endings = [...value.matchAll(/\r\n|\r|\n/g)];
  const boundary = endings.at(-extraLines)?.index;
  return boundary === undefined ? "" : value.slice(0, boundary);
}

type StructureEdit =
  | (LineEvidence & { side: "base" })
  | (LineEvidence & {
      side: "head";
      baseLine: number;
      baseEndLine: number;
      payload?: Record<Snapshot, number | undefined>;
    });

interface StructureSnapshot {
  source: string;
  literal: ReadonlySet<number>;
  discardedNewlines: ReadonlySet<number>;
}

interface StructureContext {
  boundary: number;
  base: StructureSnapshot;
  head: StructureSnapshot;
}

function codePayloadLine(node: Code, source: string, index: number) {
  const start = node.position?.start;
  if (start?.offset === undefined) return;
  // Fenced nodes start at the fence. Indented code starts at its indentation.
  const fenced =
    source.startsWith("```", start.offset) ||
    source.startsWith("~~~", start.offset);
  return start.line + Number(fenced) + index;
}

/** A blank line can split a raw HTML block in Markdown without splitting its HTML. */
function joinAdjacentHtml(children: readonly Nodes[]): Nodes[] {
  const joined: Nodes[] = [];
  for (const child of children) {
    const previous = joined.at(-1);
    if (
      child.type === "html" &&
      child.position &&
      previous?.type === "html" &&
      previous.position &&
      child.position.start.line > previous.position.end.line
    ) {
      const gap = child.position.start.line - previous.position.end.line;
      joined[joined.length - 1] = {
        type: "html",
        value: previous.value + "\n".repeat(gap) + child.value,
        position: { start: previous.position.start, end: child.position.end },
      };
    } else {
      joined.push(child);
    }
  }
  return joined;
}

function structureChildren(
  children: readonly Nodes[],
  snapshot: StructureSnapshot,
) {
  return joinAdjacentHtml(children).filter(
    (node) =>
      node.type !== "text" ||
      normalizeLineEndings(node.value) !== "\n" ||
      !snapshot.discardedNewlines.has(node.position?.start.offset ?? -1),
  );
}

function changedStructure(
  base: Nodes,
  head: Nodes,
  context: StructureContext,
): StructureEdit | undefined {
  const { boundary } = context;
  const oldFields = { ...base };
  const newFields = { ...head };
  const headLine = head.position?.start.line ?? 1;
  delete oldFields.position;
  delete newFields.position;
  // Reference resolution uses the normalized identifier, not the source label.
  if ("label" in oldFields) delete oldFields.label;
  if ("label" in newFields) delete newFields.label;
  const edit = {
    side: "head",
    line: headLine,
    endLine: head.position?.end.line ?? headLine,
    baseLine: base.position?.start.line ?? 1,
    baseEndLine: base.position?.end.line ?? 1,
  } as const;
  if (base.type !== head.type) return edit;
  const extraLines = edit.endLine - boundary;
  if (base.type === "html" && head.type === "html") {
    if (base.value === head.value) return;
    // HTML normalizes CRLF and CR before tokenization, including in <pre>.
    const old = normalizeLineEndings(base.value);
    const html = normalizeLineEndings(head.value);
    const next = htmlTokens(html, originalLines(html, extraLines).length);
    if (
      isDeepStrictEqual(htmlTokens(old), next) &&
      (extraLines <= 0 ||
        preservesHtmlChildren(
          renderHtmlFragment(old).children,
          renderHtmlFragment(html).children,
        ))
    )
      return;
    return edit;
  }
  if (base.type === "text" && head.type === "text") {
    // An appended soft line can extend the last paragraph without editing it.
    const original = originalLines(head.value, extraLines);
    const oldOffset = base.position?.start.offset ?? -1;
    const newOffset = head.position?.start.offset ?? -1;
    if (
      context.base.literal.has(oldOffset) ||
      context.head.literal.has(newOffset)
    ) {
      const old = normalizeLineEndings(base.value);
      const next = normalizeLineEndings(original);
      return old.slice(
        Number(context.base.discardedNewlines.has(oldOffset)),
      ) === next.slice(Number(context.head.discardedNewlines.has(newOffset)))
        ? undefined
        : edit;
    }
    return collapseWhitespace(base.value) === collapseWhitespace(original)
      ? undefined
      : edit;
  }
  if ("children" in oldFields && "children" in newFields) {
    const { children: baseChildren, ...oldProps } = oldFields;
    const { children: headChildren, ...newProps } = newFields;
    if (!isDeepStrictEqual(oldProps, newProps)) return edit;
    const oldChildren = structureChildren(baseChildren, context.base);
    const newChildren = structureChildren(headChildren, context.head);
    for (const [index, child] of oldChildren.entries()) {
      const next = newChildren[index];
      if (!next) return { side: "base", line: child.position?.start.line ?? 1 };
      const change = changedStructure(child, next, context);
      if (change) return change;
    }
    const extra = newChildren[oldChildren.length];
    const position = extra?.position;
    if (position && position.start.line <= boundary) {
      const { start, end } = position;
      // Text after inline markup can begin at the preceding soft newline.
      if (
        extra.type === "text" &&
        end.line > boundary &&
        !context.head.literal.has(start.offset ?? -1) &&
        /^[ \t\r\n]*$/.test(originalLines(extra.value, end.line - boundary))
      )
        return;
      return { ...edit, line: start.line, endLine: start.line };
    }
    return;
  }
  // The parser preserves code line endings, but rendered code normalizes them.
  if (base.type === "code" && head.type === "code") {
    // The renderer uses the language and code, but does not render metadata.
    // The compact source comparison still checks its non-whitespace content.
    if (base.lang !== head.lang) return { ...edit, endLine: headLine };
    const old = normalizeLineEndings(base.value).split("\n");
    const next = normalizeLineEndings(head.value).split("\n");
    const index = old.findIndex((line, at) => line !== next[at]);
    if (index === -1 && old.length === next.length) return;
    const changed = index === -1 ? old.length : index;
    return {
      ...edit,
      payload: {
        base:
          changed < old.length
            ? codePayloadLine(base, context.base.source, changed)
            : undefined,
        head:
          changed < next.length
            ? codePayloadLine(head, context.head.source, changed)
            : undefined,
      },
    };
  }
  if (!isDeepStrictEqual(oldFields, newFields)) return edit;
}
