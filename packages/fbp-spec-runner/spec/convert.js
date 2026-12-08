import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import {
  convertSpecFiles,
  loadLegacySuites,
  suiteToDatasheet,
} from "../src/convert.js";
import { parseDatasheet } from "../src/datasheet.js";
import { loadSuitesFromFile } from "../src/loader.js";

// JSON suite loads go through the shared loader; YAML loads through the
// converter's legacy path

/** @type {string | null} */
let tempDir = null;
after(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

/**
 * Copy a fixture into a fresh temp dir, for conversions that write files.
 *
 * @param {string} sourcePath - Fixture path, relative to the package root
 * @param {string} targetName - Target file name in the temp dir
 * @returns {Promise<string>}
 */
async function tempCopy(sourcePath, targetName) {
  tempDir ??= await mkdtemp(join(tmpdir(), "fbp-spec-convert-"));
  const target = join(tempDir, targetName);
  await writeFile(target, await readFile(sourcePath, "utf8"));
  return target;
}

/**
 * Strip what the conversion documents as dropped: suite name, case
 * assertions, and non-first expectation operators (the runner evaluates
 * only the first operator of an expectation object; the datasheet keeps
 * exactly that one). Also normalizes the legacy side to the pairwise
 * step-array model compiled datasheets always carry — single-step cases
 * included, so array payloads cannot be misread as the legacy
 * packet-list deviation.
 *
 * @param {Record<string, any>} suite
 * @returns {Record<string, any>}
 */
function stripDropped(suite) {
  const { name, ...stripped } = suite;
  void name;
  for (const testCase of stripped.cases ?? []) {
    delete testCase.assertion;
    testCase.inputs = [testCase.inputs ?? {}].flat();
    if (testCase.expect !== undefined) {
      testCase.expect = [testCase.expect].flat();
      for (const step of testCase.expect) {
        for (const [portName, expectation] of Object.entries(step ?? {})) {
          const list = Array.isArray(expectation) ? expectation : [expectation];
          const reduced = list.map((entry) => {
            if (Array.isArray(entry)) return entry;
            const operator = Object.keys(entry).find((key) => key !== "path");
            const reducedEntry = operator
              ? { [operator]: entry[operator] }
              : {};
            if (entry.path !== undefined) reducedEntry.path = entry.path;
            return reducedEntry;
          });
          step[portName] = Array.isArray(expectation) ? reduced : reduced[0];
        }
      }
    }
  }
  return stripped;
}

describe("suite to datasheet conversion", () => {
  it("converts a legacy YAML suite into an equivalent datasheet", async () => {
    const [suite] = await loadLegacySuites("spec/fixtures/legacy/repeat.yaml");
    const content = suiteToDatasheet(suite, "repeat.yaml");
    // Only ever writes datasheets that parse back, carrying the semantics
    // the runner actually evaluates
    const reparsed = parseDatasheet(content, "repeat.rec");
    assert.deepStrictEqual(reparsed, stripDropped(suite));
    assert.match(content, /^%rec: FbpSpec\nTopic: Repeat\n/);
    assert.match(
      content,
      /Case: sending a boolean\nSend-in: true\nExpect-out: true\n/,
    );
  });

  it("keeps skips but drops the descriptions the format does not carry", async () => {
    const [suite] = await loadLegacySuites("spec/fixtures/legacy/repeat.yaml");
    const content = suiteToDatasheet(suite, "repeat.yaml");
    // The skipped case keeps its Skip field, loses its assertion
    assert.match(content, /Case: skipped case\nSkip: not applicable in v1\n/);
    assert.doesNotMatch(content, /should not run/);
    assert.ok(suite.name, "fixture carries a suite name");
    assert.ok(
      (suite.cases ?? []).some((testCase) => testCase.assertion),
      "fixture carries case assertions",
    );
  });

  it("refuses to overwrite without --force and converts multi-suite files", async () => {
    const source = await tempCopy(
      "spec/fixtures/legacy/multi.yaml",
      "multi.yaml",
    );
    const first = await convertSpecFiles([source]);
    assert.deepEqual(first.written, [
      join(tempDir ?? "", "multi.rec"),
      join(tempDir ?? "", "multi-2.rec"),
    ]);
    await assert.rejects(convertSpecFiles([source]), /already exists/);
    const forced = await convertSpecFiles([source], { force: true });
    assert.equal(forced.written.length, 2);
    const suites = await loadSuitesFromFile(join(tempDir ?? "", "multi.rec"));
    assert.equal(suites.length, 1);
    assert.equal(suites[0].skip, undefined);
    const skipped = await loadSuitesFromFile(
      join(tempDir ?? "", "multi-2.rec"),
    );
    assert.equal(skipped[0].skip, "entire suite skipped");
  });

  it("converts a JSON suite through the same path", async () => {
    const source = await tempCopy("spec/fixtures/repeat.json", "repeat.json");
    const { written } = await convertSpecFiles([source]);
    assert.deepEqual(written, [join(tempDir ?? "", "repeat.rec")]);
    const content = await readFile(written[0], "utf8");
    assert.match(content, /Topic: Repeat\n/);
  });
});
