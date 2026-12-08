import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseDatasheet } from "../src/datasheet.js";
import { loadSuitesFromFile } from "../src/loader.js";

describe("recfile datasheet parsing", () => {
  it("requires a %rec: FbpSpec descriptor", () => {
    assert.throws(
      () => parseDatasheet("Topic: Repeat\n", "test.rec"),
      /test\.rec:1: datasheets must start with a '%rec: FbpSpec' descriptor/,
    );
    assert.throws(
      () => parseDatasheet("%rec: Something\nTopic: Repeat\n", "test.rec"),
      /unsupported datasheet type 'Something'/,
    );
  });

  it("requires a Topic", () => {
    assert.throws(
      () =>
        parseDatasheet(
          "%rec: FbpSpec\n\nCase: lonely\nSend-In: 1\nExpect-Out: 1\n",
          "test.rec",
        ),
      /missing a 'Topic' field/,
    );
  });

  it("parses the showcase datasheet structure", () => {
    const suite = parseDatasheet(
      [
        "%rec: FbpSpec",
        "Topic: math/LowPass",
        "",
        "# a comment",
        "Case: Smooths noisy voltage spikes",
        "Send-Alpha: 0.5",
        "Send-In: 12.0",
        "Send-In: 16.0",
        "Expect-Out: 14.0",
        "",
        "Case: Rejects NaN samples",
        "Send-In: NaN",
        "Expect-Error: invalid_number",
      ].join("\n"),
      "lowpass.rec",
    );
    assert.equal(suite.topic, "math/LowPass");
    assert.equal(suite.cases.length, 2);
    const [smooths, nanCase] = suite.cases;
    // The repeated Send-In closes the first step: two packets into the
    // stream, the intermediate output is unasserted, the settled output
    // is asserted after the second packet
    assert.deepEqual(smooths.inputs, [{ Alpha: 0.5, In: 12 }, { In: 16 }]);
    assert.deepEqual(smooths.expect, [{}, { Out: { equals: 14 } }]);
    // Single-step cases compile to the step-array form like any other
    // case — never to a bare port map, which the legacy packet-list
    // deviation would misread
    assert.deepEqual(nanCase.inputs, [{ In: Number.NaN }]);
    assert.deepEqual(nanCase.expect, [
      { error: { envelope: { code: "invalid_number" } } },
    ]);
  });

  it("parses NaN, Infinity and bareword values", () => {
    const suite = parseDatasheet(
      [
        "%rec: FbpSpec",
        "Topic: T",
        "Case: literals",
        "Send-In: NaN",
        "Send-Other: -Infinity",
        "Expect-Out: Infinity",
        "Case: barewords",
        "Send-In: hello world",
        "Send-Flag: true",
        "Expect-Out: hello world",
      ].join("\n"),
      "test.rec",
    );
    const [literals, barewords] = suite.cases;
    assert.ok(Number.isNaN(literals.inputs[0].In));
    assert.equal(literals.inputs[0].Other, Number.NEGATIVE_INFINITY);
    assert.equal(literals.expect[0].Out.equals, Number.POSITIVE_INFINITY);
    assert.deepEqual(barewords.inputs, [{ In: "hello world", Flag: true }]);
    assert.deepEqual(barewords.expect, [{ Out: { equals: "hello world" } }]);
  });

  it("treats a run of Send- lines as one step, a repeated port or a send after expectations as a new step", () => {
    const suite = parseDatasheet(
      [
        "%rec: FbpSpec",
        "Topic: T",
        "Case: steps",
        "Send-A: 1",
        "Send-B: 2",
        "Expect-Out: 3",
        "Send-A: 4",
        "Expect-Out: 5",
        "Case: repeated port",
        "Send-A: 1",
        "Send-A: 2",
        "Expect-Out: 3",
      ].join("\n"),
      "test.rec",
    );
    assert.deepEqual(suite.cases[0].inputs, [{ A: 1, B: 2 }, { A: 4 }]);
    assert.deepEqual(suite.cases[0].expect, [
      { Out: { equals: 3 } },
      { Out: { equals: 5 } },
    ]);
    assert.deepEqual(suite.cases[1].inputs, [{ A: 1 }, { A: 2 }]);
    assert.deepEqual(suite.cases[1].expect, [{}, { Out: { equals: 3 } }]);
  });

  it("compiles a single-step array send to the step-array form, not the legacy packet-list shape", () => {
    const suite = parseDatasheet(
      "%rec: FbpSpec\nTopic: T\nCase: array payload\nSend-In: [1, 2, 3]\nExpect-Out: equals [1, 2, 3]\n",
      "test.rec",
    );
    // A bare-object `inputs` with an array value is exactly the legacy
    // packet-list deviation: the compiled model must keep one shape
    assert.deepEqual(suite.cases[0].inputs, [{ In: [1, 2, 3] }]);
    assert.deepEqual(suite.cases[0].expect, [{ Out: { equals: [1, 2, 3] } }]);
  });

  it("maps consecutive Expect- lines on a port to an AND list", () => {
    const suite = parseDatasheet(
      "%rec: FbpSpec\nTopic: T\nCase: anded\nSend-In: 5\nExpect-Out: above 4\nExpect-Out: below 6\n",
      "test.rec",
    );
    assert.deepEqual(suite.cases[0].expect, [
      { Out: [{ above: 4 }, { below: 6 }] },
    ]);
  });

  it("maps a bare [] to the silence expectation", () => {
    const suite = parseDatasheet(
      "%rec: FbpSpec\nTopic: T\nCase: silent\nSend-In: 1\nExpect-Side: []\nExpect-Out: 1\n",
      "test.rec",
    );
    assert.deepEqual(suite.cases[0].expect, [{ Side: [], Out: { equals: 1 } }]);
  });

  it("parses Expect-Error with the predicate vocabulary and the envelope shorthand", () => {
    const suite = parseDatasheet(
      [
        "%rec: FbpSpec",
        "Topic: T",
        "Case: envelope code",
        "Send-In: 1",
        "Expect-Error: invalid_number",
        "Case: path form",
        "Send-In: 1",
        "Expect-Error: path $.message equals Foo",
      ].join("\n"),
      "test.rec",
    );
    assert.deepEqual(suite.cases[0].expect, [
      { error: { envelope: { code: "invalid_number" } } },
    ]);
    assert.deepEqual(suite.cases[1].expect, [
      { error: { path: "$.message", equals: "Foo" } },
    ]);
  });

  it("rejects malformed JSON-shaped values with the JSON error", () => {
    assert.throws(
      () =>
        parseDatasheet(
          '%rec: FbpSpec\nTopic: T\nCase: c\nSend-in: {"errors":[],}\n',
          "test.rec",
        ),
      /test\.rec:4: invalid JSON value/,
    );
    assert.throws(
      () =>
        parseDatasheet(
          '%rec: FbpSpec\nTopic: T\nCase: c\nSend-in: "unterminated\n',
          "test.rec",
        ),
      /invalid JSON value/,
    );
  });

  it("keeps non-JSON-shaped text as bareword strings", () => {
    const suite = parseDatasheet(
      "%rec: FbpSpec\nTopic: T\nCase: c\nSend-v: 2.0.0-alpha.16\nSend-d: 2026-12-06\nExpect-Out: 2026-12-06\n",
      "test.rec",
    );
    assert.deepEqual(suite.cases[0].inputs, [
      { v: "2.0.0-alpha.16", d: "2026-12-06" },
    ]);
  });

  it("parses the predicate vocabulary", () => {
    const suite = parseDatasheet(
      [
        "%rec: FbpSpec",
        "Topic: T",
        "Case: predicates",
        "Send-In: 1",
        "Expect-A: equals 7",
        "Expect-B: approx 14.0 +/- 0.01",
        "Expect-C: above 2",
        "Expect-D: below 2",
        "Expect-E: type string",
        "Expect-F: contains world",
        "Expect-G: haveKeys a b",
        "Expect-H: includeKeys c",
        "Expect-I: noterror",
        "Expect-J: envelope boom",
        "Expect-K: path $.x.y equals alice",
      ].join("\n"),
      "test.rec",
    );
    assert.deepEqual(suite.cases[0].expect, [
      {
        A: { equals: 7 },
        B: { approx: { value: 14, epsilon: 0.01 } },
        C: { above: 2 },
        D: { below: 2 },
        E: { type: "string" },
        F: { contains: "world" },
        G: { haveKeys: ["a", "b"] },
        H: { includeKeys: ["c"] },
        I: { noterror: true },
        J: { envelope: { code: "boom" } },
        K: { path: "$.x.y", equals: "alice" },
      },
    ]);
  });

  it("rejects silence mixed with other expectations on a port", () => {
    assert.throws(
      () =>
        parseDatasheet(
          "%rec: FbpSpec\nTopic: T\nCase: mix\nSend-In: 1\nExpect-Out: 1\nExpect-Out: []\n",
          "test.rec",
        ),
      /silence on port 'Out' cannot combine/,
    );
  });

  it("rejects malformed structure with line-precise errors", () => {
    assert.throws(
      () => parseDatasheet("%rec: FbpSpec\nTopic: T\nSend-In: 1\n", "test.rec"),
      /test\.rec:3: Send-In outside a Case/,
    );
    assert.throws(
      () =>
        parseDatasheet(
          "%rec: FbpSpec\nTopic: T\n\nCase: x\nTopic: U\n",
          "test.rec",
        ),
      /test\.rec:5: field 'Topic' is file-level/,
    );
    assert.throws(
      () =>
        parseDatasheet("%rec: FbpSpec\nTopic: T\nTimeout: fast\n", "test.rec"),
      /test\.rec:3: Timeout expects a finite number/,
    );
    assert.throws(
      () => parseDatasheet("%rec: FbpSpec\nTopic: T\nTopic: T\n", "test.rec"),
      /duplicate 'Topic' field/,
    );
    assert.throws(
      () =>
        parseDatasheet(
          "%rec: FbpSpec\nTopic: T\nCase: empty case\n",
          "test.rec",
        ),
      /case 'empty case' has no Send- or Expect- fields/,
    );
    assert.throws(
      () => parseDatasheet("%rec: FbpSpec\nTopic T\n", "test.rec"),
      /expected a 'Key: Value' field/,
    );
    assert.throws(
      () =>
        parseDatasheet(
          "%rec: FbpSpec\nTopic: T\nCase: approx\nSend-In: 1\nExpect-Out: approx 14 +/ 0.1\n",
          "test.rec",
        ),
      /approx expects/,
    );
  });

  it("expands a degenerate single-process fixture with default exports", () => {
    const suite = parseDatasheet(
      "%rec: FbpSpec\nTopic: Repeat\nFixture: Testee(Repeat)\n\nCase: c\nSend-In: x\nExpect-Out: x\n",
      "test.rec",
    );
    assert.equal(suite.fixture.type, "fbp");
    assert.equal(
      suite.fixture.data,
      "INPORT=Testee.in:in\nOUTPORT=Testee.out:out\nTestee(Repeat)",
    );
  });

  it("keeps explicit multi-process fixtures and uses ; as the statement separator", () => {
    const suite = parseDatasheet(
      "%rec: FbpSpec\nTopic: T\nFixture: INPORT=A.OUT:out; OUTPORT=B.IN:in; A(X); B(Y)\n\nCase: c\nSend-In: 1\nExpect-Out: 1\n",
      "test.rec",
    );
    assert.equal(
      suite.fixture.data,
      "INPORT=A.OUT:out\nOUTPORT=B.IN:in\nA(X)\nB(Y)",
    );
  });

  it("ignores unknown fields", () => {
    const suite = parseDatasheet(
      "%rec: FbpSpec\nTopic: T\nAuthor: someone\n\nCase: c\nNote: a note\nSend-In: 1\nExpect-Out: 1\n",
      "test.rec",
    );
    assert.equal(suite.cases.length, 1);
    assert.equal(suite.cases[0].inputs[0].In, 1);
  });
});

