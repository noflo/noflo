//     (c) 2021-2026 Henri Bergius

/**
 * Edge metadata tests for the 2.x grammar extension: connections may carry
 * metadata on the arrow, `A OUT -(key=value)> IN B`. The reference `fbp`
 * parser rejects this syntax, so these cases live outside the shared parity
 * corpus. The divergence is deliberate and backward compatible.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parse, toFBP } from "../src/index.js";

describe("edge metadata: parse", () => {
  it("parses edge metadata into connection.metadata", () => {
    const graph = parse("A(a) OUT -(queueSize=100)> IN B(b)");
    assert.deepEqual(graph.connections[0].metadata, {
      queueSize: "100",
    });
  });

  it("attaches metadata to the edge the arrow belongs to, not others", () => {
    const graph = parse("A(a) -> B(b) -(note=mid)> C(c) OUT -> IN D(d)");
    assert.deepEqual(
      graph.connections.map((c) => c.metadata),
      [undefined, { note: "mid" }, undefined],
    );
  });

  it("parses multiple entries", () => {
    const graph = parse("A(a) -(queueSize=10,note=drop-oldest)> B(b)");
    assert.deepEqual(graph.connections[0].metadata, {
      queueSize: "10",
      note: "drop-oldest",
    });
  });

  it("x and y values parse as numbers, like node metadata", () => {
    const graph = parse("A(a) -(x=10.5,y=-2)> B(b)");
    assert.deepEqual(graph.connections[0].metadata, { x: 10.5, y: -2 });
  });

  it("casts highWaterMark to a number for the core resolver", () => {
    const graph = parse("A(a) -(highWaterMark=1)> B(b)");
    assert.deepEqual(graph.connections[0].metadata, { highWaterMark: 1 });
    assert.equal(typeof graph.connections[0].metadata.highWaterMark, "number");
  });

  it("casts namespaced ui.x and ui.y to numbers", () => {
    const graph = parse("A(Comp:ui.x=10.5,ui.y=-2) -> B(b)");
    assert.deepEqual(graph.processes.A.metadata, { "ui.x": 10.5, "ui.y": -2 });
  });

  it("keeps unknown number-shaped values as strings", () => {
    const graph = parse("A(a) -(version=1.2)> B(b)");
    assert.deepEqual(graph.connections[0].metadata, { version: "1.2" });
  });

  it("parses a bare value as the routes key", () => {
    const graph = parse("A(a) -(debug)> B(b)");
    assert.deepEqual(graph.connections[0].metadata, { routes: "debug" });
  });

  it("carries edge metadata on IIP arrows", () => {
    const graph = parse(
      "'8003' -(priority=high)> LISTEN WebServer(HTTP/Server)",
    );
    assert.equal(graph.connections[0].data, "8003");
    assert.deepEqual(graph.connections[0].metadata, { priority: "high" });
  });

  it("omits the metadata property when the arrow is plain", () => {
    const graph = parse("A(a) -> B(b)");
    assert.equal("metadata" in graph.connections[0], false);
  });

  it("rejects spaces inside the metadata", () => {
    assert.throws(() => parse("A(a) -(note=hello world)> B(b)"));
  });

  it("rejects a space between the arrow parts", () => {
    assert.throws(() => parse("A(a) -(x=1) > B(b)"));
  });

  it("rejects an unterminated arrow", () => {
    assert.throws(() => parse("A(a) -(x=1) B(b)"));
    assert.throws(() => parse("A(a) -(x=1)-> B(b)"));
  });

  it("rejects an empty metadata block", () => {
    assert.throws(() => parse("A(a) -()> B(b)"));
  });

  it("survives validateSchema", () => {
    assert.doesNotThrow(() =>
      parse("A(a) -(x=1)> B(b)", { validateSchema: true }),
    );
  });
});

describe("edge metadata: toFBP", () => {
  it("renders edge metadata on the arrow", () => {
    const source = toFBP({
      nodes: [
        { entity_id: "A", component: "a" },
        { entity_id: "B", component: "b" },
      ],
      edges: [
        {
          entity_id: "e1",
          from: { node: "A", port: "OUT" },
          to: { node: "B", port: "IN" },
          metadata: { highWaterMark: 100 },
        },
      ],
      iips: [],
      exports: [],
      groups: [],
    });
    assert.equal(source.trim(), "A(a) OUT -(highWaterMark=100)> IN B(b)");
  });

  it("round-trips edge metadata through parse", () => {
    const parsed = parse("A(a) OUT -(note=n-1.2,x=3)> IN B(b)");
    const { src, tgt } = parsed.connections[0];
    const source = toFBP({
      nodes: [
        { entity_id: "A", component: "a" },
        { entity_id: "B", component: "b" },
      ],
      edges: [
        {
          entity_id: "e1",
          from: { node: src.process, port: src.port },
          to: { node: tgt.process, port: tgt.port },
          metadata: parsed.connections[0].metadata,
        },
      ],
      iips: [],
      exports: [],
      groups: [],
    });
    const reparsed = parse(source);
    // x is a coordinate: view state that toFBP never writes back
    // (file_formats.md §4.4); the expressible note survives the round trip
    assert.deepEqual(reparsed.connections[0].metadata, { note: "n-1.2" });
  });
});
