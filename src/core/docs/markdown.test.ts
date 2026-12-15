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
        "`[inline](missing.md) <a id='fake-inline' href='missing.md'>` and \\[escaped](missing.md)",
        "",
        "~~~md",
        "# Fake Heading",
        "![image](missing.png)",
        "[ref]: missing.md",
        "<div id='fake-block'><img src='missing.png'></div>",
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
  it("locates rendered HTML links and images at their destination attributes", () => {
    const doc = parseMarkdown(
      [
        'An <a href="./one.md">inline link</a>.',
        "",
        "<div>",
        "  <a",
        "    href=",
        '    "./two.md?a=1&amp;b=2"',
        "  >two</a>",
        '  <img src="./three.png" alt="three">',
        '  <img src="//example.com/four.png" alt="four">',
        '  <!-- <a href="missing.md">ignored</a> -->',
        "</div>",
        "",
        "> <a",
        ">   id='nested-id'",
        ">   href='nested.md'>nested</a>",
      ].join("\r\n"),
    );

    expect(doc.links).toEqual([
      { url: "./one.md", image: false, line: 1, endLine: 1 },
      { url: "./two.md?a=1&b=2", image: false, line: 5, endLine: 6 },
      { url: "./three.png", image: true, line: 8, endLine: 8 },
      { url: "nested.md", image: false, line: 15, endLine: 15 },
    ]);
    expect(doc.anchors.get("nested-id")).toBe(14);
  });

  it("excludes escaped or stripped HTML elements from links and anchors", () => {
    const doc = parseMarkdown(
      [
        '<style id="style-id"><a href="still-visible.md" id="visible-id">visible</a></style>',
        "",
        '<script id="script-id">example</script>',
        "",
        '<button id="button-id">button</button> <span id="span-id">ok</span>',
        "",
        '<iframe id="frame-id" src="missing.md"></iframe>',
      ].join("\n"),
    );

    expect([...doc.anchors]).toEqual([
      ["visible-id", 1],
      ["span-id", 5],
    ]);
    expect(doc.links).toEqual([
      { url: "still-visible.md", image: false, line: 1, endLine: 1 },
    ]);
  });

  it("indexes only rendered table cells and footnotes", () => {
    const doc = parseMarkdown(
      [
        "| A | B |",
        "| - | - |",
        "| a | [visible](cell.md) | [hidden](extra.md) <span id='extra'> |",
        "",
        "A note.[^used]",
        "",
        "[^unused]: [hidden](unused.md) and <a id='unused-id'></a>",
        "",
        "    ## Hidden",
        "",
        "[^used]: [visible](used.md)",
        "",
        "    ## Visible",
      ].join("\n"),
    );

    expect(doc.tables[0]?.rows).toEqual([
      { line: 1, cells: ["A", "B"] },
      { line: 3, cells: ["a", "visible"] },
    ]);
    expect(doc.links).toEqual([
      { url: "cell.md", image: false, line: 3, endLine: 3 },
      { url: "used.md", image: false, line: 11, endLine: 11 },
    ]);
    expect(doc.headings).toEqual([
      { depth: 2, text: "Visible", anchor: "visible", line: 13, endLine: 13 },
    ]);
    expect([...doc.anchors]).toEqual([["visible", 13]]);
  });
});
