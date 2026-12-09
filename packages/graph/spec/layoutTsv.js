import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyLayout, GraphModel, serializeLayout } from "../src/index.js";

/** A graph with coordinates on nodes, an edge, and coordinate-less entities. */
function model() {
  const graph = new GraphModel({ name: "main" });
  graph.addNode({ entity_id: "Split", component: "example/SplitAssemblies" });
  graph.addNode({
    entity_id: "Order",
    component: "example/Order",
    metadata: { x: 120, y: 40 },
  });
  graph.addNode({
    entity_id: "Read",
    component: "example/ReadFile",
    metadata: { x: 10.5, y: -22.5 },
  });
  graph.addEdge({
    entity_id: "e1",
    from: { node: "Order", port: "out" },
    to: { node: "Split", port: "in" },
    metadata: { y: 10 },
  });
  graph.addEdge({
    entity_id: "e2",
    from: { node: "Read", port: "out" },
    to: { node: "Split", port: "in" },
  });
  return graph;
}

describe("serializeLayout", () => {
  it("renders the headered TSV sidecar, sorted by entity id", () => {
    assert.equal(
      serializeLayout(model()),
      [
        "entity\tx\ty",
        "Order\t120\t40",
        "Read\t10.5\t-22.5",
        "e1\t-\t10",
        "",
      ].join("\n"),
    );
  });

  it("renders a header-only sidecar for a graph without coordinates", () => {
    const graph = new GraphModel();
    graph.addNode({ entity_id: "Solo", component: "a" });
    assert.equal(serializeLayout(graph), "entity\tx\ty\n");
  });

  it("accepts a plain canonical document", () => {
    assert.equal(
      serializeLayout({
        nodes: [{ entity_id: "N", component: "a", metadata: { x: 5 } }],
        edges: [],
        iips: [],
        exports: [],
      }),
      "entity\tx\ty\nN\t5\t-\n",
    );
  });

  it("ignores non-finite numbers and numeric strings", () => {
    const source = serializeLayout({
      nodes: [
        {
          entity_id: "N",
          component: "a",
          metadata: { x: "120", y: Number.NaN },
        },
      ],
      edges: [],
      iips: [],
      exports: [],
    });
    assert.equal(source, "entity\tx\ty\n");
  });

  it("rejects entity ids that cannot live in a TSV cell", () => {
    assert.throws(
      () =>
        serializeLayout({
          nodes: [{ entity_id: "A\tB", component: "a", metadata: { x: 1 } }],
          edges: [],
          iips: [],
          exports: [],
        }),
      /no escaping/,
    );
    assert.throws(
      () =>
        serializeLayout({
          nodes: [{ entity_id: "A\nB", component: "a", metadata: { x: 1 } }],
          edges: [],
          iips: [],
          exports: [],
        }),
      /no escaping/,
    );
  });
});

describe("applyLayout", () => {
  it("merges coordinates onto the model and fires change events", () => {
    const graph = model();
    /** @type {string[]} */
    const changes = [];
    graph.addEventListener("changeNode", (event) =>
      changes.push(event.detail.entity.entity_id),
    );
    graph.addEventListener("changeEdge", (event) =>
      changes.push(event.detail.entity.entity_id),
    );

    applyLayout(
      graph,
      ["entity\tx\ty", "Split\t220\t40", "e1\t7\t-", ""].join("\n"),
    );

    assert.deepEqual(graph.node("Split").metadata, { x: 220, y: 40 });
    // The sidecar mentions only x for e1; the existing y survives
    assert.deepEqual(graph.edge("e1").metadata, { y: 10, x: 7 });
    // Entities the sidecar does not mention keep their coordinates
    assert.deepEqual(graph.node("Order").metadata, { x: 120, y: 40 });
    // One change event per set key: Split's two coordinates, e1's single one
    assert.deepEqual(changes, ["Split", "Split", "e1"]);
  });

  it("round-trips through serializeLayout", () => {
    const graph = model();
    const sidecar = serializeLayout(graph);
    const restored = new GraphModel({ name: "main" });
    restored.addNode({
      entity_id: "Split",
      component: "example/SplitAssemblies",
    });
    restored.addNode({ entity_id: "Order", component: "example/Order" });
    restored.addNode({ entity_id: "Read", component: "example/ReadFile" });
    restored.addEdge({
      entity_id: "e1",
      from: { node: "Order", port: "out" },
      to: { node: "Split", port: "in" },
    });
    restored.addEdge({
      entity_id: "e2",
      from: { node: "Read", port: "out" },
      to: { node: "Split", port: "in" },
    });

    applyLayout(restored, sidecar);
    assert.deepEqual(restored.serialize(), graph.serialize());
  });

  it("rejects non-GraphModel input and non-text sidecars", () => {
    assert.throws(() => applyLayout({}, "entity\tx\ty\n"), /GraphModel/);
    assert.throws(() => applyLayout(model(), 42), /TSV text/);
  });

  it("rejects malformed sidecars", () => {
    const graph = model();
    assert.throws(() => applyLayout(graph, "entity\txy\n"), /header/);
    assert.throws(
      () => applyLayout(graph, "entity\tx\ty\nSplit\t220\n"),
      /exactly/,
    );
    assert.throws(
      () => applyLayout(graph, "entity\tx\ty\nGhost\t1\t2\n"),
      /does not have/,
    );
    assert.throws(
      () => applyLayout(graph, "entity\tx\ty\nSplit\twide\t40\n"),
      /must be a number/,
    );
    assert.throws(
      () => applyLayout(graph, "entity\tx\ty\nSplit\t220\t40"),
      /trailing newline/,
    );
    assert.throws(
      () => applyLayout(graph, "entity\tx\ty\r\nSplit\t220\t40\r\n"),
      /LF-only/,
    );
  });
});
