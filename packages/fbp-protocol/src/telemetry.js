/**
 * (c) 2021-2026 Henri Bergius
 * SPDX-License-Identifier: EUPL-1.2
 * @module telemetry
 * @description Live streaming telemetry codecs (work document #4 §7):
 *   pub/sub subscriptions (`0x30`) and buffered, delta-encoded flowtrace
 *   chunks (`0x32`). Event storms never hit the wire raw: events buffer
 *   into chunks, each event carrying a uint32 millisecond delta from the
 *   chunk's base timestamp. Flush cadence is the runtime's physical-policy
 *   decision — the requested interval is a client wish, never a constant.
 */
/* @ts-self-types="./telemetry.d.ts" */

import { MsgPack } from "@reticulum/core";
import {
  CMD_FLOWTRACE_CHUNK,
  CMD_PUBSUB_SUB,
  DEFAULT_MDU,
} from "./constants.js";
import { ProtocolError } from "./errors.js";

/**
 * A single flowtrace event as an application-level object: an absolute
 * event type and its payload, offset by a millisecond delta from the chunk
 * base.
 *
 * @typedef {object} FlowtraceEvent
 * @property {number} timeDeltaMs uint32 offset from the chunk's base_timestamp_ms.
 * @property {number} eventType One of {@link EVENT_TYPE}.
 * @property {any} payload Event-type-specific value.
 */

/**
 * An event with an absolute timestamp, as the engine emits it; converted to
 * deltas by {@link flowtraceChunk}.
 *
 * @typedef {object} TimestampedEvent
 * @property {number} timestampMs Absolute event time in epoch milliseconds.
 * @property {number} eventType One of {@link EVENT_TYPE}.
 * @property {any} payload Event-type-specific value.
 * @property {number|string|null} [planeId] The plane the event belongs to;
 *   nil for the main plane. Events from a single subscription may span
 *   planes when the subscription observes multiple hosts.
 */

/**
 * Encode a `0x30 CMD_PUBSUB_SUB`:
 * `[0x30, sub_id, target_type, target_id, requested_flush_interval_ms]`.
 *
 * @param {object} sub
 * @param {string|number} sub.subId Client-chosen subscription identifier.
 * @param {string} sub.targetType What is subscribed to (e.g. a graph or network).
 * @param {string} sub.targetId Identifier of the target.
 * @param {number} sub.requestedFlushIntervalMs Client-requested flush cadence in milliseconds.
 * @returns {Uint8Array}
 */
export function encodePubsubSub({
  subId,
  targetType,
  targetId,
  requestedFlushIntervalMs,
}) {
  assertFlushInterval(requestedFlushIntervalMs);
  if (typeof targetType !== "string" || targetType.length === 0) {
    throw new ProtocolError(
      "target_type must be a non-empty string",
      CMD_PUBSUB_SUB,
    );
  }
  if (typeof targetId !== "string" || targetId.length === 0) {
    throw new ProtocolError(
      "target_id must be a non-empty string",
      CMD_PUBSUB_SUB,
    );
  }
  return MsgPack.encode([
    CMD_PUBSUB_SUB,
    subId,
    targetType,
    targetId,
    requestedFlushIntervalMs,
  ]);
}

/**
 * Decode a `0x30 CMD_PUBSUB_SUB`.
 *
 * @param {Uint8Array} bytes
 * @returns {{ cmd: number, subId: string|number, targetType: string, targetId: string, requestedFlushIntervalMs: number }}
 */
export function decodePubsubSub(bytes) {
  const frame = MsgPack.decode(bytes);
  expectFrame(frame, CMD_PUBSUB_SUB, 5);
  const [, subId, targetType, targetId, requestedFlushIntervalMs] = frame;
  if (typeof targetType !== "string" || targetType.length === 0) {
    throw new ProtocolError(
      "target_type must be a non-empty string",
      CMD_PUBSUB_SUB,
    );
  }
  if (typeof targetId !== "string" || targetId.length === 0) {
    throw new ProtocolError(
      "target_id must be a non-empty string",
      CMD_PUBSUB_SUB,
    );
  }
  assertFlushInterval(requestedFlushIntervalMs);
  return {
    cmd: CMD_PUBSUB_SUB,
    subId,
    targetType,
    targetId,
    requestedFlushIntervalMs,
  };
}

