/**
 * (c) 2021-2026 Henri Bergius
 * @file scripts/docs-compliance.test.js
 * @description Tests for the ASD-STE100 documentation compliance checker.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  annotateLines,
  checkFile,
  checkJsDoc,
  checkJsonProse,
  extractJsDocComments,
  extractJsonProse,
  findMarkdownFiles,
  fixHardWraps,
  paragraphBlocks,
  splitSentences,
  wordCount,
} from "./docs-compliance.js";

const rules = (findings, rule) => findings.filter((f) => f.rule === rule);

test("annotates fenced code blocks as code", () => {
  const lines = annotateLines("prose\n```js\nconst a = 1;\n```\nmore prose");
  assert.equal(lines[0].isCode, false);
  assert.equal(lines[2].isCode, true);
  assert.equal(lines[4].isCode, false);
});

test("masks inline code spans but keeps line length", () => {
  const [line] = annotateLines("use `e.g.` here");
  assert.equal(line.masked.length, line.text.length);
  assert.ok(line.masked.includes("e.g.") === false);
});

test("detects contractions in prose but not in code", () => {
  const findings = checkFile(
    "test.md",
    "Don't do this.\n\n```js\n// don't flag me\n```\n",
  );
  assert.equal(rules(findings, "contraction").length, 1);
  assert.equal(rules(findings, "contraction")[0].line, 1);
});

test("detects banned abbreviations", () => {
  const findings = checkFile("test.md", "Use hashes, e.g. sha256.\n");
  assert.equal(rules(findings, "banned-abbreviation").length, 1);
});

test("detects semicolons, exclamation marks, and dashes", () => {
  const findings = checkFile(
    "test.md",
    "One thing; another!\nA dash — here.\n",
  );
  assert.equal(rules(findings, "banned-punctuation").length, 3);
});

test("allows semicolons and exclamations inside code", () => {
  const findings = checkFile("test.md", "```js\nif (a) { b(); }\n```\n");
  assert.equal(rules(findings, "banned-punctuation").length, 0);
});

test("detects slash used as and-or in prose", () => {
  const findings = checkFile("test.md", "the requests/jobs queue\n");
  assert.equal(rules(findings, "slash-as-and-or").length, 1);
});

test("allows slashes in URLs and inside inline code", () => {
  const findings = checkFile(
    "test.md",
    "See `core/Repeat` at https://example.com/a/b and [x](https://a.b/c).\n",
  );
  assert.equal(rules(findings, "slash-as-and-or").length, 0);
});

test("detects heading depth over three", () => {
  const findings = checkFile("test.md", "#### Too deep\n");
  assert.equal(rules(findings, "heading-depth").length, 1);
  assert.equal(checkFile("t.md", "### Fine\n").length, 0);
});

test("detects UK spelling", () => {
  const findings = checkFile("test.md", "The color of the behaviour.\n");
  const spelling = rules(findings, "us-spelling");
  assert.equal(spelling.length, 1);
});

test("flags hard-wrapped paragraphs", () => {
  const findings = checkFile(
    "test.md",
    "This is a paragraph that flows\nacross two source lines.\n",
  );
  assert.equal(rules(findings, "hard-wrap").length, 1);
});

test("does not flag one-line paragraphs or list items", () => {
  const findings = checkFile(
    "test.md",
    "One line paragraph.\n\n- an item\n- another item\n",
  );
  assert.equal(rules(findings, "hard-wrap").length, 0);
});

test("counts words and splits sentences", () => {
  assert.equal(wordCount("Hello, world!"), 2);
  const sentences = splitSentences("One. Two words here. Three is fine.");
  assert.equal(sentences.length, 3);
});

test("flags sentences over the descriptive limit", () => {
  const long = `This sentence ${"keeps going and ".repeat(20)}ends.`;
  const findings = checkFile("test.md", `${long}\n`);
  assert.equal(rules(findings, "long-sentence").length, 1);
});

test("grouping ignores headings, tables, and html comments", () => {
  const lines = annotateLines(
    "# Heading\n<!-- note -->\n| a | b |\n| - | - |\nProse line.\n",
  );
  const blocks = paragraphBlocks(lines);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].kind, "prose");
});

test("fixHardWraps joins wrapped paragraphs", () => {
  const { text, fixed } = fixHardWraps(
    "First part of a sentence\nthat continued here.\n\nNext paragraph.\n",
  );
  assert.equal(fixed, 1);
  assert.equal(
    text,
    "First part of a sentence that continued here.\n\nNext paragraph.\n",
  );
});

test("fixHardWraps joins list continuations and keeps code blocks", () => {
  const { text, fixed } = fixHardWraps(
    "- an item\n  with continuation\n\n```js\nconst a =\n  1;\n```\n",
  );
  assert.equal(fixed, 1);
  assert.match(text, /^- an item with continuation\n/);
  assert.match(text, /const a =\n {2}1;/);
});

test("fixHardWraps keeps setext H1 and H2 headings intact", () => {
  const { text, fixed } = fixHardWraps(
    "Title\n=====\n\nBody text that\nwrapped here.\n\nSubtitle\n---\n\nMore prose.\n",
  );
  assert.equal(fixed, 1);
  assert.match(text, /^Title\n=====\n/);
  assert.match(text, /Subtitle\n---\n/);
  assert.match(text, /Body text that wrapped here\./);
});

test("paragraphBlocks treats setext headings as structure, not prose", () => {
  const lines = annotateLines("Title\n=====\n\nBody.\n");
  const blocks = paragraphBlocks(lines);
  assert.equal(blocks.length, 1);
  assert.deepEqual(blocks[0].lines, [3]);
});

test("checkFile does not flag setext headings as hard-wrapped", () => {
  const findings = checkFile("t.md", "Title\n=====\n");
  assert.equal(rules(findings, "hard-wrap").length, 0);
});

test("fixHardWraps strips hard-break spaces and collapses gaps", () => {
  const { text } = fixHardWraps("Alpha beta  \ngamma delta.\n");
  assert.equal(text, "Alpha beta gamma delta.\n");
});

test("findMarkdownFiles skips excluded directories and filenames", () => {
  const files = findMarkdownFiles(process.cwd());
  assert.ok(files.every((f) => !f.includes("node_modules")));
  assert.ok(files.every((f) => !f.endsWith("CHANGELOG.md")));
  assert.ok(files.length > 10);
});

test("extractJsonProse finds description and summary fields", () => {
  const items = extractJsonProse(
    JSON.stringify({
      info: { title: "T", description: "One. Two." },
      channels: { a: { description: "Channel text" } },
      messages: [{ summary: "Summarized" }],
      skipped: { note: "not prose" },
    }),
  );
  assert.equal(items.length, 3);
  assert.ok(items.some((i) => i.path === "channels.a.description"));
});

test("extractJsonProse returns empty for invalid JSON", () => {
  assert.deepEqual(extractJsonProse("{not json"), []);
});

test("checkJsonProse maps findings to JSON paths", () => {
  const findings = checkJsonProse(
    "test.json",
    JSON.stringify({
      info: { description: "Use hashes, e.g. sha256." },
      channels: { x: { description: "Bad thing; other thing." } },
    }),
  );
  assert.ok(findings.some((f) => f.message.includes("info.description")));
  assert.ok(findings.some((f) => f.message.includes("channels.x.description")));
  assert.ok(findings.every((f) => f.line === 0));
});

test("extractJsDocComments finds block comments with start lines", () => {
  const source = [
    'import x from "x";',
    "/**",
    " * Adds two numbers.",
    " *",
    " * @param {number} a - first addend",
    " * @returns {number} the sum",
    " */",
    "export function add(a, b) { return a + b; }",
  ].join("\n");
  const comments = extractJsDocComments(source);
  assert.equal(comments.length, 1);
  assert.equal(comments[0].line, 2);
  assert.match(comments[0].text, /Adds two numbers/);
});

test("checkJsDoc flags prose problems but skips source wrapping", () => {
  const source = [
    "/**",
    " * Does the thing; more detail here",
    " * continues on the next source line.",
    " */",
    "export function f() {}",
  ].join("\n");
  const findings = checkJsDoc("f.js", source);
  assert.ok(findings.some((f2) => f2.rule === "banned-punctuation"));
  assert.ok(!findings.some((f2) => f2.rule === "hard-wrap"));
  assert.equal(findings[0].line, 1);
});
