#!/usr/bin/env node
/**
 * (c) 2021-2026 Henri Bergius
 * @file scripts/docs-compliance.js
 * @description ASD-STE100 compliance checker for the repository's Markdown
 *   documentation, implementing the mechanical rules from the project style
 *   guide (see the documentation context document in the agent config).
 *
 *   Scope: README files, guides, reference documents. CHANGELOG.md files are
 *   release artifacts maintained by tooling, and vendored README files are
 *   third-party text, so both are excluded.
 *
 *   Checks fall in two severities:
 *   - error: contractions, the banned abbreviations from the style guide, and
 *     banned punctuation (semicolons, exclamation marks, dashes). Also slash
 *     used for joining alternatives, heading depth over three, UK spelling,
 *     hard-wrapped paragraphs, and sentences over the word limits.
 *   - warn (advisory, needs human triage): possessive-looking contractions,
 *     non-approved words, modals for requirements, gerunds, passive voice.
 *
 *   Fenced code blocks and inline code spans are stripped before matching, and
 *   findings carry line numbers from the original source.
 *
 * Usage:
 *   node `scripts/docs-compliance.js`           # report all findings
 *   node `scripts/docs-compliance.js` `--warn`  # also show advisory findings
 *   node `scripts/docs-compliance.js` `--strict` # exit 1 on any error finding
 */

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Directory basenames excluded from the scan wherever they appear. */
const EXCLUDED_DIRS = new Set(["node_modules", ".git", "dist", "test-results"]);

/** Filename suffixes excluded from the scan (release artifacts, third-party). */
const EXCLUDED_NAMES = ["CHANGELOG.md"];

const BANNED_ABBREVIATIONS = [
  ["e.g.", "write for example"],
  ["i.e.", "write that is"],
  ["etc.", "write the full list or and"],
  ["and so on", "write the full list or and"],
  ["and/or", "write and or or"],
  ["and-or", "write and or or"],
  ["vs.", "write against or compared with"],
  ["vs ", "write against or compared with"],
  ["aka", "write also called"],
];

/** UK spellings to replace with the US form (the project uses US spelling). */
const UK_SPELLINGS = {
  colour: "color",
  colours: "colors",
  coloured: "colored",
  colourise: "colorize",
  behaviour: "behavior",
  behaviours: "behaviors",
  behavioural: "behavioral",
  licence: "license",
  licences: "licenses",
  favour: "favor",
  favoured: "favored",
  honour: "honor",
  rumour: "rumor",
  neighbour: "neighbor",
  neighbourhood: "neighborhood",
  organise: "organize",
  organised: "organized",
  organisation: "organization",
  organisations: "organizations",
  realise: "realize",
  realised: "realized",
  recognise: "recognize",
  recognised: "recognized",
  analyse: "analyze",
  analysed: "analyzed",
  defence: "defense",
  offence: "offense",
  catalogue: "catalog",
  dialog: null, // US form, listed to keep the object complete
  dialogue: "dialog",
  travelled: "traveled",
  traveller: "traveler",
  cancelled: "canceled",
  modelled: "modeled",
  labelled: "labeled",
  jewellery: "jewelry",
  grey: "gray",
  sceptic: "skeptic",
  mould: "mold",
  practise: "practice",
  whilst: "while",
  amongst: "among",
};

/**
 * Non-approved words with a suggested replacement. Words registered as
 * technical names or word additions in the style guide are deliberately
 * absent from this list.
 */
const NON_APPROVED = {
  utilizes: "use",
  utilized: "used",
  utilise: "use",
  leverage: "use",
  leverages: "use",
  leveraging: "use",
  "in order to": "to",
  "prior to": "before",
  "in terms of": "(rewrite)",
  "as per": "(rewrite)",
  shall: "must",
  might: "can or may",
  thus: "so",
  hence: "so",
  thereby: "(rewrite)",
  whereby: "(rewrite)",
  wherein: "(rewrite)",
  please: "(remove)",
  via: "through",
  obviously: "(remove)",
  basically: "(remove)",
  actually: "(remove)",
  simply: "(remove)",
  very: "(remove)",
  really: "(remove)",
  just: "(remove)",
  currently: "now",
  numerous: "many",
  various: "(rewrite with the list)",
  several: "some",
  "a lot of": "many",
  "lots of": "many",
  nowadays: "now",
  "at this point in time": "now",
  "it is important to note": "(remove)",
  "in addition to": "and",
  additionally: "also",
  furthermore: "also",
  moreover: "also",
  however: "but",
  therefore: "so",
  "with the exception of": "except",
  "due to the fact that": "because",
  "in spite of": "despite",
  "a number of": "some",
  attempted: "tried",
  attempts: "tries",
  attempting: "trying",
  "in the event that": "if",
  "subsequent to": "after",
  subsequently: "later",
  utilize: "use",
  regarding: "about",
  assistance: "help",
  obtain: "get",
};