/**
 * Encode a `0x32 CMD_FLOWTRACE_CHUNK`:
 * `[0x32, sub_id, plane_id, base_timestamp_ms, [trace_events_array]]` where each
 * event is the positional tuple `[time_delta_ms, event_type, payload]`. The
 * plane id attributes the whole chunk to the graph instance it was recorded
 * on — nil for the main plane (work document #4 update #32: frugal-path
 * attribution by compact id, never names).
 *
 * @param {object} chunk
 * @param {string|number} chunk.subId Subscription the chunk belongs to.
 * @param {number|string|null} chunk.planeId The plane the events were
 *   recorded on; nil for the main plane.
 * @param {number} chunk.baseTimestampMs Epoch milliseconds of delta zero.
 * @param {FlowtraceEvent[]} chunk.events Delta-encoded events in order.
 * @returns {Uint8Array}
 */
export function encodeFlowtraceChunk({
  subId,
  planeId,
  baseTimestampMs,
  events,
}) {
  assertTimestamp(baseTimestampMs);
  return MsgPack.encode([
    CMD_FLOWTRACE_CHUNK,
    subId,
    planeId ?? null,
    baseTimestampMs,
    events.map(eventTuple),
  ]);
}

/**
 * Convenience builder: absolute-timestamped events in, a complete chunk
 * out. The base timestamp is the earliest event time; deltas are computed
 * from it. Events must arrive in chronological order.
 *
 * @param {object} chunk
 * @param {string|number} chunk.subId
 * @param {number|string|null} [chunk.planeId] The plane the events were
 *   recorded on; nil for the main plane.
 * @param {TimestampedEvent[]} chunk.events Chronologically ordered events.
 * @returns {Uint8Array}
 */
export function encodeFlowtraceChunkFromTimestamps({ subId, planeId, events }) {
  if (!Array.isArray(events) || events.length === 0) {
    throw new ProtocolError(
      "a flowtrace chunk needs at least one event",
      CMD_FLOWTRACE_CHUNK,
    );
  }
  const baseTimestampMs = events[0].timestampMs;
  for (const event of events) {
    assertTimestamp(event.timestampMs);
    if (event.timestampMs < baseTimestampMs) {
      throw new ProtocolError(
        "events must arrive in chronological order",
        CMD_FLOWTRACE_CHUNK,
      );
    }
  }
  return encodeFlowtraceChunk({
    subId,
    planeId,
    baseTimestampMs,
    events: events.map((event) => ({
      timeDeltaMs: event.timestampMs - baseTimestampMs,
      eventType: event.eventType,
      payload: event.payload,
    })),
  });
}

/**
 * Encode absolute-timestamped events into a sequence of `0x32` chunks, each
 * within the peer link's MDU: the runtime-side half of MDU-aware telemetry
 * (work document #57). Events split at chunk boundaries in chronological
 * order; each chunk carries its own `base_timestamp_ms` (its first event),
 * so the receiver's existing decoder consumes the sequence unchanged. A
 * single event whose own chunk would still overflow the budget lands in a
 * solo chunk — oversized telemetry rides the `0x33` carriage at the send
 * boundary, the splitter stays purely a size splitter.
 *
 * @param {object} chunk
 * @param {string|number} chunk.subId Subscription the chunks belong to.
 * @param {number|string|null} [chunk.planeId] The plane the events were recorded on.
 * @param {TimestampedEvent[]} chunk.events Chronologically ordered events.
 * @param {number} [chunk.maxBytes] Per-chunk byte budget. Defaults to the protocol MDU floor.
 * @returns {Uint8Array[]}
 */
export function encodeFlowtraceChunksFromTimestamps({
  subId,
  planeId,
  events,
  maxBytes = DEFAULT_MDU,
}) {
  if (!Array.isArray(events) || events.length === 0) {
    throw new ProtocolError(
      "a flowtrace chunk needs at least one event",
      CMD_FLOWTRACE_CHUNK,
    );
  }
  let previous = events[0].timestampMs;
  for (const event of events) {
    assertTimestamp(event.timestampMs);
    if (event.timestampMs < previous) {
      throw new ProtocolError(
        "events must arrive in chronological order",
        CMD_FLOWTRACE_CHUNK,
      );
    }
    previous = event.timestampMs;
  }
  /** @type {Uint8Array[]} */
  const chunks = [];
  /** @type {TimestampedEvent[]} */
  let batch = [];
  const flushBatch = () => {
    if (batch.length === 0) return;
    chunks.push(
      encodeFlowtraceChunkFromTimestamps({
        subId,
        planeId,
        events: batch,
      }),
    );
    batch = [];
  };
  for (const event of events) {
    if (batch.length > 0) {
      const candidate = encodeFlowtraceChunkFromTimestamps({
        subId,
        planeId,
        events: [...batch, event],
      });
      if (candidate.length > maxBytes) {
        flushBatch();
      }
    }
    batch.push(event);
    // A solo event already over the budget cannot shrink further
    if (batch.length === 1) {
      const solo = encodeFlowtraceChunkFromTimestamps({
        subId,
        planeId,
        events: batch,
      });
      if (solo.length > maxBytes) {
        flushBatch();
      }
    }
  }
  flushBatch();
  return chunks;
}

