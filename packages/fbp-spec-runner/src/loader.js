/**
 * (c) 2021-2026 Henri Bergius
 * SPDX-License-Identifier: EUPL-1.2
 * @file loader module
 * @description Load fbp-spec suites from recfile datasheets or JSON files.
 *
 *   `.rec` datasheets (work document #58) are the canonical authoring
 *   form: one suite per file, parsed by `datasheet.js`. JSON is the
 *   interchange form. YAML is a legacy conversion-time concern — the
 *   vendored YAML parser lives with the converter (`convert.js`), and
 *   YAML suites must be converted with `fbp-spec-to-rec` before the
 *   runner can execute them.
 */
/* @ts-self-types="./loader.d.ts" */

import { readFile } from "node:fs/promises";
import { parseDatasheet } from "./datasheet.js";

/**
 * Validate and normalize a parsed suite object.
 *
 * @param {any} suite
 * @param {string} source - File path for error messages
 * @returns {Record<string, any>}
 */
function validateSuite(suite, source) {
  if (typeof suite !== "object" || suite === null || Array.isArray(suite)) {
    throw new Error(`Suite in ${source} is not an object`);
  }
  if (typeof suite.topic !== "string" || !suite.topic) {
    throw new Error(`Suite in ${source} is missing a 'topic'`);
  }
  if (suite.cases !== undefined && !Array.isArray(suite.cases)) {
    throw new Error(
      `Suite '${suite.topic}' in ${source} has non-array 'cases'`,
    );
  }
  return suite;
}

/**
 * Load suites from a spec file. Returns one suite per entry, in file order.
 *
 * @param {string} filePath - Path to a `.rec` or `.json` file
 * @returns {Promise<Record<string, any>[]>}
 */
export async function loadSuitesFromFile(filePath) {
  const text = await readFile(filePath, "utf8");
  /** @type {any[]} */
  let docs;
  if (filePath.endsWith(".json")) {
    const parsed = JSON.parse(text);
    docs = Array.isArray(parsed) ? parsed : [parsed];
  } else if (filePath.endsWith(".rec")) {
    docs = [parseDatasheet(text, filePath)];
  } else if (filePath.endsWith(".yaml") || filePath.endsWith(".yml")) {
    throw new Error(
      `Unsupported spec file format: ${filePath}. YAML suites are legacy — convert them to datasheets with fbp-spec-to-rec`,
    );
  } else {
    throw new Error(`Unsupported spec file format: ${filePath}`);
  }
  return docs.map((suite) => validateSuite(suite, filePath));
}

export { validateSuite };
