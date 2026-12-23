//     @noflo/assembly - Message relay conventions for NoFlo
//     (c) 2021-2026 Henri Bergius
//     (c) 2017-2021 Vladimir Sibirov
//     SPDX-License-Identifier: MIT

/**
 * @file asAssembly module
 * @description Wrap a regular Process API component as an assembly
 *   participant (work document #36). The wrapper's implementation is a
 *   real adapter subgraph built from the mapping configuration. Field
 *   extractors feed the inner component, and a result collector merges
 *   the outputs. The graph the loader runs and the graph `getSource`
 *   reports are the same object.
 */

/* @ts-self-types="./asAssembly.d.ts" */

import { GraphModel } from "@noflo/graph";

import { Component } from "./index.js";

/**
 * @typedef {import("./index.js").AssemblyMessage} AssemblyMessage
 */
/**
 * Port summary harvested from the inner component instance.
 *
 * @typedef {Object} PortSummary
 * @property {string} name
 * @property {boolean} addressable
 * @property {boolean} control
 * @property {boolean} required
 * @property {string} [datatype]
 */
/**
 * Mapping overrides. The key is the inner port name, and the value is
 * the message field name. Use `null` for whole-message mapping: the port
 * receives the entire assembly message. Use `'*'` for the spread mapping
 * on outports. The inner output's keys then merge into the message (work
 * document #35 update #23's out-mapping semantics item).
 *
 * @typedef {Object} AsAssemblyMapping
 * @property {Object<string, string|null>} [in] - Inner inport → msg field
 * @property {Object<string, string|null>} [out] - Inner outport → msg field
 */
/**
 * @typedef {Object} AsAssemblyOptions
 * @property {string} target - Registry-resolvable component name of the inner component; the generated graph references the inner component by this name
 * @property {AsAssemblyMapping} [mapping] - Explicit port ↔ field mapping; unmapped non-control ports default to their own names
 * @property {Object<string, string>} [brackets] - Bracket scope → field key for streamed inner outports (defaults to the outport name, collected as an array)
 */

/**
 * Harvest the port summary of an inner component instance.
 *
 * @param {import("@noflo/noflo").Component} inner
 * @returns {{ inports: PortSummary[], outports: PortSummary[], hasError: boolean }}
 */
function summarizePorts(inner) {
  if (!inner?.inPorts?.ports || !inner?.outPorts?.ports) {
    throw new TypeError(
      `asAssembly: the target must be a component instance with inPorts and outPorts — got ${inner === null ? "null" : typeof inner}${inner?.constructor ? ` (${inner.constructor.name})` : ""}`,
    );
  }
  /** @type {PortSummary[]} */
  const inports = [];
  /** @type {PortSummary[]} */
  const outports = [];
  for (const [name, port] of Object.entries(inner.inPorts.ports)) {
    inports.push({
      name,
      addressable: port.isAddressable(),
      control: Boolean(port.options?.control),
      required: Boolean(port.options?.required),
    });
  }
  for (const [name, port] of Object.entries(inner.outPorts.ports)) {
    /** @type {PortSummary} */
    const summary = {
      name,
      addressable: port.isAddressable(),
      control: false,
      required: false,
    };
    outports.push(summary);
  }
  const hasError = outports.some((p) => p.name === "error");
  return {
    inports: inports.filter((p) => p.name !== "error"),
    outports: outports.filter((p) => p.name !== "error"),
    hasError,
  };
}

/**
 * Resolve the effective inport mapping: inner port name → msg field name,
 * or `null` for whole-message mapping. Unmapped non-control ports default
 * to their own names.
 *
 * @param {PortSummary[]} inports
 * @param {AsAssemblyMapping} [mapping]
 * @returns {Object<string, string|null>}
 */