/** Words the style guide registers. Never flagged. */
const _REGISTERED_WORDS = new Set([
  // Technical names (software-domain nouns)
  "activation",
  "adapter",
  "announce",
  "backpressure",
  "baseline",
  "branding",
  "capability",
  "advertisement",
  "claim",
  "url",
  "client",
  "graph",
  "exported",
  "port",
  "fan-out",
  "has-first",
  "host",
  "host-link",
  "information",
  "packet",
  "light",
  "dom",
  "one-time",
  "code",
  "pairing",
  "pipeline",
  "routing",
  "subgraph",
  "teardown",
  "throttling",
  "tier",
  "upstream",
  "downstream",
  "view-model",
  "vendoring",
  "wire-safe",
  "leaf",
  "node",
  "runner",
  "library",
  "early-return",
  "round-trip",
  // Word additions
  "automatically",
  "explicitly",
  "immediately",
  "directly",
  "vendor",
  "pin",
  "scope",
  "fork",
  "merge",
  "relay",
  // Participial modifiers used as technical names
  "signed",
  "vendored",
  "pinned",
  "cached",
  "scoped",
  "retained",
  "untrusted",
  "registered",
  "serialized",
  "configured",
  "pre-parsed",
  "hand-maintained",
  "kebab-case",
]);

/** Gerund forms registered as technical names. Not flagged. */
const REGISTERED_GERUNDS = new Set([
  "routing",
  "throttling",
  "pairing",
  "vendoring",
  "wrapping",
  "loading",
  "handling",
  "processing",
  "caching",
  "scoping",
  "forking",
  "merging",
  "encoding",
  "decoding",
  "parsing",
  "serialization",
  "packaging",
  "binding",
  "setting",
  "getting",
  "parsing",
  "startup",
]);

/** Participial modifiers registered as technical names. Not flagged as passive. */
const REGISTERED_PARTICIPLES = new Set([
  "signed",
  "vendored",
  "pinned",
  "cached",
  "scoped",
  "retained",
  "untrusted",
  "registered",
  "serialized",
  "configured",
  "pre-parsed",
  "hand-maintained",
]);

const MAX_PROCEDURAL_WORDS = 20;
const MAX_DESCRIPTIVE_WORDS = 25;

/**
 * Walk the repo and collect Markdown files inside the scan scope.
 *
 * @param {string} root
 * @returns {string[]}
 */
function findMarkdownFiles(root) {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const abs = join(dir, entry);
      let stats;
      try {
        stats = statSync(abs);
      } catch {
        continue;
      }
      if (stats.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry)) continue;
        walk(abs);
      } else if (
        (entry.endsWith(".md") ||
          /asyncapi\.json$|openapi\.json$/.test(entry)) &&
        !EXCLUDED_NAMES.includes(entry) &&
        !abs.includes(`${sep}vendor${sep}`)
      ) {
        files.push(abs);
      }
    }
  };
  walk(root);
  return files.sort();
}

/**
 * Split a document into lines, marking lines inside fenced code blocks and
 * masking inline code spans so regex offsets keep pointing at real columns.
 *
 * @param {string} source
 * @returns {{ text: string, isCode: boolean, masked: string }[]}
 */
function annotateLines(source) {
  let inFence = false;
  return source.split("\n").map((text) => {
    const fenceMatch = /^\s*(```|~~~)/.exec(text);
    if (fenceMatch) {
      const isCode = true;
      inFence = !inFence;
      return { text, isCode, masked: " ".repeat(text.length) };
    }
    const isCode = inFence;
    const masked = isCode
      ? " ".repeat(text.length)
      : text
          .replace(/`[^`]*`/g, (m) => " ".repeat(m.length))
          .replace(/!\[[^\]]*\]\([^)]*\)/g, (m) => " ".repeat(m.length))
          .replace(/@\w[\w.-]*\/[\w.-]+/g, (m) => " ".repeat(m.length))
          .replace(/\]\([^)\s]+\)/g, (m) => " ".repeat(m.length))
          .replace(/\bhttps?:\/\/\S+/g, (m) => " ".repeat(m.length));
    return { text, isCode, masked };
  });
}

