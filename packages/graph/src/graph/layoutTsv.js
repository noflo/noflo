/**
 * (c) 2021-2026 Henri Bergius
 * SPDX-License-Identifier: EUPL-1.2
 * @file layoutTsv module
 * @description Layout sidecar adapter for the native graph model (work
 *   document #10). Volvelle plain-text conformance (`file_formats.md`):
 *   the canonical `.fbp` graph source carries no visual coordinates (§4.4),
 *   so UI shells persist layout hints in a headered TSV sidecar (§4.3)
 *   named `<name>.layout.tsv` next to the graph file. One row per node or
 *   edge entity that has coordinates; the entity id is the canonical
 *   `entity_id`. Missing coordinates are the `-` missing-value cell.
 *
 *   entity	x	y
 *   Order	120	40
 *   Split	220	40
 *   e1	-	10
 *
 *   Coordinates are the only view state this format carries; everything
 *   else stays in graph metadata. `serializeLayout` renders the sidecar
 *   from a model or canonical shape; `applyLayout` merges a sidecar back
 *   onto a model through the metadata setters, so change events fire for
 *   live editors. Entities the sidecar does not mention are left as-is.
 */
/* @ts-self-types="./layoutTsv.d.ts" */

import { GraphModelError } from "./entities.js";
import { GraphModel } from "./GraphModel.js";

/** The mandatory §4.3 header row. @type {string} */
const HEADER = "entity\tx\ty";

/**
 * @typedef {import("./GraphModel.js").CanonicalGraph} CanonicalGraph
 */

/**
 * True when the value is a coordinate we can serialize: a finite number.
 * Non-finite numbers and numeric strings are not layout, and TSV has no
 * escaping to carry anything else.
 *
 * @param {any} value
 * @returns {boolean}
 */
function isCoordinate(value) {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Render the `.layout.tsv` sidecar for a graph.
 *
 * Accepts a {@link GraphModel} or a plain canonical document (the
 * `GraphModel.serialize()` shape). Rows are sorted by `entity_id`, so the
 * output is deterministic. A graph without coordinates yields the
 * header-only sidecar, which is a valid empty TSV.
 *
 * @param {GraphModel|CanonicalGraph} graph
 * @returns {string} The sidecar text, newline-terminated
 * @throws {TypeError} On an entity id that cannot live in a TSV cell
 *   (tab, carriage return, or line feed)
 */
export function serializeLayout(graph) {
  const canonical = graph instanceof GraphModel ? graph.serialize() : graph;
  /** @type {Array<[string, string, string]>} */
  const rows = [];
  for (const entity of [
    ...(canonical.nodes ?? []),
    ...(canonical.edges ?? []),
  ]) {
    const metadata = entity.metadata ?? {};
    const hasX = isCoordinate(metadata.x);
    const hasY = isCoordinate(metadata.y);
    if (!hasX && !hasY) {
      continue;
    }
    if (/[\t\r\n]/.test(entity.entity_id)) {
      throw new TypeError(
        `entity id ${JSON.stringify(entity.entity_id)} cannot be stored in a .layout.tsv sidecar: TSV cells carry no escaping`,
      );
    }
    rows.push([
      entity.entity_id,
      hasX ? String(metadata.x) : "-",
      hasY ? String(metadata.y) : "-",
    ]);
  }
  rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return `${[HEADER, ...rows.map((row) => row.join("\t"))].join("\n")}\n`;
}

/**
 * Merge a `.layout.tsv` sidecar onto a graph model. Coordinates from the
 * sidecar are set through the metadata setters (emitting `changeNode` /
 * `changeEdge`); every coordinate not mentioned keeps its current value.
 *
 * @param {GraphModel} model - The model mutated in place
 * @param {string} tsv - Sidecar text as written by {@link serializeLayout}
 * @returns {GraphModel} The same model, for chaining
 * @throws {TypeError} On non-GraphModel input, a CRLF sidecar, a missing
 *   trailing newline, or a coordinate cell that is not a number or `-`
 * @throws {GraphModelError} On a sidecar whose header or row shape is
 *   malformed, or whose entity ids are unknown to the model
 */
export function applyLayout(model, tsv) {
  if (!(model instanceof GraphModel)) {
    throw new TypeError("applyLayout merges onto a GraphModel instance");
  }
  if (typeof tsv !== "string") {
    throw new TypeError("layout sidecar must be TSV text");
  }
  if (tsv.includes("\r")) {
    throw new TypeError(
      "layout sidecar carries a carriage return: Volvelle sidecars are LF-only",
    );
  }
  if (!tsv.endsWith("\n")) {
    throw new TypeError("layout sidecar must end with a trailing newline");
  }
  const lines = tsv.slice(0, -1).split("\n");
  if (lines[0] !== HEADER) {
    throw new GraphModelError(
      `layout sidecar must start with the header '${HEADER}'`,
    );
  }
  for (const line of lines.slice(1)) {
    const columns = line.split("\t");
    if (columns.length !== 3) {
      throw new GraphModelError(
        `layout sidecar row '${line}' must have exactly entity, x, and y columns`,
      );
    }
    const [entityId, rawX, rawY] = columns;
    const node = model.node(entityId);
    const edge = node === undefined ? model.edge(entityId) : undefined;
    if (node === undefined && edge === undefined) {
      throw new GraphModelError(
        `layout sidecar references '${entityId}', which the graph does not have`,
      );
    }
    const setMetadata =
      node !== undefined
        ? model.setNodeMetadata.bind(model)
        : model.setEdgeMetadata.bind(model);
    for (const [axis, cell] of [
      ["x", rawX],
      ["y", rawY],
    ]) {
      if (cell === "-") {
        continue;
      }
      const value = Number(cell);
      if (cell.trim() === "" || !Number.isFinite(value)) {
        throw new TypeError(
          `layout sidecar ${axis} for '${entityId}' must be a number or '-', got '${cell}'`,
        );
      }
      setMetadata(entityId, axis, value);
    }
  }
  return model;
}