function resolveInMapping(inports, mapping = {}) {
  /** @type {Object<string, string|null>} */
  const resolved = {};
  for (const port of inports) {
    if (port.control) {
      continue;
    }
    const override = mapping.in?.[port.name];
    if (override === "*") {
      // The spread marker is out-mapping vocabulary: an in-mapping value
      // of '*' would generate an extractor walking a literal '*' key and
      // failing at runtime — rejected at wrap time like the out-side's
      // doubled marker
      throw new TypeError(
        `asAssembly: mapping.in for port '${port.name}' must not be '*' — the spread marker is out-mapping vocabulary`,
      );
    }
    resolved[port.name] = override === undefined ? port.name : override;
  }
  return resolved;
}

/**
 * Resolve the effective outport mapping: inner port name → msg field name.
 * The `error` outport is handled separately (error accumulation) and is
 * not part of the data mapping.
 *
 * @param {PortSummary[]} outports
 * @param {AsAssemblyMapping} [mapping]
 * @returns {Object<string, string>}
 */
function resolveOutMapping(outports, mapping = {}) {
  /** @type {Object<string, string|null>} */
  const resolved = {};
  /** @type {string[]} */
  const replaces = [];
  for (const port of outports) {
    const override = mapping.out?.[port.name];
    if (
      override !== undefined &&
      override !== null &&
      typeof override !== "string"
    ) {
      throw new TypeError(
        `asAssembly: mapping.out for port '${port.name}' must be a field name string or null (got ${JSON.stringify(override)})`,
      );
    }
    resolved[port.name] = override === undefined ? port.name : override;
    if (resolved[port.name] === "errors") {
      throw new Error(
        `asAssembly: mapping.out for port '${port.name}' must not map to 'errors' — the error accumulation owns that field`,
      );
    }
    if (resolved[port.name] === null) {
      replaces.push(port.name);
    }
  }
  if (replaces.length > 1) {
    throw new Error(
      `asAssembly: only one outport may map to null (whole-message replace); got ${replaces.join(", ")}`,
    );
  }
  const spreads = Object.values(resolved).filter((field) => field === "*");
  if (spreads.length > 1) {
    throw new Error(
      `asAssembly: only one outport may map to '*' (the spread mapping); got ${spreads.length}`,
    );
  }
  return resolved;
}

/**
 * Wrap a regular Process API component as an assembly participant.
 *
 * The result is an adapter subgraph. The assembly message fans out to
 * field extractors (one per mapped inner inport). The inner component
 * runs on the extracted values. The result collector merges every inner
 * outport back into the originating message. `msg.errors` accumulates
 * inner errors, data fields overwrite by name, and an outport mapped to
 * `null` replaces the message with the inner output entirely. That is
 * the transform-the-message shape, for example a component that mutates
 * and forwards the message. The accumulated errors carry into the
 * replacement. One message in, one message out. The adapter graph holds
 * no cross-message state.
 *
 * The inner component is referenced by its registry name. The caller
 * registers the inner definition, or it comes from a migrated library.
 * The generated graph resolves it through the same registry the
 * application loaded the wrapper with.
 *
 * Unwrappable shapes (addressable ports) reject loudly. Use
 * `wrapAssembly` for the skip-and-report decoration flow over whole
 * libraries.
 *
 * @param {import("@noflo/noflo").Component} inner - Instantiated inner component; its port metadata drives the mapping
 * @param {AsAssemblyOptions} options - The registry name of the inner component plus optional mapping overrides
 * @returns {GraphModel} The adapter graph, ready to be registered as a component definition (the loader wraps graph models as subgraphs)
 */
