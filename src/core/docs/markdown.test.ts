import { describe, expect, it } from "vitest";
import { parseMarkdown } from "./markdown.js";

describe("parseMarkdown", () => {
  it("reads ATX and Setext headings and assigns GitHub anchors in document order", () => {
    const doc = parseMarkdown(
      [
        "# **Hello**, `World`! &amp; Café",
        "",
        "Repeat",
        "------",
        "## Repeat-1",
        "## Repeat",
        "> ### REPEAT",
        "## Before <em>and</em> after",
      ].join("\n"),
    );

    expect(doc.headings).toEqual([
      {
        depth: 1,
        text: "Hello, World! & Café",
        anchor: "hello-world--café",
        line: 1,
        endLine: 1,
      },
      { depth: 2, text: "Repeat", anchor: "repeat", line: 3, endLine: 4 },
      { depth: 2, text: "Repeat-1", anchor: "repeat-1", line: 5, endLine: 5 },
      { depth: 2, text: "Repeat", anchor: "repeat-2", line: 6, endLine: 6 },
      { depth: 3, text: "REPEAT", anchor: "repeat-3", line: 7, endLine: 7 },
      {
        depth: 2,
        text: "Before and after",
        anchor: "before-and-after",
        line: 8,
        endLine: 8,
      },
    ]);
    expect([...doc.anchors]).toEqual(
      doc.headings.map(({ anchor, line }) => [anchor, line]),
    );
  });

  it("reads explicit HTML IDs with their original case and source lines", () => {
    const doc = parseMarkdown(
      [
        '<div data-id="no" title="id=\'also-no\'">',
        '  <span ID="Keep&amp;Case">one</span>',
        "  <!-- <span id='comment'> -->",
        "</div>",
        "",
        "Text <a id=inline-id></a> and &lt;a id=escaped&gt;.",
        "",
        '## With <a id="inside-heading"></a> an ID',
      ].join("\r\n"),
    );

    expect([...doc.anchors]).toEqual([
      ["Keep&Case", 2],
      ["inline-id", 6],
      ["with--an-id", 8],
      ["inside-heading", 8],
    ]);
  });

  it("reads GFM table rows, cell text and their source lines", () => {
    const doc = parseMarkdown(
      [
        "### Files to Modify",
        "",
        "| Path | Purpose |",
        "| :--- | ---: |",
        "| `src/file.ts` | **Read** A \\| B |",
        "| [doc](doc.md) | |",
      ].join("\n"),
    );

    expect(doc.tables).toEqual([
      {
        line: 3,
        endLine: 6,
        rows: [
          { line: 3, cells: ["Path", "Purpose"] },
          { line: 5, cells: ["src/file.ts", "Read A | B"] },
          { line: 6, cells: ["doc", ""] },
        ],
      },
    ]);
    expect(doc.links).toEqual([
      { url: "doc.md", image: false, line: 6, endLine: 6 },
    ]);
  });

  it("locates inline links and images, excluding external URLs", () => {
    const doc = parseMarkdown(
      [
        "See [one](./one.md#heading) and ![two](../two.png).",
        "[a multiline",
        'link](<path with spaces.md> "title")',
        "[local](#anchor) [empty]()",
        "[web](https://example.com) <https://example.com> www.example.com",
        "![cdn](//example.com/a.png) [email](MAILTO:docs@example.com)",
        "[uri](custom:thing) [root path](/docs/file.md)",
      ].join("\n"),
    );

    expect(doc.links).toEqual([
      { url: "./one.md#heading", image: false, line: 1, endLine: 1 },
      { url: "../two.png", image: true, line: 1, endLine: 1 },
      { url: "path with spaces.md", image: false, line: 2, endLine: 3 },
      { url: "#anchor", image: false, line: 4, endLine: 4 },
      { url: "", image: false, line: 4, endLine: 4 },
      { url: "/docs/file.md", image: false, line: 7, endLine: 7 },
    ]);
  });

  it("resolves full, collapsed and shortcut references to the first definition", () => {
    const doc = parseMarkdown(
      [
        "[With label][GuIdE] ![Diagram][] [guide]",
        "[unresolved] [remote]",
        "",
        "[guide]:",
        "  ../guide.md#start",
        '[diagram]: ./diagram.svg "diagram"',
        "[GUIDE]: ignored.md",
        "[remote]: https://example.com",
        "[unused]: missing.md",
      ].join("\n"),
    );

    expect(doc.links).toEqual([
      {
        url: "../guide.md#start",
        image: false,
        line: 1,
        endLine: 1,
        definition: { line: 4, endLine: 5 },
      },
      {
        url: "./diagram.svg",
        image: true,
        line: 1,
        endLine: 1,
        definition: { line: 6, endLine: 6 },
      },
      {
        url: "../guide.md#start",
        image: false,
        line: 1,
        endLine: 1,
        definition: { line: 4, endLine: 5 },
      },
    ]);
  });

  it("ignores Markdown and HTML lookalikes in code and escaped Markdown", () => {
    const doc = parseMarkdown(
      [
        "`[inline](missing.md) <a id='fake-inline'>` and \\[escaped](missing.md)",
        "",
        "~~~md",
        "# Fake Heading",
        "![image](missing.png)",
        "[ref]: missing.md",
        "<div id='fake-block'></div>",
        "~~~",
        "",
        "    [indented](missing.md)",
        "    <i id='fake-indent'></i>",
        "",
        "[ref] [real](README.md)",
      ].join("\n"),
    );

    expect(doc.headings).toEqual([]);
    expect(doc.tables).toEqual([]);
    expect(doc.anchors.size).toBe(0);
    expect(doc.links).toEqual([
      { url: "README.md", image: false, line: 13, endLine: 13 },
    ]);
  });
});