/**
 * Decode a `0x32 CMD_FLOWTRACE_CHUNK`.
 *
 * @param {Uint8Array} bytes
 * @returns {{ cmd: number, subId: string|number, planeId: number|string|null, baseTimestampMs: number, events: FlowtraceEvent[] }}
 */
export function decodeFlowtraceChunk(bytes) {
  const frame = MsgPack.decode(bytes);
  expectFrame(frame, CMD_FLOWTRACE_CHUNK, 5);
  const [cmd, subId, planeId, baseTimestampMs, tuples] = frame;
  assertTimestamp(baseTimestampMs, cmd);
  if (!Array.isArray(tuples)) {
    throw new ProtocolError("trace_events_array must be an array", cmd);
  }
  /** @type {FlowtraceEvent[]} */
  const events = tuples.map((tuple) => {
    if (!Array.isArray(tuple) || tuple.length !== 3) {
      throw new ProtocolError(
        "each trace event must be a [time_delta_ms, event_type, payload] tuple",
        cmd,
      );
    }
    const [timeDeltaMs, eventType, payload] = tuple;
    if (
      !Number.isInteger(timeDeltaMs) ||
      timeDeltaMs < 0 ||
      timeDeltaMs > 0xffffffff
    ) {
      throw new ProtocolError("time_delta_ms must be a uint32", cmd);
    }
    return { timeDeltaMs, eventType, payload };
  });
  return { cmd, subId, planeId, baseTimestampMs, events };
}

/**
 * Build the DATA event payload envelope: `[src, tgt, value]` — where each
 * ref is the positional tuple `[node_id, port, index?]` or nil (an IIP has
 * no source; an unconnected outport has no target). `node_id` is the graph
 * model's entity id **within the attributed plane** — the exact identifier
 * the `0x14` ops use, so consumers join events against the frame-1
 * topology without name resolution. Nested subgraph instances are their
 * own planes (work document #4 update #33): the chunk's plane_id anchors
 * the tree position through the `0x16` parent chain, so no path arrays
 * travel per event. Bracket events (the stream boundaries) keep their
 * plain label payloads.
 *
 * @param {{ node: string, port: string, index?: number }|null} src
 * @param {{ node: string, port: string, index?: number }|null} tgt
 * @param {any} value
 * @returns {any[]}
 */
export function dataEventEnvelope(src, tgt, value) {
  return [portRef(src), portRef(tgt), value];
}

/**
 * @param {{ node: string, port: string, index?: number }|null} ref
 * @returns {any[]|null}
 */
function portRef(ref) {
  if (!ref) return null;
  /** @type {any[]} */
  const out = [ref.node, ref.port];
  if (ref.index !== undefined) out.push(ref.index);
  return out;
}

/**
 * @param {FlowtraceEvent} event
 * @returns {any[]}
 */
function eventTuple(event) {
  if (event === null || typeof event !== "object") {
    throw new ProtocolError(
      "each trace event must be a [time_delta_ms, event_type, payload] tuple",
      CMD_FLOWTRACE_CHUNK,
    );
  }
  const { timeDeltaMs, eventType, payload } = event;
  if (
    !Number.isInteger(timeDeltaMs) ||
    timeDeltaMs < 0 ||
    timeDeltaMs > 0xffffffff
  ) {
    throw new ProtocolError(
      "time_delta_ms must be a uint32",
      CMD_FLOWTRACE_CHUNK,
    );
  }
  return [timeDeltaMs, eventType, payload];
}

/**
 * @param {number} timestamp
 * @param {number} [opcode]
 * @returns {void}
 */
function assertTimestamp(timestamp, opcode) {
  if (!Number.isInteger(timestamp) || timestamp < 0) {
    throw new ProtocolError(
      "timestamps must be non-negative epoch milliseconds",
      opcode,
    );
  }
}

/**
 * @param {number} interval
 * @param {number} [opcode]
 * @returns {void}
 */
function assertFlushInterval(interval, opcode) {
  if (!Number.isInteger(interval) || interval < 0) {
    throw new ProtocolError(
      "requested_flush_interval_ms must be a non-negative integer",
      opcode,
    );
  }
}

/**
 * @param {any} frame
 * @param {number} opcode
 * @param {number} arity
 * @returns {void}
 */
function expectFrame(frame, opcode, arity) {
  if (!Array.isArray(frame) || frame[0] !== opcode) {
    throw new ProtocolError("unexpected frame opcode", opcode);
  }
  if (frame.length !== arity) {
    throw new ProtocolError(
      `frame must carry exactly ${arity} elements`,
      opcode,
    );
  }
}
