import GithubSlugger from "github-slugger";
import { defaultSchema } from "hast-util-sanitize";
import { toString } from "hast-util-to-string";
import { Parser } from "htmlparser2";
import type { Definition, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { toHast } from "mdast-util-to-hast";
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

const htmlTags = new Set(defaultSchema.tagNames);
// The schema also permits inputs generated for GFM task lists; raw inputs are stripped.
htmlTags.delete("input");

// GFM escapes these tag openers before parsing HTML, including closing tags.
// Escaping does not change the line numbers used for attribute evidence.
const gfmTagFilter =
  /<(?=\/?(?:iframe|noembed|noframes|plaintext|script|style|title|textarea|xmp)[\t\n\f\r />])/gi;

const headingDepths = new Map<string, MarkdownHeading["depth"]>([
  ["h1", 1],
  ["h2", 2],
  ["h3", 3],
  ["h4", 4],
  ["h5", 5],
  ["h6", 6],
]);

function readHtmlLocations(
  html: string,
  startLine: number,
  addAnchor: (id: string, line: number) => void,
  links: MarkdownLink[],
): void {
  const filteredHtml = html.replace(gfmTagFilter, "&lt;");
  let line = startLine;
  let previousOffset = 0;
  const attributes = new Map<string, SourceLines & { value: string }>();

  function lineAt(offset: number): number {
    line += (
      filteredHtml.slice(previousOffset, offset).match(/\r\n|\r|\n/g) ?? []
    ).length;
    previousOffset = offset;
    return line;
  }

  const parser = new Parser({
    onopentagname() {
      attributes.clear();
    },
    onattribute(name, value) {
      if (name !== "id" && name !== "href" && name !== "src") return;
      if (attributes.has(name)) return;
      attributes.set(name, {
        value,
        line: lineAt(parser.startIndex),
        endLine: lineAt(parser.endIndex),
      });
    },
    onopentag(tag, _attributes, implied) {
      if (implied || !htmlTags.has(tag)) return;
      const id = attributes.get("id");
      if (id?.value) addAnchor(id.value, id.line);

      if (tag !== "a" && tag !== "img") return;
      const image = tag === "img";
      const destination = attributes.get(image ? "src" : "href");
      if (destination && isLocal(destination.value)) {
        links.push({
          url: destination.value,
          image,
          line: destination.line,
          endLine: destination.endLine,
        });
      }
    },
  });
  parser.end(filteredHtml);
}

function isLocal(url: string): boolean {
  return !/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(url);
}

function readMarkdownLinks(tree: Root): Map<number, MarkdownLink> {
  const definitions = new Map<string, Definition>();
  visit(tree, "definition", (node) => {
    if (!definitions.has(node.identifier))
      definitions.set(node.identifier, node);
  });

  const links = new Map<number, MarkdownLink>();
  visit(
    tree,
    ["link", "image", "linkReference", "imageReference"] as const,
    (node) => {
      const position = node.position;
      if (position?.start.offset === undefined) return;
      const lines = sourceLines(position);
      if (node.type === "link" || node.type === "image") {
        if (isLocal(node.url)) {
          links.set(position.start.offset, {
            ...lines,
            url: node.url,
            image: node.type === "image",
          });
        }
        return;
      }
      const definition = definitions.get(node.identifier);
      if (definition?.position && isLocal(definition.url)) {
        links.set(position.start.offset, {
          ...lines,
          url: definition.url,
          image: node.type === "imageReference",
          definition: sourceLines(definition.position),
        });
      }
    },
  );
  return links;
}

/** Read the committed Markdown text; resolving local destinations is up to the caller. */
export function parseMarkdown(source: string): ParsedMarkdown {
  const tree = fromMarkdown(source, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  const markdownLinks = readMarkdownLinks(tree);
  // Use the rendered structure to omit surplus table cells and unreferenced
  // footnotes. Keep the Markdown tree for original destinations and definitions.
  const rendered = toHast(tree, { allowDangerousHtml: true });
  const slugger = new GithubSlugger();
  const headings: MarkdownHeading[] = [];
  const anchors = new Map<string, number>();
  const tables: MarkdownTable[] = [];
  const links: MarkdownLink[] = [];
  const addAnchor = (id: string, line: number): void => {
    if (!anchors.has(id)) anchors.set(id, line);
  };

  visit(rendered, ["element", "raw"] as const, (node) => {
    if (!node.position) return;
    const lines = sourceLines(node.position);
    if (node.type === "raw") {
      readHtmlLocations(node.value, lines.line, addAnchor, links);
      return;
    }

    const depth = headingDepths.get(node.tagName);
    if (depth !== undefined) {
      const text = toString(node);
      const anchor = slugger.slug(text);
      headings.push({ ...lines, depth, text, anchor });
      addAnchor(anchor, lines.line);
    } else if (node.tagName === "table") {
      const rows: MarkdownTable["rows"] = [];
      visit(node, "element", (row) => {
        if (row.tagName === "tr" && row.position) {
          rows.push({
            line: row.position.start.line,
            cells: row.children
              .filter((child) => child.type === "element")
              .map(toString),
          });
        }
      });
      tables.push({ ...lines, rows });
    } else if (node.tagName === "a" || node.tagName === "img") {
      const offset = node.position.start.offset;
      const link = offset === undefined ? undefined : markdownLinks.get(offset);
      if (link) links.push(link);
    }
  });

  return { tree, headings, anchors, tables, links };
}
