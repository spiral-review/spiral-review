import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classify } from "../../index.js";
import { CONFIG_FILE, loadConfig } from "../config.js";
import { branchDiff, type BranchDiff } from "../git.js";
import { runDocsChecks, type DocsCheckInput } from "./checks.js";

const plan = "docs/plans/001_work.md";
const prd = "docs/prd/001_work.md";
const adr = "docs/adr/ADR-001_work.md";
const execution = "# Work\n\n## Execution\n\n- [ ] C01 — Work\n";
const amendment = "\n---\n\n## Amendments\n\nNew guidance.\n";
const adrText =
  "# Decision\n\n| **Creation Date** | **Status** |\n| :---: | :---: |\n| 2026-10-11 | Accepted |\n\n## Decision\n\nKeep it.\n";
const disable = '[docs]\ndisable_checks = ["immutable-doc"]\n';

let root: string;

const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8" });

function commit(files: Record<string, string | null>) {
  for (const [file, text] of Object.entries(files)) {
    if (text === null) {
      rmSync(join(root, file));
    } else {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
  }
  git("add", "-A");
  git("commit", "-qm", "snapshot");
}

async function snapshots() {
  return branchDiff(root, { base: "HEAD^" });
}

function checkInput(diff: BranchDiff): DocsCheckInput {
  return {
    files: diff.files,
    headFiles: git("ls-tree", "-r", "--name-only", diff.head)
      .trim()
      .split("\n"),
    agents: "",
    readCommitted(side, file) {
      const rev = side === "base" ? diff.mergeBase : diff.head;
      const entry = git("ls-tree", rev, "--", file);
      return entry === "" ? undefined : git("show", `${rev}:${file}`);
    },
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "spiral-checks-"));
  git("init", "-q");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.com");
  git("config", "commit.gpgsign", "false");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("immutable-doc", () => {
  it("reports edits above Amendments, earlier amendments, ADR decisions and deletions", async () => {
    const olderPrd = "nested/docs/prd/002_work.md";
    commit({
      [prd]: "# Work\n\nOriginal.",
      [olderPrd]: amendment,
      [adr]: adrText,
      [plan]: execution,
    });
    commit({
      [prd]: "# Work\n\nRevised." + amendment,
      [olderPrd]: amendment.replace("New guidance.", "Old guidance."),
      [adr]: adrText.replace("Keep it.", "Drop it."),
      [plan]: null,
    });
    const input = checkInput(await snapshots());
    const findings = runDocsChecks(input);
    expect(
      findings.map(({ file, line, quote }) => ({ file, line, quote })),
    ).toEqual([
      { file: adr, line: 9, quote: "Drop it." },
      { file: plan, line: 0, quote: "# Work" },
      { file: prd, line: 3, quote: "Revised." },
      { file: olderPrd, line: 6, quote: "Old guidance." },
    ]);
    for (const finding of findings) {
      expect(finding).toMatchObject({
        id: /^F-[0-9a-f]{6}$/,
        docsCheck: "immutable-doc",
        category: "immutable-doc",
        severity: "critical",
        confidence: "high",
        cited: true,
        blocking: true,
      });
      expect(typeof finding.failureScenario).toBe("string");
      expect(finding.failureScenario).not.toBe("");
    }
    expect(runDocsChecks(input)).toEqual(findings);
  });

  it("allows execution box checks, appended text including a separator, and only the ADR status cell", async () => {
    const boxOnlyPlan = "docs/plans/002_boxes.md";
    const longerPlan = execution + "      Accept: `pnpm check`\n";
    commit({
      [plan]: execution,
      [boxOnlyPlan]: longerPlan.replaceAll("\n", "\r\n"),
      [prd]: "# Work\n",
      [adr]: adrText,
    });
    const checked = execution.replace("[ ]", "[X]");
    commit({
      [plan]: checked + amendment,
      [boxOnlyPlan]: longerPlan.replace("[ ]", "[x]").replaceAll("\n", "\r\n"),
      [prd]: "# Work\n" + amendment,
      [adr]: adrText
        .replace("Accepted", "Superseded by ADR-002")
        .replaceAll("\n", "\r\n"),
    });
    expect(runDocsChecks(checkInput(await snapshots()))).toEqual([]);
  });

  it("rejects unchecking, boxes outside Execution, and checkbox lookalikes in code", async () => {
    const checked = execution.replace("[ ]", "[x]");
    const prose = execution.replace("Execution", "Scope") + "\n## Execution\n";
    const code = "## Execution\n\n```md\n- [ ] C01 — Example\n```\n";
    const scope = "docs/plans/002_scope.md";
    const example = "docs/plans/003_example.md";
    commit({ [plan]: checked, [scope]: prose, [example]: code });
    commit({
      [plan]: execution,
      [scope]: prose.replace("[ ]", "[x]"),
      [example]: code.replace("[ ]", "[x]"),
    });
    expect(
      runDocsChecks(checkInput(await snapshots())).map(
        (finding) => finding.file,
      ),
    ).toEqual([plan, scope, example]);
  });

  it("allows top-level legacy chunk checks, including alongside an append", async () => {
    const legacy = execution.replace("## Execution\n\n", "");
    const withAppend = "docs/plans/002_append.md";
    commit({ [plan]: legacy, [withAppend]: legacy });
    const checked = legacy.replace("[ ]", "[x]");
    commit({ [plan]: checked, [withAppend]: checked + amendment });
    const diff = await snapshots();
    expect(classify(diff.files, await loadConfig(root)).reasons).toContainEqual(
      { source: "rule", text: `loop execution: ${plan} only checks boxes` },
    );
    expect(runDocsChecks(checkInput(diff))).toEqual([]);
  });

  it("only exempts execution chunk boxes in plans", async () => {
    const task = execution.replace("C01 — Work", "Notify the owner");
    const nestedTask = execution + "  - [ ] C02 — Reminder\n";
    const nestedPlan = "docs/plans/002_nested.md";
    commit({ [plan]: task, [prd]: execution, [nestedPlan]: nestedTask });
    commit({
      [plan]: task.replace("[ ]", "[x]"),
      [prd]: execution.replace("[ ]", "[x]"),
      [nestedPlan]: nestedTask.replace("[ ] C02", "[x] C02"),
    });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      { file: plan, quote: "- [x] Notify the owner", blocking: true },
      { file: nestedPlan, quote: "  - [x] C02 — Reminder", blocking: true },
      { file: prd, quote: "- [x] C01 — Work", blocking: true },
    ]);
  });

  it("ignores HTML tag spacing but preserves whitespace in attribute values", async () => {
    const original = 'See <a id="example">Example</a>.\n';
    const otherPrd = "docs/prd/002_work.md";
    commit({ [prd]: original, [otherPrd]: original });
    commit({
      [prd]: 'See <a  id = "example">Example</a >.\n',
      [otherPrd]: 'See <a id=" example">Example</a>.\n',
    });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      {
        file: otherPrd,
        quote: 'See <a id=" example">Example</a>.',
        blocking: true,
      },
    ]);
  });

  it("allows whitespace in reference labels without changing their resolution", async () => {
    const doc = "[See the notes][note ref].\n\n[note ref]: /notes\n";
    commit({ [prd]: doc });
    commit({ [prd]: doc.replace("[note ref]:", "[note   ref]:") });
    expect(runDocsChecks(checkInput(await snapshots()))).toEqual([]);
  });

  it("ignores collapsed HTML text whitespace and preserves preformatted whitespace", async () => {
    const literal = "docs/prd/002_literal.md";
    commit({
      [prd]: "<div>Keep   this.</div>\n",
      [literal]: "<pre>Keep   this.</pre>\n",
    });
    commit({
      [prd]: "<div>Keep this.</div>\n",
      [literal]: "<pre>Keep this.</pre>\n",
    });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      { file: literal, quote: "<pre>Keep this.</pre>", blocking: true },
    ]);
  });

  it("allows blank-line changes between HTML blocks that render identically", async () => {
    const split = "docs/prd/002_split.md";
    const literal = "docs/prd/003_literal.md";
    const separated = "<p>First line.</p>\n\n<p>Next line.</p>\n";
    const adjacent = separated.replace("\n\n", "\n");
    const pre = "<pre>First line.\n\nNext line.</pre>\n";
    commit({ [prd]: separated, [split]: adjacent, [literal]: pre });
    commit({
      [prd]: adjacent,
      [split]: separated,
      [literal]: pre.replace("\n\n", "\n"),
    });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      { file: literal, line: 0, quote: "", blocking: true },
    ]);
  });

  it("preserves whitespace in Markdown text nested inside inline HTML pre", async () => {
    const doc = "Example: <pre><b>A   B</b></pre> and C   D.\n";
    const ordinary = "docs/prd/002_ordinary.md";
    commit({ [prd]: doc, [ordinary]: doc });
    commit({
      [prd]: doc.replace("A   B", "A B"),
      [ordinary]: doc.replace("C   D", "C D"),
    });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      {
        file: prd,
        line: 1,
        quote: doc.replace("A   B", "A B").trimEnd(),
        blocking: true,
      },
    ]);
  });

  it("preserves whitespace in a raw HTML block enclosed by an earlier inline pre", async () => {
    const ordinary = "docs/prd/002_ordinary.md";
    const doc = "Example: <pre>\n\n<div>A   B</div>\n</pre>\n";
    const outsidePre = doc + "\n<div>C   D</div>\n";
    commit({ [prd]: doc, [ordinary]: outsidePre });
    commit({
      [prd]: doc.replace("A   B", "A B"),
      [ordinary]: outsidePre.replace("C   D", "C D") + amendment,
    });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      { file: prd, line: 3, quote: "<div>A B</div>", blocking: true },
    ]);
  });

  it("allows the discarded newline after pre but preserves a second newline", async () => {
    const changed = "docs/prd/002_changed.md";
    const doc = "<pre>Keep this.</pre>\n";
    const oneNewline = doc.replace("<pre>", "<pre>\n");
    const twoNewlines = doc.replace("<pre>", "<pre>\n\n");
    commit({ [prd]: doc, [changed]: oneNewline });
    commit({ [prd]: oneNewline, [changed]: twoNewlines });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      { file: changed, line: 2, quote: "", blocking: true },
    ]);
  });

  it("allows the discarded newline after an inline pre and guards other whitespace", async () => {
    const changed = "docs/prd/002_changed.md";
    const internal = "docs/prd/003_internal.md";
    const reverse = "docs/prd/004_reverse.md";
    const secondNewline = "docs/prd/005_second_newline.md";
    const original = "Example: <pre>Keep  this.</pre>\n";
    const nextLine = original.replace("<pre>", "<pre>\n");
    const internalLine = original.replace("  ", "\n");
    commit({
      [prd]: original,
      [changed]: original,
      [internal]: original,
      [reverse]: nextLine,
      [secondNewline]: nextLine,
    });
    commit({
      [prd]: nextLine,
      [changed]: nextLine.replace("Keep  this", "Keep this"),
      [internal]: internalLine,
      [reverse]: original,
      [secondNewline]: nextLine.replace("<pre>\n", "<pre>\n\n"),
    });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      { file: changed, blocking: true },
      { file: internal, blocking: true },
      { file: secondNewline, blocking: true },
    ]);
  });

  it("allows a standalone discarded newline before inline markup or a pre closer", async () => {
    const empty = "docs/prd/002_empty.md";
    const retained = "docs/prd/003_retained.md";
    const markup = "Example: <pre>**Keep**</pre>\n";
    const comment = "Example: <pre><!-- marker -->**Keep**</pre>\n";
    commit({
      [prd]: markup,
      [empty]: "Example: <pre></pre>\n",
      [retained]: comment,
    });
    commit({
      [prd]: markup.replace("<pre>", "<pre>\n"),
      [empty]: "Example: <pre>\n</pre>\n",
      [retained]: comment.replace("-->", "-->\n"),
    });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      { file: retained, blocking: true },
    ]);
  });

  it("allows adjacent HTML block appends but rejects closing an existing comment", async () => {
    const comment = "docs/prd/002_comment.md";
    commit({
      [prd]: "<div>Existing requirement.</div>\n",
      [comment]: "<!-- Hidden\n",
    });
    commit({
      [prd]: "<div>Existing requirement.</div>\n<div>New guidance.</div>\n",
      [comment]: "<!-- Hidden\n-->\n",
    });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      { file: comment, line: 1, quote: "<!-- Hidden", blocking: true },
    ]);
  });

  it("allows an HTML append that implicitly closes the preceding element", async () => {
    const changed = "docs/prd/002_changed.md";
    const doc = "<p>Existing requirement.\n";
    commit({ [prd]: doc, [changed]: doc });
    commit({
      [prd]: doc + "<p>New guidance.\n",
      [changed]: doc + "More text in the same paragraph.\n",
    });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      { file: changed, blocking: true },
    ]);
  });

  it.each([
    ["list item", "<ul>\n<li>Old.\n", "<li>New.</li>\n"],
    ["closed list item", "<ul>\n<li>Old.</li>\n", "<li>New.</li>\n"],
    ["table cell", "<table>\n<tr><td>Old.\n", "<td>New.</td>\n"],
    ["table row", "<table>\n<tr><td>Old.\n", "<tr><td>New.</td></tr>\n"],
  ])("allows an HTML append at a %s boundary", async (_, doc, append) => {
    commit({ [prd]: doc });
    commit({ [prd]: doc + append });
    expect(runDocsChecks(checkInput(await snapshots()))).toEqual([]);
  });

  it("rejects HTML appends that extend an item or render before an existing table", async () => {
    const table = "docs/prd/002_table.md";
    const listHtml = "<ul>\n<li>Old.\n";
    const tableHtml = "<table>\n<tr><td>Old.\n";
    commit({ [prd]: listHtml, [table]: tableHtml });
    commit({
      [prd]: listHtml + "More text in the same item.\n",
      [table]:
        tableHtml + "<tr><td>New.</td></tr>\n<div>Outside the cell.</div>\n",
    });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      { file: prd, blocking: true },
      { file: table, blocking: true },
    ]);
  });

  it("ignores line ending changes inside raw HTML without collapsing literal spaces", async () => {
    const changed = "docs/prd/002_changed.md";
    const doc = "<pre>Line one\nLine  two</pre>\n";
    commit({ [prd]: doc, [changed]: doc.replaceAll("\n", "\r\n") });
    commit({
      [prd]: doc.replaceAll("\n", "\r\n"),
      [changed]: doc.replace("Line  two", "Line two").replaceAll("\n", "\r\n"),
    });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      { file: changed, line: 2, quote: "Line two</pre>", blocking: true },
    ]);
  });

  it("ignores line ending changes in fenced code but preserves literal spaces", async () => {
    const changed = "docs/prd/002_changed.md";
    const doc = "```text\nLine one\nLine  two\n```\n";
    const crlf = doc.replaceAll("\n", "\r\n");
    commit({ ".gitattributes": "*.md -text\n", [prd]: doc, [changed]: doc });
    commit({ [prd]: crlf, [changed]: doc.replace("Line  two", "Line two") });
    const diff = await snapshots();
    expect(diff.files).toContainEqual(
      expect.objectContaining({ path: prd, before: doc, after: crlf }),
    );
    expect(runDocsChecks(checkInput(diff))).toMatchObject([
      { file: changed, line: 3, quote: "Line two", blocking: true },
    ]);
  });

  it("ignores whitespace in fence metadata without exempting language edits", async () => {
    const changed = "docs/prd/002_changed.md";
    const metadata = "docs/prd/003_metadata.md";
    const doc = "```ts highlight  one\nconst example = 1;\n```\n";
    commit({ [prd]: doc, [changed]: doc, [metadata]: doc });
    const aligned = doc.replace("highlight  one", "highlight one");
    commit({
      [prd]: aligned,
      [changed]: aligned.replace("```ts", "```js"),
      [metadata]: aligned.replace("highlight one", "highlight two"),
    });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      { file: changed, blocking: true },
      { file: metadata, blocking: true },
    ]);
  });

  it("quotes edited and removed code lines after harmless fence metadata realignment", async () => {
    const removed = "docs/prd/002_removed.md";
    const original = "```ts highlight  one\nconst example =  1;\n```\n";
    const withBlank = original.replace("```\n", "\nconst next = 2;\n```\n");
    commit({ [prd]: original, [removed]: withBlank });
    commit({
      [prd]: original
        .replace("highlight  one", "highlight one")
        .replace("=  1", "= 1"),
      [removed]: withBlank
        .replace("highlight  one", "highlight one")
        .replace("\n\n", "\n"),
    });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      { file: prd, line: 2, quote: "const example = 1;", blocking: true },
      { file: removed, line: 0, quote: "", blocking: true },
    ]);
  });

  it("allows filling or omitting the trailing ADR status without exempting other cells", async () => {
    const doc = "# Decision\n\n| Date | Status |\n| --- | --- |\n";
    const clear = "docs/adr/ADR-002_work.md";
    const edit = "docs/adr/ADR-003_work.md";
    const escaped = "docs/adr/ADR-004_work.md";
    commit({
      [adr]: doc + "| Today |\n",
      [clear]: doc + "| Today | Accepted |\n",
      [edit]: doc + "| Today |\n",
      [escaped]: doc + "| Today \\|\n",
    });
    commit({
      [adr]: doc + "| Today | Accepted |\n",
      [clear]: doc + "| Today |\n",
      [edit]: doc + "| Tomorrow | Accepted |\n",
      [escaped]: doc + "| Today \\| | Accepted\n",
    });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      { file: edit, line: 5, quote: "| Tomorrow | Accepted |", blocking: true },
    ]);
  });

  it("quotes the removed blank line when its deletion joins two paragraphs", async () => {
    const first = "First requirement.";
    const second = "Second requirement.";
    commit({ [prd]: `${first}\n\n${second}\n` });
    commit({ [prd]: `${first}\n${second}\n` + amendment });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      { file: prd, line: 0, quote: "", cited: true, blocking: true },
    ]);
  });

  it("allows filling an omitted ADR status before another omitted column", async () => {
    const doc =
      "# Decision\n\n| Date | Status | Reviewer |\n| --- | --- | --- |\n";
    const changed = "docs/adr/ADR-002_work.md";
    commit({ [adr]: doc + "| Today |\n", [changed]: doc + "| Today |\n" });
    commit({
      [adr]: doc + "| Today | Accepted |\n",
      [changed]: doc + "| Today | Accepted | Luca |\n",
    });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      {
        file: changed,
        line: 5,
        quote: "| Today | Accepted | Luca |",
        blocking: true,
      },
    ]);
  });

  it("allows filling or omitting ADR status after other empty columns", async () => {
    const doc =
      "# Decision\n\n| Date | Reviewer | Status |\n| --- | --- | --- |\n";
    const cleared = "docs/adr/ADR-002_work.md";
    const changed = "docs/adr/ADR-003_work.md";
    const omitted = doc + "| Today |\n";
    const accepted = doc + "| Today | | Accepted |\n";
    commit({ [adr]: omitted, [cleared]: accepted, [changed]: omitted });
    commit({
      [adr]: accepted,
      [cleared]: omitted,
      [changed]: doc + "| Today | Luca | Accepted |\n",
    });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      {
        file: changed,
        line: 5,
        quote: "| Today | Luca | Accepted |",
        blocking: true,
      },
    ]);
  });

  it("only exempts ADR status markup that stays inside its rendered cell", async () => {
    const doc =
      "# Decision\n\n| Date | Status | Reviewer |\n| --- | --- | --- |\n";
    const changed = "docs/adr/ADR-002_work.md";
    const shifted = "docs/adr/ADR-003_work.md";
    const literal = "docs/adr/ADR-004_work.md";
    const original = doc + "| Today | Proposed | Luca |\n";
    commit({
      [adr]: original,
      [changed]: original,
      [shifted]: original,
      [literal]: original,
    });
    commit({
      [adr]: doc + "| Today | <em>Accepted</em> | Luca |\n",
      [changed]: doc + "| Today | Accepted</table> | Luca |\n",
      [shifted]: doc + "| Today | Accepted</td><td> | Luca |\n",
      [literal]: doc + "| Today | `Accepted</table>` | Luca |\n",
    });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      {
        file: changed,
        line: 5,
        quote: "| Today | Accepted</table> | Luca |",
        blocking: true,
      },
      {
        file: shifted,
        line: 5,
        quote: "| Today | Accepted</td><td> | Luca |",
        blocking: true,
      },
    ]);
  });

  it("only exempts ADR status anchors that leave existing anchor targets intact", async () => {
    const heading = "docs/adr/ADR-002_work.md";
    const explicit = "docs/adr/ADR-003_work.md";
    const original = adrText
      .replace("| Accepted |", "| Proposed |")
      .replace("## Decision", "## Accepted");
    const status = (value: string) =>
      original.replace("| Proposed |", `| ${value} |`);
    commit({ [adr]: original, [heading]: original, [explicit]: original });
    commit({
      [adr]: status("<h2>Superseded</h2>"),
      [heading]: status("<h2>Accepted</h2>"),
      [explicit]: status('<a id="accepted">Accepted</a>'),
    });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      {
        file: heading,
        line: 5,
        quote: "| 2026-10-11 | <h2>Accepted</h2> |",
        blocking: true,
      },
      {
        file: explicit,
        line: 5,
        quote: '| 2026-10-11 | <a id="accepted">Accepted</a> |',
        blocking: true,
      },
    ]);
  });

  it("quotes the added blank line when its insertion splits a paragraph", async () => {
    const first = "First requirement.";
    const second = "Second requirement.";
    commit({ [prd]: `${first}\n${second}\n` });
    commit({ [prd]: `${first}\n\n${second}\n` });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      { file: prd, line: 2, quote: "", cited: true, blocking: true },
    ]);
  });

  it("quotes the changed line when whitespace introduces a hard break within a paragraph", async () => {
    const doc = "First line\nSecond line\nThird line\n" + amendment;
    commit({ [prd]: doc });
    commit({ [prd]: doc.replace("Second line", "Second line  ") });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      { file: prd, line: 2, quote: "Second line  ", blocking: true },
    ]);
  });

  it("quotes added and removed hard breaks after earlier harmless whitespace", async () => {
    const removed = "docs/prd/002_removed.md";
    const soft = "First\nSecond\nThird\n";
    const hard = "First \nSecond  \nThird\n";
    commit({ [prd]: soft, [removed]: hard });
    commit({ [prd]: hard, [removed]: soft });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      { file: prd, line: 2, quote: "Second  ", blocking: true },
      { file: removed, line: 0, quote: "Second  ", blocking: true },
    ]);
  });

  it("ignores table realignment and soft wraps but detects Markdown rendered differently", async () => {
    commit({
      [plan]:
        "| A | B |\n| :--- | ---: |\n| Long text | x |\n\nSoft wrap here.\n",
      [prd]: "# Work\n\nProse.\n",
      [adr]: adrText,
    });
    commit({
      [plan]:
        "| A         | B    |\n| :-------- | ---: |\n| Long text | x    |\n\nSoft wrap\nhere.\n",
      [prd]: "# Work\n\n    Prose.\n",
      [adr]: adrText.replace("2026-10-11 | Accepted", "2026-10-12 | Proposed"),
    });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      { file: adr, line: 5, quote: "| 2026-10-12 | Proposed |" },
      { file: prd, line: 3, quote: "    Prose." },
    ]);
  });

  it("rejects appends that reinterpret existing syntax and edits to short removed lines", async () => {
    commit({ [plan]: "# Work\n\nHello\n", [prd]: "# Work\n\nx\n" });
    commit({ [plan]: "# Work\n\nHello\n-----\n", [prd]: "# Work\n" });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      { file: plan, line: 3, quote: "Hello" },
      { file: prd, line: 0, quote: "x", cited: true, blocking: true },
    ]);
  });

  it("allows soft-line appends after inline markup but blocks a new hard break", async () => {
    const link = "docs/prd/002_link.md";
    const code = "docs/prd/003_code.md";
    const hardBreak = "docs/prd/004_hard_break.md";
    const emphasis = "Keep **the original requirement**";
    const linked = "Read [the requirement](/requirements)";
    const codeSpanned = "Run `pnpm check`";
    commit({
      [prd]: emphasis + "\n",
      [link]: linked + "\n",
      [code]: codeSpanned + "\n",
      [hardBreak]: emphasis + "\n",
    });
    commit({
      [prd]: emphasis + "\nAdd guidance.\n",
      [link]: linked + "\nAdd guidance.\n",
      [code]: codeSpanned + "\n**Add guidance.**\n",
      [hardBreak]: emphasis + "  \nAdd guidance.\n",
    });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      { file: hardBreak, line: 1, quote: emphasis + "  ", blocking: true },
    ]);
  });

  it.each([
    ["unchanged suffix", false, ""],
    ["later replacement", false, "Later guidance revised.\n"],
    ["binary diff", true, ""],
  ])(
    "quotes the removed requirement before an append (%s)",
    async (_, binary, later) => {
      const requirement = "Do not ship unsigned artifacts.";
      const prefix = "# Work\n\nKeep A.\n\n";
      const suffix = "Keep C.\n";
      const oldLater = later === "" ? "" : "Later guidance.\n";
      commit({
        ...(binary ? { ".gitattributes": `${prd} -diff\n` } : {}),
        [prd]: prefix + requirement + "\n\n" + suffix + oldLater,
      });
      commit({ [prd]: prefix + suffix + later + amendment });
      expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
        { file: prd, line: 0, quote: requirement, blocking: true },
      ]);
    },
  );

  it("cites an empty file deletion and ignores newly added docs", async () => {
    commit({ [plan]: "" });
    commit({ [plan]: null, [prd]: "# New\n" });
    expect(runDocsChecks(checkInput(await snapshots()))).toMatchObject([
      { file: plan, line: 0, quote: "", cited: true, blocking: true },
    ]);
  });

  it("recovers committed evidence for Markdown deletions marked binary by Git attributes", async () => {
    const forcedBinary = "docs/adr/force-binary.md";
    const emptyBinary = "docs/plans/empty-binary.md";
    commit({
      ".gitattributes": `${forcedBinary} -diff\n${emptyBinary} -diff\n`,
      [forcedBinary]: "# Decision\n",
      [emptyBinary]: "",
    });
    commit({ [forcedBinary]: null, [emptyBinary]: null });
    const diff = await snapshots();
    expect(diff.files).toMatchObject([
      { path: forcedBinary, status: "deleted", binary: true, before: null },
      { path: emptyBinary, status: "deleted", binary: true, before: null },
    ]);
    expect(runDocsChecks(checkInput(diff))).toMatchObject([
      {
        file: forcedBinary,
        line: 0,
        quote: "# Decision",
        cited: true,
        blocking: true,
      },
      { file: emptyBinary, line: 0, quote: "", cited: true, blocking: true },
    ]);
  });

  it("reports edits to readable committed Markdown marked binary by Git attributes", async () => {
    commit({ ".gitattributes": `${prd} -diff\n`, [prd]: "Keep this.\n" });
    commit({ [prd]: "Drop this.\n" });
    const diff = await snapshots();
    expect(diff.files).toMatchObject([
      { path: prd, binary: true, before: null, after: null },
    ]);
    expect(runDocsChecks(checkInput(diff))).toMatchObject([
      { file: prd, line: 1, quote: "Drop this.", blocking: true },
    ]);
  });

  it("looks at both paths of a cross-kind rename and allows an unchanged rename", async () => {
    const body =
      "# Work\n\nOne long paragraph to keep rename detection stable.\n\nKeep this too.\n\nKeep this as well.\n";
    const fromCode = body.replace("# Work", "# Another document");
    commit({ [plan]: body, "src/old.txt": fromCode, [adr]: adrText });
    mkdirSync(join(root, dirname(prd)));
    git("mv", plan, "src/renamed.txt");
    git("mv", "src/old.txt", prd);
    git("mv", adr, "docs/design.md");
    commit({
      "src/renamed.txt": body.replace("Keep this too.", "Drop it."),
      [prd]: fromCode.replace("Keep this too.", "Edit it."),
    });
    const diff = await snapshots();
    expect(diff.files.map((file) => file.status)).toEqual([
      "renamed",
      "renamed",
      "renamed",
    ]);
    expect(runDocsChecks(checkInput(diff))).toMatchObject([
      { file: prd, quote: "Edit it." },
      { file: "src/renamed.txt", quote: "Drop it." },
    ]);
  });
});

