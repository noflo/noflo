/**
 * (c) 2021-2026 Henri Bergius
 * SPDX-License-Identifier: EUPL-1.2
 * @file convert module
 * @description Convert legacy fbp-spec suites (YAML, JSON) into recfile
 *   datasheets.
 *
 *   Datasheets (`.rec`, work document #58) are the canonical authoring
 *   form; YAML remains the interchange format of the wider fbp-spec
 *   ecosystem. This module is the one-way bridge: load suites through the
 *   shared loader, serialize each into its canonical datasheet form, and
 *   verify the result parses back before anything is written. Classic
 *   YAML descriptions the datasheet format deliberately does not carry
 *   (suite `name`, case `assertion`) are dropped with a warning.
 */
/* @ts-self-types="./convert.d.ts" */

import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseAllDocuments } from "../vendor/yaml-2.9.1.js";
import { parseDatasheet, serializeDatasheet } from "./datasheet.js";
import { validateSuite } from "./loader.js";

/**
 * Load legacy suite files (YAML or JSON). This is the only place the
 * vendored YAML parser is imported: the runner's suite loader is
 * datasheet/JSON-only, and YAML is a conversion-time concern.
 *
 * @param {string} filePath
 * @returns {Promise<Record<string, any>[]>}
 */
export async function loadLegacySuites(filePath) {
  const text = await readFile(filePath, "utf8");
  if (filePath.endsWith(".json")) {
    const parsed = JSON.parse(text);
    const docs = Array.isArray(parsed) ? parsed : [parsed];
    return docs.map((suite) => validateSuite(suite, filePath));
  }
  if (filePath.endsWith(".yaml") || filePath.endsWith(".yml")) {
    const docs = parseAllDocuments(text).map((document) => document.toJS());
    const suites = docs.length === 1 && Array.isArray(docs[0]) ? docs[0] : docs;
    return suites.map((suite) => validateSuite(suite, filePath));
  }
  throw new Error(`Unsupported spec file format: ${filePath}`);
}

/**
 * Collect the human-readable notices for descriptions the conversion
 * drops.
 *
 * @param {Record<string, any>} suite
 * @param {string} label
 * @returns {string[]}
 */
function droppedDescriptions(suite, label) {
  /** @type {string[]} */
  const notices = [];
  if (suite.name) {
    notices.push(
      `${label}: dropped suite name '${suite.name}' (datasheets have no suite name)`,
    );
  }
  for (const testCase of suite.cases ?? []) {
    if (testCase.assertion) {
      notices.push(
        `${label}: case '${testCase.name}' dropped assertion '${testCase.assertion}' (the case name carries the description)`,
      );
    }
  }
  return notices;
}

/**
 * Serialize one suite into datasheet content, verifying it parses back.
 *
 * @param {Record<string, any>} suite
 * @param {string} label - Suite label for error messages
 * @returns {string}
 */
export function suiteToDatasheet(suite, label = "suite") {
  const content = serializeDatasheet(suite);
  parseDatasheet(content, label);
  return content;
}

/**
 * Convert spec files into datasheets. One suite per output file: a
 * multi-suite source produces `<base>.rec`, `<base>-2.rec`, … next to the
 * source. Existing outputs are refused unless `force` is set.
 *
 * @param {string[]} files - Suite file paths (`.yaml`, `.yml`, `.json`)
 * @param {{ force?: boolean }} [options]
 * @returns {Promise<{ written: string[], notices: string[] }>}
 */
export async function convertSpecFiles(files, options = {}) {
  const force = options?.force ?? false;
  /** @type {string[]} */
  const written = [];
  /** @type {string[]} */
  const notices = [];
  for (const filePath of files) {
    const suites = await loadLegacySuites(filePath);
    const base = filePath.replace(/\.(yaml|yml|json)$/i, "");
    for (let i = 0; i < suites.length; i += 1) {
      const suffix = i === 0 ? "" : `-${i + 1}`;
      const outPath = `${base}${suffix}.rec`;
      if (!force) {
        let exists = false;
        try {
          await readFile(outPath);
          exists = true;
        } catch {
          exists = false;
        }
        if (exists) {
          throw new Error(
            `${outPath} already exists (use --force to overwrite)`,
          );
        }
      }
      const label = `${filePath}#${i + 1}`;
      notices.push(...droppedDescriptions(suites[i], label));
      const content = suiteToDatasheet(suites[i], label);
      await writeFile(outPath, content);
      written.push(outPath);
    }
  }
  return { written, notices };
}

/**
 * CLI entry point: `fbp-spec-to-rec [--force] <file> [...]`
 *
 * @param {string[]} argv
 * @returns {Promise<number>} Exit code
 */
export async function main(argv = process.argv.slice(2)) {
  let force = false;
  /** @type {string[]} */
  const files = [];
  for (const arg of argv) {
    if (arg === "--force") force = true;
    else if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: fbp-spec-to-rec [--force] <file> [...]\n\nConverts fbp-spec YAML/JSON suites into recfile datasheets\n(.rec) next to their sources. One suite per output file.\nDropped descriptions (suite name, case assertion) are reported.",
      );
      return 0;
    } else files.push(arg);
  }
  if (!files.length) {
    console.error(
      "No spec files given\n\nUsage: fbp-spec-to-rec [--force] <file> [...]",
    );
    return 1;
  }
  try {
    const { written, notices } = await convertSpecFiles(files, { force });
    for (const notice of notices) console.error(notice);
    for (const path of written) console.log(`wrote ${path}`);
    return 0;
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : /** @type {any} */ (error),
    );
    return 1;
  }
}

const invokedDirectly =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedDirectly) {
  process.exit(await main());
}
