import GithubSlugger from "github-slugger";
import { raw } from "hast-util-raw";
import { defaultSchema } from "hast-util-sanitize";
import { toString } from "hast-util-to-string";
import { Parser } from "htmlparser2";
import type { Definition, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { toHast } from "mdast-util-to-hast";
import { gfm } from "micromark-extension-gfm";
import { visit } from "unist-util-visit";
import { VFile } from "vfile";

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
  rendered: RenderedMarkdown;
  /** Resolved anchors attached to their first rendered target. */
  anchorsByElement: ReadonlyMap<RenderedElement, readonly string[]>;
  headings: MarkdownHeading[];
  /** Heading slugs and explicit HTML IDs, mapped to their first source line. */
  anchors: ReadonlyMap<string, number>;
  tables: MarkdownTable[];
  links: MarkdownLink[];
}

type RenderedMarkdown = Extract<ReturnType<typeof raw>, { type: "root" }>;
type RenderedElement = Extract<
  RenderedMarkdown["children"][number],
  { type: "element" }
>;

function sourceLines(position: NonNullable<Root["position"]>): SourceLines {
  return { line: position.start.line, endLine: position.end.line };
}

const htmlTags = new Set(defaultSchema.tagNames);
// The schema also permits inputs generated for GFM task lists; raw inputs are stripped.
htmlTags.delete("input");
// GitHub preserves these tags, which are absent from the bundled schema.
htmlTags.add("mark");
htmlTags.add("video");

// GFM escapes these tag openers before parsing HTML, including closing tags.
// Escaping does not change the line numbers used for attribute evidence.
const gfmTagFilter =
  /<(?=\/?(?:iframe|noembed|noframes|plaintext|script|style|title|textarea|xmp)[\t\n\f\r />])/gi;

export function filterHtmlTags(html: string): string {
  return html.replace(gfmTagFilter, "&lt;");
}

const headingDepths = new Map<string, MarkdownHeading["depth"]>([
  ["h1", 1],
  ["h2", 2],
  ["h3", 3],
  ["h4", 4],
  ["h5", 5],
  ["h6", 6],
]);

type HtmlAttributes = Map<string, SourceLines & { value: string }>;

function locationKey(line: number, offset: number, tag: string): string {
  return `${String(line)}:${String(offset)}:${tag}`;
}

function readHtmlAttributes(
  html: string,
  startLine: number,
  startOffset: number,
  locations: Map<string, HtmlAttributes>,
): void {
  let line = startLine;
  let previousOffset = 0;
  let attributes: HtmlAttributes = new Map();

  function lineAt(offset: number): number {
    line += (html.slice(previousOffset, offset).match(/\r\n|\r|\n/g) ?? [])
      .length;
    previousOffset = offset;
    return line;
  }

  const parser = new Parser({
    onopentagname(tag) {
      attributes = new Map();
      const offset = parser.startIndex;
      locations.set(
        locationKey(lineAt(offset), startOffset + offset, tag),
        attributes,
      );
    },
    onattribute(name, value) {
      if (
        name !== "id" &&
        name !== "href" &&
        name !== "src" &&
        name !== "srcset"
      )
        return;
      if (attributes.has(name)) return;
      attributes.set(name, {
        value,
        line: lineAt(parser.startIndex),
        endLine: lineAt(parser.endIndex),
      });
    },
  });
  parser.end(html);
}

function readHtmlLink(
  tag: string,
  parentTag: string | undefined,
  attributes: HtmlAttributes,
): MarkdownLink | undefined {
  if (tag === "source" && parentTag === "picture") {
    const srcset = attributes.get("srcset");
    // GitHub retains only the first candidate; its descriptor is not part of the URL.
    const url = srcset?.value.trim().split(/[,\t\n\f\r ]/, 1)[0];
    if (srcset && url && isLocal(url)) {
      return { url, image: true, line: srcset.line, endLine: srcset.endLine };
    }
    return;
  }
  if (tag !== "a" && tag !== "img") return;
  const image = tag === "img";
  const destination = attributes.get(image ? "src" : "href");
  if (destination && isLocal(destination.value)) {
    return {
      url: destination.value,
      image,
      line: destination.line,
      endLine: destination.endLine,
    };
  }
}

function isLocal(url: string): boolean {
  return !/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(
    url.replace(/[\t\r\n]/g, "").trimStart(),
  );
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
  const projected = toHast(tree, { allowDangerousHtml: true });
  const htmlAttributes = new Map<string, HtmlAttributes>();
  visit(projected, "raw", (node) => {
    node.value = filterHtmlTags(node.value);
    const start = node.position?.start;
    if (start?.offset !== undefined) {
      readHtmlAttributes(node.value, start.line, start.offset, htmlAttributes);
    }
  });
  // Parse the whole rendered tree so inline HTML fragments share their real
  // nesting. Match opening tags back to the tokenizer's attribute ranges.
  // `raw` preserves the input root for a Markdown document.
  const rendered = raw(projected, {
    file: new VFile(source),
  }) as ParsedMarkdown["rendered"];
  const slugger = new GithubSlugger();
  const headings: MarkdownHeading[] = [];
  const anchors = new Map<string, number>();
  const anchorsByElement = new Map<RenderedElement, string[]>();
  const tables: MarkdownTable[] = [];
  const links: MarkdownLink[] = [];
  const addAnchor = (node: RenderedElement, id: string, line: number): void => {
    if (anchors.has(id)) return;
    anchors.set(id, line);
    const ids = anchorsByElement.get(node) ?? [];
    ids.push(id);
    anchorsByElement.set(node, ids);
  };

  visit(rendered, "element", (node, _index, parent) => {
    if (!node.position) return;
    const lines = sourceLines(node.position);
    const { offset } = node.position.start;
    const attributes =
      offset === undefined
        ? undefined
        : htmlAttributes.get(locationKey(lines.line, offset, node.tagName));
    if (attributes && htmlTags.has(node.tagName)) {
      const id = attributes.get("id");
      if (id?.value) addAnchor(node, id.value, id.line);
      const link = readHtmlLink(
        node.tagName,
        parent?.type === "element" ? parent.tagName : undefined,
        attributes,
      );
      if (link) links.push(link);
    }

    const depth = headingDepths.get(node.tagName);
    if (depth !== undefined) {
      const renderedText = toString(node).replace(/[ \t]*\r?\n[ \t]*/g, " ");
      const text = renderedText.trim();
      // Markdown removes delimiter whitespace, but an inline comment can leave
      // spaces in the rendered heading that GitHub preserves in its slug.
      const anchor = slugger.slug(attributes ? text : renderedText);
      headings.push({ ...lines, depth, text, anchor });
      addAnchor(node, anchor, lines.line);
    } else if (node.tagName === "table" && !attributes) {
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
      const link = offset === undefined ? undefined : markdownLinks.get(offset);
      if (link) links.push(link);
    }
  });

  return { tree, rendered, headings, anchors, anchorsByElement, tables, links };
}
