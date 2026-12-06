import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadSuitesFromFile } from "../src/loader.js";

describe("spec file loading", () => {
  it("loads a JSON suite", async () => {
    const suites = await loadSuitesFromFile("spec/fixtures/repeat.json");
    assert.equal(suites.length, 1);
    assert.equal(suites[0].name, "Repeat from JSON");
  });
  it("rejects suites without a topic", async () => {
    await assert.rejects(
      loadSuitesFromFile("spec/fixtures/notopic.json"),
      /missing a 'topic'/,
    );
  });
  it("rejects suites with non-array cases", async () => {
    await assert.rejects(
      loadSuitesFromFile("spec/fixtures/badcases.json"),
      /non-array 'cases'/,
    );
  });
  it("rejects unsupported file formats", async () => {
    await assert.rejects(
      loadSuitesFromFile("spec/fixtures/not-a-suite.txt"),
      /Unsupported spec file format/,
    );
  });
  it("rejects YAML with a pointer to the converter", async () => {
    await assert.rejects(
      loadSuitesFromFile("spec/fixtures/legacy/repeat.yaml"),
      /convert them to datasheets with fbp-spec-to-rec/,
    );
  });
});