/** True when the line is Markdown structure, not prose. */
function isStructureLine(masked) {
  return (
    /^#{1,6}\s/.test(masked) ||
    /^\s*[-*+]\s/.test(masked) ||
    /^\s*\d+[.)]\s/.test(masked) ||
    /^\s*>/.test(masked) ||
    /^\s*\|/.test(masked) ||
    /^\s*<!--/.test(masked) ||
    /^\s*[-*_]{3,}\s*$/.test(masked) ||
    /^\s*=+\s*$/.test(masked) ||
    /^\s*<\/?\w+/.test(masked)
  );
}

/**
 * Group consecutive non-blank, non-structure lines into prose paragraphs, and
 * list items into their own units (a list item plus its indented continuations).
 *
 * @param {{ text: string, isCode: boolean, masked: string }[]} lines
 * @returns {{ start: number, end: number, kind: string, lines: number[] }[]}
 */
function paragraphBlocks(lines) {
  // A setext underline (=== or --- run) turns the line before it into a
  // heading. Treat both as structure so joins never merge them.
  const setextUnderline = new Set();
  lines.forEach((line, i) => {
    if (!line.isCode && /^\s*(=+|-{3,})\s*$/.test(line.masked)) {
      setextUnderline.add(i);
      if (i > 0) setextUnderline.add(i - 1);
    }
  });
  const blocks = [];
  let current = null;
  const flush = () => {
    if (current) blocks.push(current);
    current = null;
  };
  lines.forEach((line, i) => {
    const blank = line.masked.trim() === "";
    if (line.isCode || blank || setextUnderline.has(i)) {
      flush();
      return;
    }
    if (/^\s*([-*+]|\d+[.)])\s/.test(line.masked)) {
      flush();
      current = { start: i, end: i, kind: "list", lines: [i] };
      return;
    }
    if (isStructureLine(line.masked)) {
      flush();
      return;
    }
    const indented = /^\s+\S/.test(line.masked);
    if (current && current.kind === "list" && indented) {
      current.end = i;
      current.lines.push(i);
      return;
    }
    if (current && current.kind === "prose") {
      current.end = i;
      current.lines.push(i);
      return;
    }
    flush();
    current = { start: i, end: i, kind: "prose", lines: [i] };
  });
  flush();
  return blocks;
}

/** Render a Markdown link as its label so sentence word counts stay honest. */
function flattenLinks(text) {
  return text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1") // [label](target)
    .replace(/\[([^\]]+)\]\s+/g, "$1 "); // [label] with the target masked
}

/**
 * Split flattened prose into sentences on `.`, `?`, `!` followed by whitespace
 * and a capital letter, a footnote marker, a bold run, or end of text. The
 * input keeps inline code visible so a sentence may open with a code span.
 *
 * @param {string} prose
 * @returns {{ text: string }[]}
 */
