import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  parseFbpManifestRec,
  serializeFbpManifestRec,
} from "../src/fbp-manifest-rec.js";

// Conformance vectors: golden recfiles with their expected model, over
// the grammar's full field matrix (work document #60 item 3, the #58
// golden-vector pattern). The goldens are exact `rec → model → rec`
// round-trips: one spelling per construct, byte-stable.
const fixturesDir = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "manifests",
);

/**
 * @param {string} name
 * @returns {string}
 */
const readFixture = (name) =>
  fs.readFileSync(path.join(fixturesDir, name), "utf8");

/**
 * @param {string} name
 * @returns {Record<string, any>}
 */
const readModel = (name) => JSON.parse(readFixture(`${name}.model.json`));

describe("FbpManifest golden vectors", () => {
  for (const name of ["full", "minimal"]) {
    it(`parses ${name}.rec to its expected model`, () => {
      assert.deepStrictEqual(
        parseFbpManifestRec(readFixture(`${name}.rec`)),
        readModel(name),
      );
    });

    it(`serializes the ${name} model back to the exact golden bytes`, () => {
      assert.equal(
        serializeFbpManifestRec(readModel(name)),
        readFixture(`${name}.rec`),
      );
    });

    it(`round-trips ${name}.rec byte-stably`, () => {
      const rec = readFixture(`${name}.rec`);
      assert.equal(serializeFbpManifestRec(parseFbpManifestRec(rec)), rec);
    });
  }

  it("parses tolerant.rec despite comments, unknown fields, an unknown record type and CRLF endings", () => {
    assert.deepStrictEqual(
      parseFbpManifestRec(readFixture("tolerant.rec")),
      readModel("tolerant"),
    );
  });

  it("strips a UTF-8 BOM", () => {
    assert.deepStrictEqual(
      parseFbpManifestRec(`\uFEFF${readFixture("minimal.rec")}`),
      readModel("minimal"),
    );
  });

  it("accepts the JSON array spelling of list fields", () => {
    const model = parseFbpManifestRec(
      readFixture("minimal.rec").replace(
        "Platforms: node",
        'Platforms: ["browser","node"]',
      ),
    );
    assert.deepEqual(model.components[0].platforms, ["browser", "node"]);
  });

  it("keeps strings that would otherwise re-parse as JSON distinct through a round-trip", () => {
    const rec = readFixture("minimal.rec").replace(
      "Type: elementary",
      'Type: elementary\nDescription: "null"',
    );
    const model = parseFbpManifestRec(rec);
    assert.equal(model.components[0].description, "null");
    assert.equal(
      serializeFbpManifestRec(model),
      readFixture("minimal.rec").replace(
        "Type: elementary",
        'Type: elementary\nDescription: "null"',
      ),
    );
  });

  it("expands a structured port object with defaults for absent fields", () => {
    const rec = readFixture("minimal.rec").replace(
      "In-in: all",
      'In-in: {"datatype":"string","required":true}',
    );
    const model = parseFbpManifestRec(rec);
    assert.deepEqual(model.components[0].signature.inports[0], {
      name: "in",
      datatype: "string",
      addressable: false,
      description: null,
      required: true,
      control: false,
      schema: null,
      guard: null,
    });
  });
});

