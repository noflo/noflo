import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parse, toFBP } from "../src/index.js";

/** Canonical fixture: the full DSL surface. */
function canonical() {
  return {
    name: "main",
    nodes: [
      { entity_id: "Read", component: "ReadFile" },
      { entity_id: "Write", component: "WriteFile" },
      { entity_id: "Other", component: "OtherComp" },
      { entity_id: "Idle", component: "IdleComp" },
    ],
    edges: [
      {
        entity_id: "e1",
        from: { node: "Read", port: "out" },
        to: { node: "Write", port: "in", index: 0 },
      },
      {
        entity_id: "e2",
        from: { node: "Read", port: "out" },
        to: { node: "Other", port: "in", index: 1 },
      },
    ],
    iips: [
      {
        entity_id: "i1",
        from: { data: "hello.txt" },
        to: { node: "Read", port: "in" },
      },
      {
        entity_id: "i2",
        from: { data: 42 },
        to: { node: "Write", port: "in" },
      },
    ],
    exports: [
      {
        entity_id: "x1",
        direction: "inport",
        internal: { node: "Read", port: "in" },
        public: "read",
      },
      {
        entity_id: "x2",
        direction: "outport",
        internal: { node: "Write", port: "out" },
        public: "written",
      },
    ],
    groups: [],
  };
}

describe("toFBP", () => {
  it("round-trips nodes, edges, IIPs, and exports through parse", () => {
    const source = toFBP(canonical());
    const parsed = parse(source);

    // Components
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(parsed.processes).map(([k, v]) => [k, v.component]),
      ),
      {
        Read: "ReadFile",
        Write: "WriteFile",
        Other: "OtherComp",
        Idle: "IdleComp",
      },
    );

    // Edges with port indexes
    const edges = parsed.connections.filter((c) => c.src);
    assert.equal(edges.length, 2);
    assert.deepEqual(
      edges.map((e) => [e.src.process, e.tgt.process, e.tgt.index]),
      [
        ["Read", "Write", 0],
        ["Read", "Other", 1],
      ],
    );

    // IIPs
    const iips = parsed.connections.filter((c) => c.data !== undefined);
    assert.deepEqual(
      iips.map((e) => [e.data, e.tgt.process]),
      [
        ["hello.txt", "Read"],
        [42, "Write"],
      ],
    );

    // Exports
    assert.deepEqual(parsed.inports.read, { process: "Read", port: "in" });
    assert.deepEqual(parsed.outports.written, {
      process: "Write",
      port: "out",
    });
  });

  it("escapes single quotes in string IIPs", () => {
    const source = toFBP({
      nodes: [{ entity_id: "N", component: "Comp" }],
      edges: [],
      iips: [
        {
          entity_id: "i1",
          from: { data: "it's here" },
          to: { node: "N", port: "in" },
        },
      ],
      exports: [],
    });
    assert.match(source, /'it\\'s here'/);
    const parsed = parse(source);
    assert.equal(parsed.connections[0].data, "it's here");
  });

  it("renders expressible metadata and drops coordinates and non-expressible values", () => {
    const source = toFBP({
      nodes: [
        {
          entity_id: "N",
          component: "Comp",
          metadata: { x: 10, y: 22, note: "hello", nested: { a: 1 } },
        },
      ],
      edges: [],
      iips: [],
      exports: [],
    });
    assert.equal(source.trim(), "N(Comp:note=hello)");
    const parsed = parse(source);
    assert.deepEqual(parsed.processes.N.metadata, { note: "hello" });
  });

  it("drops coordinates from output; the extended grammar stays parse-side", () => {
    // Volvelle file_formats.md §4.4: visual coordinates are view state and
    // never land in the canonical .fbp source. Legacy files that carry them
    // still parse (packages/fbp/spec/extension.js); the sidecar
    // (@noflo/graph serializeLayout) is where layout travels.
    const source = toFBP({
      nodes: [
        {
          entity_id: "N",
          component: "Comp",
          metadata: { x: 10.5, y: -22.5 },
        },
      ],
      edges: [],
      iips: [],
      exports: [],
    });
    assert.equal(source.trim(), "N(Comp)");
    const parsed = parse(source);
    assert.equal(parsed.processes.N.metadata, undefined);
  });

  it("drops the legacy ui.x/ui.y coordinate spellings too", () => {
    const source = toFBP({
      nodes: [
        {
          entity_id: "N",
          component: "Comp",
          metadata: { "ui.x": 10, "ui.y": -22, note: "hello" },
        },
        { entity_id: "M", component: "b" },
      ],
      edges: [
        {
          entity_id: "e1",
          from: { node: "N", port: "out" },
          to: { node: "M", port: "in" },
          metadata: { "ui.x": 3, "ui.y": 4, highWaterMark: 100 },
        },
      ],
      iips: [],
      exports: [],
    });
    assert.equal(
      source.trim(),
      "N(Comp:note=hello) out -(highWaterMark=100)> in M(b)",
    );
  });

  it("drops coordinates from edge metadata", () => {
    const source = toFBP({
      nodes: [
        { entity_id: "A", component: "a" },
        { entity_id: "B", component: "b" },
      ],
      edges: [
        {
          entity_id: "e1",
          from: { node: "A", port: "out" },
          to: { node: "B", port: "in" },
          metadata: { x: 3, y: 4, note: "n-1.2" },
        },
      ],
      iips: [],
      exports: [],
    });
    assert.equal(source.trim(), "A(a) out -(note=n-1.2)> in B(b)");
  });

  it("renders deterministically", () => {
    const a = toFBP(canonical());
    const b = toFBP(canonical());
    assert.equal(a, b);
  });

  it("emits an empty string for an empty graph", () => {
    assert.equal(toFBP({ nodes: [], edges: [], iips: [], exports: [] }), "");
  });

  it("rejects non-JSON-able IIP data", () => {
    assert.throws(
      () =>
        toFBP({
          nodes: [{ entity_id: "N", component: "Comp" }],
          edges: [],
          iips: [
            {
              entity_id: "i1",
              from: { data: undefined },
              to: { node: "N", port: "in" },
            },
          ],
          exports: [],
        }),
      /JSON-able/,
    );
  });
});