function splitSentences(prose) {
  const flat = flattenLinks(prose);
  const sentences = [];
  let start = 0;
  for (let i = 0; i < flat.length; i += 1) {
    const ch = flat[i];
    if (ch !== "." && ch !== "?" && ch !== "!") continue;
    const next = flat.slice(i + 1);
    if (
      /^\s*$/.test(next) ||
      /^\s*["'”’)]*\s*[A-Z0-9`[]/.test(next) ||
      /^\^/.test(next) ||
      /^\s*\*\*/.test(next)
    ) {
      const text = flat.slice(start, i + 1).trim();
      if (text) sentences.push({ text });
      start = i + 1;
    }
  }
  const tail = flat.slice(start).trim();
  if (tail) sentences.push({ text: tail });
  return sentences;
}

/** Count words in a sentence, ignoring code spans and pure punctuation tokens. */
function wordCount(sentence) {
  return sentence
    .replace(/`[^`]*`/g, " ")
    .split(/\s+/)
    .filter((w) => /[A-Za-z0-9]/.test(w)).length;
}

/**
 * Find all occurrences of a literal needle in a masked line, case-insensitive
 * for phrases, with word-boundary care for single words.
 *
 * @param {string} masked
 * @param {string} needle
 * @returns {number[]}
 */
function findOccurrences(masked, needle) {
  const occurrences = [];
  const hay = masked.toLowerCase();
  const nee = needle.toLowerCase();
  let idx = hay.indexOf(nee);
  while (idx !== -1) {
    const before = hay[idx - 1] || " ";
    const after = hay[idx + nee.length] || " ";
    const boundaryBefore = !/[A-Za-z0-9]/.test(before);
    const boundaryAfter = !/[A-Za-z0-9]/.test(after);
    if (nee.includes(" ") || (boundaryBefore && boundaryAfter)) {
      occurrences.push(idx);
    }
    idx = hay.indexOf(nee, idx + 1);
  }
  return occurrences;
}

/**
 * Run all rule checks over one file.
 *
 * @param {string} relPath
 * @param {string} source
 * @returns {{ severity: string, rule: string, line: number, message: string }[]}
 */
function checkFile(_relPath, source) {
  const findings = [];
  const lines = annotateLines(source);
  const push = (severity, rule, line, message) =>
    findings.push({ severity, rule, line: line + 1, message });

  for (const [i, line] of lines.entries()) {
    if (line.isCode) continue;
    if (/^\s*<!--/.test(line.masked)) continue;
    const { masked } = line;

    // Rule: no contractions.
    for (const match of masked.matchAll(
      /\b[A-Za-z]+(?:n't|'(?:t|re|ve|ll|d|m))\b/g,
    )) {
      push(
        "error",
        "contraction",
        i,
        `contraction "${match[0]}" — write the full form`,
      );
    }
    for (const match of masked.matchAll(/\b[A-Za-z]+'s\b/g)) {
      push(
        "warn",
        "contraction-s",
        i,
        `"${match[0]}" — check this is a possessive, not is/has`,
      );
    }

    // Rule: banned abbreviations and phrases.
    for (const [needle, advice] of BANNED_ABBREVIATIONS) {
      for (const _idx of findOccurrences(masked, needle)) {
        push("error", "banned-abbreviation", i, `"${needle}" — ${advice}`);
      }
    }

    // Rule: no semicolons, exclamation marks, or dashes in prose.
    for (const [pattern, label] of [
      [/(?<![&]);/, "semicolon — make two sentences"],
      [/[!](?!=)/, "exclamation mark — use a period"],
      [/—|–/, "dash — make separate sentences"],
      [
        /(?<=\s)--(?=\s|$)|^--(?=\s)|\s--(?=[^\s-]|$)/,
        "dash — make separate sentences",
      ],
    ]) {
      for (const match of masked.matchAll(new RegExp(pattern, "g"))) {
        push(
          "error",
          "banned-punctuation",
          i,
          `${label} (found "${match[0]}")`,
        );
      }
    }

    // Rule: no slash for "and"/"or" outside code and technical names.
    for (const match of masked.matchAll(/[\w')\]]\/[\w'(]/g)) {
      push(
        "error",
        "slash-as-and-or",
        i,
        `slash in "${match[0]}" — write and or or`,
      );
    }

    // Rule: heading depth at most three.
    const heading = /^#{4,}\s/.exec(masked);
    if (heading) {
      push("error", "heading-depth", i, "heading level deeper than ###");
    }

    // Rule: US spelling.
    for (const [uk, us] of Object.entries(UK_SPELLINGS)) {
      if (!us) continue;
      for (const _idx of findOccurrences(masked, uk)) {
        push("error", "us-spelling", i, `"${uk}" — write "${us}"`);
      }
    }

    // Advisory: non-approved words.
    for (const [needle, advice] of Object.entries(NON_APPROVED)) {
      for (const _idx of findOccurrences(masked, needle)) {
        push("warn", "non-approved-word", i, `"${needle}" — ${advice}`);
      }
    }

    // Advisory: modals used for requirements.
    for (const modal of ["should", "would", "could"]) {
      for (const _idx of findOccurrences(masked, modal)) {
        push("warn", "modal", i, `"${modal}" — use must, can, or may`);
      }
    }
  }

  // Structural rules over paragraphs.
  const blocks = paragraphBlocks(lines);
  for (const block of blocks) {
    const _joinedMasked = block.lines.map((n) => lines[n].masked).join(" ");
    const joinedRaw = block.lines.map((n) => lines[n].text).join(" ");

    // Rule: one paragraph is one continuous source line.
    if (block.kind === "prose" && block.lines.length > 1) {
      push(
        "error",
        "hard-wrap",
        block.start,
        `paragraph wrapped across ${block.lines.length} source lines`,
      );
    }

    // Rule: sentence length limits (raw text keeps code-span boundaries).
    for (const sentence of splitSentences(joinedRaw)) {
      const words = wordCount(sentence.text);
      const _firstWord = (sentence.text.split(/\s+/)[0] || "")
        .toLowerCase()
        .replace(/[^a-z]/g, "");
      const looksProcedural =
        /^\s*(do not|don't|keep|use|write|read|run|set|add|remove|create|start|stop|check|make|put|call|pass|send|give|take|open|close|load|install|import|export|define|record|select|enter|type|click|press)\b/i.test(
          sentence.text,
        );
      if (words > MAX_DESCRIPTIVE_WORDS) {
        push(
          "error",
          "long-sentence",
          block.start,
          `sentence has ${words} words (max ${MAX_DESCRIPTIVE_WORDS}): "${sentence.text.slice(0, 60)}…"`,
        );
      } else if (looksProcedural && words > MAX_PROCEDURAL_WORDS) {
        push(
          "warn",
          "long-procedural",
          block.start,
          `imperative sentence has ${words} words (max ${MAX_PROCEDURAL_WORDS}): "${sentence.text.slice(0, 60)}…"`,
        );
      }
    }
  }

  // Advisory: gerunds and passive voice, word-level over joined prose only.
  for (const block of blocks) {
    if (block.kind !== "prose") continue;
    const joined = block.lines.map((n) => lines[n].masked).join(" ");
    for (const match of joined.matchAll(/\b([A-Za-z]{4,})ing\b/g)) {
      const word = `${match[1].toLowerCase()}ing`;
      if (!REGISTERED_GERUNDS.has(word)) {
        push("warn", "gerund", block.start, `"${match[0]}" — check -ing use`);
      }
    }
    for (const match of joined.matchAll(
      /\b(is|are|was|were|be|been|being)\s+([a-z]+(?:ed|en))\b/g,
    )) {
      if (!REGISTERED_PARTICIPLES.has(match[2])) {
        push("warn", "passive", block.start, `"${match[0]}" — name the actor`);
      }
    }
  }

  return findings;
}

/**
 * Prose keys checked inside structured JSON documents (AsyncAPI and OpenAPI
 * style). Strings under these keys anywhere in the tree are treated as
 * documentation paragraphs.
 */
const JSON_PROSE_KEYS = new Set(["description", "summary"]);

/**
 * Extract prose strings from a structured JSON document.
 *
 * @param {string} source
 * @returns {{ path: string, text: string }[]}
 */
function extractJsonProse(source) {
  let doc;
  try {
    doc = JSON.parse(source);
  } catch {
    return [];
  }
  const out = [];
  const walk = (node, path) => {
    if (Array.isArray(node)) {
      node.forEach((v, i) => {
        walk(v, `${path}[${i}]`);
      });
      return;
    }
    if (!node || typeof node !== "object") return;
    for (const [k, v] of Object.entries(node)) {
      const childPath = `${path}.${k}`;
      if (JSON_PROSE_KEYS.has(k) && typeof v === "string") {
        out.push({ path: childPath.replace(/^\./, ""), text: v });
      } else if (v && typeof v === "object") {
        walk(v, childPath);
      }
    }
  };
  walk(doc, "");
  return out;
}

/**
 * Check the prose fields of a structured JSON document. Findings carry the
 * JSON path in place of a line number.
 *
 * @param {string} relPath
 * @param {string} source
 * @returns {{ severity: string, rule: string, line: number, message: string }[]}
 */
function checkJsonProse(relPath, source) {
  const items = extractJsonProse(source);
  if (items.length === 0) return [];
  const synthetic = items.map((p) => p.text).join("\n\n");
  const findings = checkFile(relPath, synthetic);
  // Map synthetic line numbers back to JSON paths.
  const ranges = [];
  let line = 0;
  for (const item of items) {
    const height = item.text.split("\n").length;
    ranges.push({ start: line, end: line + height - 1, path: item.path });
    line += height + 1;
  }
  for (const f of findings) {
    const line0 = f.line - 1;
    const item = ranges.find((r) => line0 >= r.start && line0 <= r.end);
    f.line = 0;
    if (item) {
      f.message = `${item.path}: ${f.message}`;
    }
  }
  return findings;
}

/**
 * Extract JSDoc block comments (`/** ... *​/`) from a source file, returning
 * each comment as a prose unit with its 1-based start line.
 *
 * @param {string} source
 * @returns {{ line: number, text: string }[]}
 */
function extractJsDocComments(source) {
  const out = [];
  const lines = source.split("\n");
  let i = 0;
  while (i < lines.length) {
    const openIdx = lines[i].indexOf("/**");
    if (openIdx === -1) {
      i += 1;
      continue;
    }
    // Only treat /** as a comment when its context looks like code: line
    // start, an operator, or return. Template strings embed /** mid-text.
    const before = lines[i].slice(0, openIdx);
    const opensComment =
      /^\s*$/.test(before) ||
      /[=(,:{[]\s*$/.test(before) ||
      /\breturn\s*$/.test(before);
    if (!opensComment) {
      i += 1;
      continue;
    }
    const start = i;
    const rest = lines[i].slice(openIdx + 3);
    const chunk = [];
    let closed = false;
    const closeOnFirst = rest.indexOf("*/");
    if (closeOnFirst !== -1) {
      chunk.push(rest.slice(0, closeOnFirst));
      closed = true;
    } else {
      chunk.push(rest);
    }
    i += 1;
    while (i < lines.length && !closed) {
      const closeIdx = lines[i].indexOf("*/");
      if (closeIdx !== -1) {
        chunk.push(lines[i].slice(0, closeIdx));
        closed = true;
      } else {
        chunk.push(lines[i]);
      }
      i += 1;
    }
    const text = chunk
      .map((l, idx) => (idx === 0 ? l : l.replace(/^\s*\*? ?/, "")))
      .join("\n")
      .trim();
    if (text) out.push({ line: start + 1, text });
  }
  return out;
}

/**
 * Check JSDoc comments in a source file. Each comment is treated as one or
 * more prose paragraphs (blank comment lines split paragraphs).
 *
 * @param {string} relPath
 * @param {string} source
 * @returns {{ severity: string, rule: string, line: number, message: string }[]}
 */
function checkJsDoc(relPath, source) {
  const comments = extractJsDocComments(source);
  const findings = [];
  for (const comment of comments) {
    // Tag lines are not prose, and they separate description paragraphs.
    const groups = [[]];
    for (const line of comment.text.split("\n")) {
      if (/^\s*@/.test(line.trim())) {
        groups.push([]);
      } else {
        groups[groups.length - 1].push(line);
      }
    }
    const paragraphs = groups.map((g) => g.join("\n")).filter((g) => g.trim());
    if (paragraphs.length === 0) continue;
    const synthetic = `${paragraphs.join("\n\n")}\n`;
    for (const f of checkFile(relPath, synthetic)) {
      if (f.rule === "hard-wrap") continue; // source wrapping is fine here
      f.line = comment.line;
      findings.push(f);
    }
  }
  return findings;
}

/**
 * Check all Markdown files in the repo.
 *
 * @param {string} root
 * @param {{ warn?: boolean }} [options]
 * @returns {{ file: string, findings: {}[] }[], totals: Record<string, number>}
 */
/**
 * Find JavaScript source files in the JSDoc scan scope: package src trees and
 * the monorepo scripts directory.
 *
 * @param {string} root
 * @returns {string[]}
 */
function findSourceFiles(root) {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const abs = join(dir, entry);
      let stats;
      try {
        stats = statSync(abs);
      } catch {
        continue;
      }
      if (stats.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry) || entry === "vendor") continue;
        walk(abs);
      } else if (/\.(js|mjs)$/.test(entry)) {
        files.push(abs);
      }
    }
  };
  const srcRoots = [join(root, "packages"), join(root, "scripts")];
  for (const srcRoot of srcRoots) {
    try {
      for (const pkg of readdirSync(srcRoot)) {
        const pkgDir = join(srcRoot, pkg);
        if (!statSync(pkgDir).isDirectory()) continue;
        if (pkg === "node_modules" || pkg.endsWith(".json")) continue;
        walk(join(pkgDir, "src"));
      }
    } catch {
      // missing directory
    }
  }
  walk(join(root, "scripts"));
  return files.sort();
}

function checkRepo(root, options = {}) {
  const results = [];
  const totals = {};
  for (const file of findMarkdownFiles(root)) {
    if (!file.endsWith(".md")) continue;
    const rel = relative(root, file);
    const findings = checkFile(rel, readFileSync(file, "utf8")).filter(
      (f) => options.warn || f.severity === "error",
    );
    for (const f of findings) {
      totals[f.rule] = (totals[f.rule] || 0) + 1;
    }
    results.push({ file: rel, findings });
  }
  // Structured JSON documents: check their prose fields.
  for (const file of findJsonDocuments(root)) {
    const rel = relative(root, file);
    const findings = checkJsonProse(rel, readFileSync(file, "utf8")).filter(
      (f) => options.warn || f.severity === "error",
    );
    for (const f of findings) {
      totals[f.rule] = (totals[f.rule] || 0) + 1;
    }
    results.push({ file: rel, findings });
  }
  // JSDoc comments in source files, on request.
  if (options.jsdoc) {
    for (const file of findSourceFiles(root)) {
      const rel = relative(root, file);
      const findings = checkJsDoc(rel, readFileSync(file, "utf8")).filter(
        (f) => options.warn || f.severity === "error",
      );
      for (const f of findings) {
        totals[f.rule] = (totals[f.rule] || 0) + 1;
      }
      results.push({ file: rel, findings });
    }
  }
  return { results, totals };
}

/**
 * Join hard-wrapped prose paragraphs and list-item continuations into one
 * source line each. Returns the fixed source.
 *
 * @param {string} source
 * @returns {{ text: string, fixed: number }}
 */
function fixHardWraps(source) {
  const lines = annotateLines(source);
  const blocks = paragraphBlocks(lines);
  const out = [...lines.map((l) => l.text)];
  let fixed = 0;
  for (const block of blocks) {
    if (block.lines.length < 2) continue;
    const joined = block.lines
      .map((n, idx) => {
        let text = out[n].trim();
        if (idx > 0) text = text.replace(/^\s+/, "");
        return text;
      })
      .join(" ")
      .replace(/\s{2,}/g, " ");
    out[block.lines[0]] = joined;
    for (const n of block.lines.slice(1)) out[n] = "";
    fixed += 1;
  }
  // Drop the now-empty lines, keeping one blank line between blocks.
  const collapsed = [];
  for (const line of out) {
    if (line === "" && collapsed[collapsed.length - 1] === "") continue;
    collapsed.push(line);
  }
  return { text: collapsed.join("\n"), fixed };
}

/**
 * Find structured JSON documents worth checking (AsyncAPI and OpenAPI style).
 * They are collected by findMarkdownFiles alongside the Markdown files.
 *
 * @param {string} root
 * @returns {string[]}
 */
function findJsonDocuments(root) {
  return findMarkdownFiles(root).filter((f) =>
    /asyncapi\.json$|openapi\.json$/.test(f),
  );
}

function main() {
  const args = process.argv.slice(2);
  const warn = args.includes("--warn");
  const strict = args.includes("--strict");
  const fixJoin = args.includes("--fix-join");
  const jsdoc = args.includes("--jsdoc");
  const root = args.find((a) => !a.startsWith("--")) || DEFAULT_ROOT;
  if (fixJoin) {
    let total = 0;
    for (const file of findMarkdownFiles(root)) {
      const source = readFileSync(file, "utf8");
      const { text, fixed } = fixHardWraps(source);
      if (fixed > 0) {
        writeFileSync(file, text);
        total += fixed;
        console.log(`${relative(root, file)}: joined ${fixed} paragraphs`);
      }
    }
    console.log(`\njoined ${total} hard-wrapped paragraphs.`);
    return;
  }
  const { results, totals } = checkRepo(root, { warn, jsdoc });

  let count = 0;
  for (const { file, findings } of results) {
    for (const f of findings) {
      count += 1;
      console.log(`${file}:${f.line}: ${f.severity} ${f.rule}: ${f.message}`);
    }
  }

  console.error(`\n${count} findings in ${results.length} files.`);
  const byRule = Object.entries(totals).sort((a, b) => b[1] - a[1]);
  for (const [rule, n] of byRule) {
    console.error(`  ${rule}: ${n}`);
  }
  if (strict && count > 0) {
    process.exitCode = 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}

export {
  annotateLines,
  BANNED_ABBREVIATIONS,
  checkFile,
  checkJsDoc,
  checkJsonProse,
  checkRepo,
  extractJsDocComments,
  extractJsonProse,
  findMarkdownFiles,
  findSourceFiles,
  fixHardWraps,
  NON_APPROVED,
  paragraphBlocks,
  splitSentences,
  UK_SPELLINGS,
  wordCount,
};
