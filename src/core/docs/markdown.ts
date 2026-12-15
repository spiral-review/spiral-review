import GithubSlugger from "github-slugger";
import { Parser } from "htmlparser2";
import type { Definition, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { toString } from "mdast-util-to-string";
import { gfm } from "micromark-extension-gfm";
import { visit } from "unist-util-visit";

/** Inclusive, one-based source lines. */
interface SourceLines {
  line: number;
  endLine: number;
}

interface MarkdownHeading extends SourceLines {
  depth: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
  anchor: string;
}

interface MarkdownTable extends SourceLines {
  /** The header is the first row. The delimiter is not a row. */
  rows: { line: number; cells: string[] }[];
}

interface MarkdownLink extends SourceLines {
  url: string;
  image: boolean;
  /** Reference links have a separate range where their destination is written. */
  definition?: SourceLines;
}

interface ParsedMarkdown {
  tree: Root;
  headings: MarkdownHeading[];
  /** Heading slugs and explicit HTML IDs, mapped to their first source line. */
  anchors: ReadonlyMap<string, number>;
  tables: MarkdownTable[];
  links: MarkdownLink[];
}

function sourceLines(position: NonNullable<Root["position"]>): SourceLines {
  return { line: position.start.line, endLine: position.end.line };
}

function readHtmlIds(
  html: string,
  startLine: number,
  addAnchor: (id: string, line: number) => void,
): void {
  let line = startLine;
  let previousOffset = 0;
  const parser = new Parser({
    onopentag(_tag, attributes) {
      if (!attributes.id) return;
      const offset = parser.startIndex;
      line += (html.slice(previousOffset, offset).match(/\r\n|\r|\n/g) ?? [])
        .length;
      previousOffset = offset;
      addAnchor(attributes.id, line);
    },
  });
  parser.end(html);
}

function isLocal(url: string): boolean {
  return !/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(url);
}

/** Read the committed Markdown text; resolving local destinations is up to the caller. */
export function parseMarkdown(source: string): ParsedMarkdown {
  const tree = fromMarkdown(source, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  const definitions = new Map<string, Definition>();
  visit(tree, "definition", (node) => {
    if (!definitions.has(node.identifier))
      definitions.set(node.identifier, node);
  });

  const slugger = new GithubSlugger();
  const headings: MarkdownHeading[] = [];
  const anchors = new Map<string, number>();
  const tables: MarkdownTable[] = [];
  const links: MarkdownLink[] = [];
  const addAnchor = (id: string, line: number): void => {
    if (!anchors.has(id)) anchors.set(id, line);
  };

  visit(tree, (node) => {
    if (!node.position) return;
    const lines = sourceLines(node.position);
    switch (node.type) {
      case "heading": {
        const text = toString(node, {
          includeHtml: false,
          includeImageAlt: false,
        });
        const anchor = slugger.slug(text);
        headings.push({ ...lines, depth: node.depth, text, anchor });
        addAnchor(anchor, lines.line);
        break;
      }
      case "html":
        readHtmlIds(node.value, lines.line, addAnchor);
        break;
      case "table": {
        const rows: MarkdownTable["rows"] = [];
        for (const row of node.children) {
          if (!row.position) continue;
          rows.push({
            line: row.position.start.line,
            cells: row.children.map((cell) =>
              toString(cell, { includeHtml: false }),
            ),
          });
        }
        tables.push({ ...lines, rows });
        break;
      }
      case "link":
      case "image":
        if (isLocal(node.url))
          links.push({ ...lines, url: node.url, image: node.type === "image" });
        break;
      case "linkReference":
      case "imageReference": {
        const definition = definitions.get(node.identifier);
        if (definition?.position && isLocal(definition.url)) {
          links.push({
            ...lines,
            url: definition.url,
            image: node.type === "imageReference",
            definition: sourceLines(definition.position),
          });
        }
        break;
      }
    }
  });

  return { tree, headings, anchors, tables, links };
}