export function asAssembly(inner, options) {
  if (!options?.target) {
    throw new Error(
      "asAssembly requires options.target: the registry-resolvable name of the inner component",
    );
  }
  if (inner instanceof Component) {
    throw new Error(
      "asAssembly: component is already an assembly participant — use it directly in the assembly graph; asAssembly bridges regular Process API components only",
    );
  }
  const { inports, outports, hasError } = summarizePorts(inner);
  for (const port of [...inports, ...outports]) {
    if (port.addressable) {
      throw new Error(
        `asAssembly: inner component has an addressable port '${port.name}' — addressable ports are not supported by assembly wrapping (work document #36, v1)`,
      );
    }
  }

  const inMapping = resolveInMapping(inports, options.mapping);
  const outMapping = resolveOutMapping(outports, options.mapping);

  const graph = new GraphModel();
  graph.addNode({ entity_id: "inner", component: options.target });
  // The assembly message fans out to every consumer through a Fork
  graph.addNode({ entity_id: "fanout", component: "assembly-utils/Fork" });

  // Message inport: exported and fed to the fanout
  graph.addExport({
    direction: "inport",
    public: "msg",
    internal: { node: "fanout", port: "in" },
  });

  /** Running merge input index */
  let mergeIndex = 0;

  // Control inports stay exposed on the wrapped signature: they are
  // configuration, not per-message data, so applications feed them
  // through graph defaults or IIPs as they would any subgraph
  for (const port of inports) {
    if (port.control) {
      graph.addExport({
        direction: "inport",
        public: port.name,
        internal: { node: "inner", port: port.name },
      });
    }
  }

  // The result collector merges the original message with the mapped
  // inner outputs; the fanout feeds it the originating message. The
  // collector fires when every mapped field delivered, or when the inner
  // signalled an error instead (work document #36: components signal
  // failure through the error port instead of their data outports).
  // Declared before the extractors so their error legs can wire into it
  const fieldNames = Object.values(outMapping);
  graph.addNode({
    entity_id: "collector",
    component: "assembly-utils/CollectFields",
  });
  graph.addIIP({
    data: JSON.stringify(fieldNames),
    to: { node: "collector", port: "fields" },
  });

  // Field extractors per mapped inner inport
  for (const [innerPort, field] of Object.entries(inMapping)) {
    if (field === null) {
      // Whole-message mapping: the port receives the message itself
      graph.addEdge({
        from: { node: "fanout", port: "out", index: mergeIndex },
        to: { node: "inner", port: innerPort },
      });
      mergeIndex += 1;
      continue;
    }
    const extractNode = `extract_${innerPort}`;
    graph.addNode({
      entity_id: extractNode,
      component: "assembly-utils/ExtractField",
      metadata: { "assembly.field": field },
    });
    graph.addEdge({
      from: { node: "fanout", port: "out", index: mergeIndex },
      to: { node: extractNode, port: "msg" },
    });
    graph.addEdge({
      from: { node: extractNode, port: "out" },
      to: { node: "inner", port: innerPort },
    });
    // An extractor's error — a message lacking the mapped field —
    // accumulates into the collector's error path, so the malformed
    // message completes on the error leg instead of stranding the
    // collector's wait for a field that will never deliver (work
    // document #35 update #13, question (b))
    graph.addEdge({
      from: { node: extractNode, port: "error" },
      to: { node: "collector", port: "error" },
    });
    mergeIndex += 1;
  }

  graph.addEdge({
    from: { node: "fanout", port: "out", index: mergeIndex },
    to: { node: "collector", port: "msg" },
  });
  mergeIndex += 1;

  // Inner outports wire directly to the collector's addressable data
  // connections; the connection index matches the field order the
  // collector was configured with, and bracketed streams are collected
  // into arrays under the field key
  let dataIndex = 0;
  for (const [innerPort] of Object.entries(outMapping)) {
    graph.addEdge({
      from: { node: "inner", port: innerPort },
      to: { node: "collector", port: "data", index: dataIndex },
    });
    dataIndex += 1;
    mergeIndex += 1;
  }

  // Inner errors accumulate into the message through the collector's
  // error port
  if (hasError) {
    graph.addEdge({
      from: { node: "inner", port: "error" },
      to: { node: "collector", port: "error" },
    });
  }

  graph.addExport({
    direction: "outport",
    public: "out",
    internal: { node: "collector", port: "out" },
  });

  return graph;
}