describe("the docs check registry", () => {
  it("preserves classification with a programmatic config without a docs setting", async () => {
    const loaded = await loadConfig(root);
    const { gates, gateTimeoutMs, skip, review, tiers } = loaded.config;
    expect(
      classify([], {
        ...loaded,
        config: { gates, gateTimeoutMs, skip, review, tiers },
      }).tier,
    ).toBe("trivial");
  });

  it("honors a switch at the merge base even if removed at head", async () => {
    commit({ [plan]: execution, [CONFIG_FILE]: disable });
    commit({ [plan]: "# Rewritten work\n", [CONFIG_FILE]: null });
    expect(runDocsChecks(checkInput(await snapshots()))).toEqual([]);
  });

  it("ignores a switch added at head, which is high-risk, and reads no working-tree evidence", async () => {
    commit({ [plan]: execution });
    commit({ [plan]: "# Rewritten work\n", [CONFIG_FILE]: disable });
    const diff = await snapshots();
    expect(classify(diff.files, await loadConfig(root)).tier).toBe("high-risk");
    writeFileSync(join(root, plan), execution);
    expect(runDocsChecks(checkInput(diff))).toMatchObject([
      {
        file: plan,
        quote: "# Rewritten work",
        docsCheck: "immutable-doc",
        blocking: true,
      },
    ]);
  });

  it("uses the merge base even after the base branch advances", async () => {
    commit({ [plan]: execution });
    git("switch", "-qc", "target");
    commit({ [CONFIG_FILE]: disable });
    git("switch", "-qc", "work", "HEAD^");
    commit({ [plan]: "# Rewritten work\n" });
    const diff = await branchDiff(root, { base: "target" });
    expect(runDocsChecks(checkInput(diff))).toMatchObject([
      { file: plan, docsCheck: "immutable-doc", blocking: true },
    ]);
  });
});
