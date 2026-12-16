import { isDeepStrictEqual } from "node:util";
import { Parser } from "htmlparser2";
import type { ListItem, Nodes, Root, TableCell } from "mdast";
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
import { ADRS, matchesAny, PLANS, PRDS } from "../loops.js";
import { parseMarkdown } from "./markdown.js";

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

function statusCell(
  doc: ReturnType<typeof parseMarkdown>,
): TableCell | undefined {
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
  if (column !== undefined && column >= 0)
    return table.children[1]?.children[column];
}

function executionChunks(doc: ReturnType<typeof parseMarkdown>): ListItem[] {
  const headings = new Map(doc.headings.map(({ line, text }) => [line, text]));
  const chunks: ListItem[] = [];
  let inExecution = false;
  for (const node of doc.tree.children) {
    if (node.type === "heading" && node.depth <= 2) {
      const label = headings.get(node.position?.start.line ?? 0);
      inExecution = node.depth === 2 && label?.toLowerCase() === "execution";
    }
    if (!inExecution || node.type !== "list") continue;
    for (const item of node.children) {
      const paragraph = item.children[0];
      const label =
        paragraph?.type === "paragraph" ? paragraph.children[0] : undefined;
      if (
        typeof item.checked === "boolean" &&
        label?.type === "text" &&
        /^C\d+(?:\s|$)/.test(label.value)
      )
        chunks.push(item);
    }
  }
  return chunks;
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
  if (policy === "adr") {
    const oldCell = statusCell(base);
    const newCell = statusCell(head);
    if (oldCell && newCell) {
      for (const [cell, edits] of [
        [oldCell, baseEdits],
        [newCell, headEdits],
      ] as const) {
        const { start, end } = cell.position ?? {};
        if (start && end) {
          edits.push({
            line: start.line,
            startColumn: start.column,
            endColumn: end.column,
            value: "|StatusValue|",
          });
          cell.children = [];
        }
      }
    }
  } else if (policy === "plan") {
    const oldItems = executionChunks(base);
    for (const [index, item] of executionChunks(head).entries()) {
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

  const shapeEdit = changedStructure(base.tree, head.tree, boundary);
  if (shapeEdit) {
    const { side, line, endLine = line } = shapeEdit;
    const changedLine =
      side === "head"
        ? changedLineInRange(file.diff, side, line, Math.min(endLine, boundary))
        : undefined;
    return { side, line: changedLine ?? line };
  }

  // Heading slugs can change even when consecutive spaces render as one.
  for (const [index, heading] of base.headings.entries()) {
    const next = head.headings[index];
    if (next && heading.anchor !== next.anchor)
      return { side: "head", line: next.line };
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
): number | undefined {
  const marker = side === "base" ? "-" : "+";
  let number: number | undefined;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) number = undefined;
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) number = Number(hunk[side === "base" ? 1 : 2]);
    else if (number !== undefined) {
      if (line.startsWith(marker) && number >= start && number <= end)
        return number;
      if (line.startsWith(marker) || line.startsWith(" ")) number++;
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

/** Compare HTML tokens preserving attribute values and literal text. */
function htmlTokens(source: string): unknown[] {
  // An inline closing tag can be its own Markdown node, without its opener.
  const closing = /^<\/([a-z][\w:-]*)[ \t\r\n]*>$/i.exec(source);
  if (closing) return [["close", closing[1]]];

  const tokens: unknown[] = [];
  const elements: { name: string; literal: boolean }[] = [];
  let offset = 0;
  function pushToken(token: unknown) {
    tokens.push(source.slice(offset, parser.startIndex), token);
    offset = parser.endIndex + 1;
  }
  const parser = new Parser(
    {
      onopentag(name, attributes, implied) {
        if (!implied) {
          const selfClosing = source[parser.endIndex - 1] === "/";
          pushToken(["open", name, attributes, selfClosing]);
          elements.push({ name, literal: literalHtml.has(name) });
        }
      },
      onclosetag(name, implied) {
        if (!implied) pushToken(["close", name]);
        if (elements.at(-1)?.name === name) elements.pop();
      },
      ontext(text) {
        pushToken(
          elements.some(({ literal }) => literal)
            ? text
            : collapseWhitespace(text),
        );
      },
    },
    { decodeEntities: false },
  );
  parser.end(source);
  tokens.push(source.slice(offset));
  return tokens;
}

function changedStructure(
  base: Nodes,
  head: Nodes,
  boundary: number,
): LineEvidence | undefined {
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
  } as const;
  if (base.type !== head.type) return edit;
  if (base.type === "html" && head.type === "html") {
    return base.value === head.value ||
      isDeepStrictEqual(htmlTokens(base.value), htmlTokens(head.value))
      ? undefined
      : edit;
  }
  if (base.type === "text" && head.type === "text") {
    // An appended soft line can extend the last paragraph without editing it.
    const extraLines = Math.max(
      0,
      (head.position?.end.line ?? boundary) - boundary,
    );
    const original =
      extraLines === 0
        ? head.value
        : head.value.split("\n").slice(0, -extraLines).join("\n");
    return collapseWhitespace(base.value) === collapseWhitespace(original)
      ? undefined
      : edit;
  }
  if ("children" in oldFields && "children" in newFields) {
    const { children: oldChildren, ...oldProps } = oldFields;
    const { children: newChildren, ...newProps } = newFields;
    if (!isDeepStrictEqual(oldProps, newProps)) return edit;
    for (const [index, child] of oldChildren.entries()) {
      const next = newChildren[index];
      if (!next) return { side: "base", line: child.position?.start.line ?? 1 };
      const change = changedStructure(child, next, boundary);
      if (change) return change;
    }
    const extra = newChildren[oldChildren.length]?.position?.start.line;
    if (extra !== undefined && extra <= boundary)
      return { side: "head", line: extra };
    return;
  }
  if (!isDeepStrictEqual(oldFields, newFields)) return edit;
}