describe("FbpManifest parse failure modes", () => {
  /**
   * @param {string} text
   * @param {RegExp} expected
   * @returns {void}
   */
  const rejects = (text, expected) => {
    assert.throws(() => parseFbpManifestRec(text), expected);
  };

  it("requires the descriptor", () => {
    rejects("Npm: noflo-bare\n", /missing '%rec: FbpManifest' descriptor/);
  });

  it("rejects a foreign descriptor", () => {
    rejects(
      "%rec: FbpSpec\nNpm: noflo-bare\n",
      /expected descriptor '%rec: FbpManifest'/,
    );
  });

  it("rejects a descriptor after fields", () => {
    rejects(
      "%rec: FbpManifest\nNpm: noflo-bare\n\n%rec: FbpManifest\n",
      /the %rec descriptor must precede all fields/,
    );
  });

  it("requires the npm package name", () => {
    rejects("%rec: FbpManifest\nId: demo\n", /missing required 'Npm' field/);
  });

  it("rejects duplicate library fields", () => {
    rejects("%rec: FbpManifest\nNpm: a\nNpm: b\n", /duplicate 'Npm' field/);
  });

  it("rejects a floating field after the library record", () => {
    rejects(
      "%rec: FbpManifest\nNpm: a\n\nDescription: orphan\n",
      /expected a record opener field/,
    );
  });

  it("rejects records not separated by a blank line", () => {
    rejects(
      "%rec: FbpManifest\nNpm: a\n\nComponent: X\nPath: p\nType: elementary\nPlatforms: node\nComponent: Y\nPath: q\nType: elementary\nPlatforms: node\n",
      /records must be separated by a blank line/,
    );
  });

  it("fails malformed JSON-shaped values with the JSON fault", () => {
    rejects(
      '%rec: FbpManifest\nNpm: a\n\nComponent: X\nPath: p\nType: elementary\nPlatforms: node\nIn-in: {"datatype":}\n',
      /invalid JSON value/,
    );
  });

  it("rejects an unknown component type", () => {
    rejects(
      "%rec: FbpManifest\nNpm: a\n\nComponent: X\nPath: p\nType: gadget\nPlatforms: node\n",
      /'Type' must be one of/,
    );
  });

  it("requires platforms", () => {
    rejects(
      "%rec: FbpManifest\nNpm: a\n\nComponent: X\nPath: p\nType: elementary\n",
      /missing required 'Platforms' field/,
    );
  });

  it("rejects an empty platform list", () => {
    rejects(
      "%rec: FbpManifest\nNpm: a\n\nComponent: X\nPath: p\nType: elementary\nPlatforms: []\n",
      /'Platforms' must list at least one platform/,
    );
  });

  it("requires a schema path", () => {
    rejects(
      "%rec: FbpManifest\nNpm: a\n\nSchema: demo/order\nDigest: 4a5e1e4baab89f3a32518a9c42e1f8d5e9a2b3c4d5e6f708192a3b4c5d6e7f80\n",
      /missing required 'Path' field/,
    );
  });

  it("rejects a digest outside the SHA-256 hex vocabulary", () => {
    rejects(
      "%rec: FbpManifest\nNpm: a\n\nSchema: demo/order\nDigest: nope\nPath: schemas/x.json\n",
      /'Digest' must be a 64-character lowercase hex SHA-256 digest/,
    );
  });

  it("rejects duplicate records", () => {
    rejects(
      "%rec: FbpManifest\nNpm: a\n\nSchema: demo/order\nDigest: 4a5e1e4baab89f3a32518a9c42e1f8d5e9a2b3c4d5e6f708192a3b4c5d6e7f80\nPath: schemas/a.json\n\nSchema: demo/order\nDigest: 4a5e1e4baab89f3a32518a9c42e1f8d5e9a2b3c4d5e6f708192a3b4c5d6e7f80\nPath: schemas/b.json\n",
      /duplicate 'Schema' record for 'demo\/order'/,
    );
  });

  it("rejects duplicate fields inside a record", () => {
    rejects(
      "%rec: FbpManifest\nNpm: a\n\nSchema: demo/order\nDigest: 4a5e1e4baab89f3a32518a9c42e1f8d5e9a2b3c4d5e6f708192a3b4c5d6e7f80\nDigest: 4a5e1e4baab89f3a32518a9c42e1f8d5e9a2b3c4d5e6f708192a3b4c5d6e7f80\nPath: schemas/a.json\n",
      /duplicate 'Digest' field/,
    );
  });

  it("rejects duplicate ports", () => {
    rejects(
      "%rec: FbpManifest\nNpm: a\n\nComponent: X\nPath: p\nType: elementary\nPlatforms: node\nIn-in: string\nIn-in: all\n",
      /duplicate port 'in' on inports/,
    );
  });

  it("rejects a port field without a port name", () => {
    rejects(
      "%rec: FbpManifest\nNpm: a\n\nComponent: X\nPath: p\nType: elementary\nPlatforms: node\nIn-: string\n",
      /'In-' requires a port name/,
    );
  });

  it("rejects references outside subgraphs", () => {
    rejects(
      "%rec: FbpManifest\nNpm: a\n\nComponent: X\nPath: p\nType: elementary\nPlatforms: node\nReferences: other/Thing\n",
      /'References' is only valid on a subgraph record/,
    );
  });

  it("rejects a port object without a datatype", () => {
    rejects(
      '%rec: FbpManifest\nNpm: a\n\nComponent: X\nPath: p\nType: elementary\nPlatforms: node\nIn-in: {"required":true}\n',
      /port 'in' object requires a string 'datatype'/,
    );
  });

  it("rejects non-array examples", () => {
    rejects(
      '%rec: FbpManifest\nNpm: a\n\nSchema: demo/order\nDigest: 4a5e1e4baab89f3a32518a9c42e1f8d5e9a2b3c4d5e6f708192a3b4c5d6e7f80\nPath: schemas/a.json\nExamples: {"order":7}\n',
      /'Examples' must be a JSON array/,
    );
  });

  it("rejects an empty record opener value", () => {
    rejects(
      "%rec: FbpManifest\nNpm: a\n\nComponent:\n",
      /'Component' record requires a value/,
    );
  });
});

describe("FbpManifest serialize failure modes", () => {
  const minimal = readModel("minimal");

  it("requires a manifest object", () => {
    assert.throws(
      // @ts-expect-error exercising the runtime guard
      () => serializeFbpManifestRec(null),
      /requires a manifest object/,
    );
  });

  it("rejects a foreign format discriminator", () => {
    assert.throws(
      () => serializeFbpManifestRec({ ...minimal, format: "noflo-package" }),
      /expected format 'noflo-manifest'/,
    );
  });

  it("rejects an unsupported version", () => {
    assert.throws(
      () => serializeFbpManifestRec({ ...minimal, version: 2 }),
      /unsupported manifest version/,
    );
  });

  it("rejects a digest outside the SHA-256 hex vocabulary", () => {
    const model = structuredClone(minimal);
    model.schemas["demo/order"] = { digest: "nope", path: "schemas/x.json" };
    assert.throws(
      () => serializeFbpManifestRec(model),
      /must be a 64-character lowercase hex SHA-256 digest/,
    );
  });

  it("rejects a component without platforms", () => {
    const model = structuredClone(minimal);
    model.components[0].platforms = [];
    assert.throws(
      () => serializeFbpManifestRec(model),
      /must list at least one platform/,
    );
  });

  it("rejects port names outside the field-key vocabulary", () => {
    const model = structuredClone(minimal);
    model.components[0].signature.inports[0].name = "in.bad";
    assert.throws(
      () => serializeFbpManifestRec(model),
      /not expressible in a field key/,
    );
  });

  it("rejects list fields with non-string entries", () => {
    const model = structuredClone(minimal);
    model.components[0].platforms = /** @type {any} */ (["node", 7]);
    assert.throws(
      () => serializeFbpManifestRec(model),
      /'Platforms' must be a string array/,
    );
  });
});