describe("datasheet conformance vectors", () => {
  // Work document #58 item 3: the .rec file and its compiled JSON form
  // must produce the identical suite model. The same vectors are shared
  // with MicroFlo's native reader.
  for (const name of ["repeat", "accumulate", "graph", "approx"]) {
    it(`compiles ${name}.rec identically to its JSON vector`, async () => {
      const rec = await loadSuitesFromFile(
        `spec/fixtures/datasheets/${name}.rec`,
      );
      const json = await loadSuitesFromFile(
        `spec/fixtures/datasheets/${name}.json`,
      );
      assert.deepStrictEqual(rec, json);
    });
  }

  it("loads rec datasheets through the shared loader", async () => {
    const suites = await loadSuitesFromFile(
      "spec/fixtures/datasheets/repeat.rec",
    );
    assert.equal(suites.length, 1);
    assert.equal(suites[0].topic, "Repeat");
    assert.equal(suites[0].cases.length, 3);
  });

  it("round-trips each vector through the canonical serializer exactly", async () => {
    const { readFile } = await import("node:fs/promises");
    const { serializeDatasheet } = await import("../src/datasheet.js");
    for (const name of ["repeat", "accumulate", "graph", "approx"]) {
      const path = `spec/fixtures/datasheets/${name}.rec`;
      const text = await readFile(path, "utf8");
      assert.equal(serializeDatasheet(parseDatasheet(text, path)), text, name);
    }
  });
});
