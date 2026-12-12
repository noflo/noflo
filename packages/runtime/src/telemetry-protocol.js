/**
 * (c) 2021-2026 Henri Bergius
 * SPDX-License-Identifier: EUPL-1.2
 * @module telemetry-protocol
 * @description Live streaming telemetry (work document #28 phase 4, wire per
 *   work document #4 §7): `0x30` pub/sub subscriptions and `0x32` buffered,
 *   delta-encoded flowtrace chunks.
 *
 *   The runtime buffers execution events per subscription and flushes
 *   chunks on its own cadence — the client's interval is a request, and the
 *   flush policy is the runtime's physical decision (a configurable floor
 *   keeps constrained links from being stormed). Explicit start/stop/dump
 *   commands of 1.x are gone; "dump" is the streamable trace file format.
 */
/* @ts-self-types="./telemetry-protocol.d.ts" */

import {
  CAPABILITY,
  CMD_PUBSUB_SUB,
  DEFAULT_MDU,
  dataEventEnvelope,
  EVENT_TYPE,
  encodeFlowtraceChunksFromTimestamps,
  LIFECYCLE_CODE,
} from "@noflo/fbp-protocol";
import { MsgPack } from "@reticulum/core";

/**
 * A subscription registered by a `0x30` command.
 *
 * @typedef {object} Subscription
 * @property {string|number} subId Client-chosen subscription identifier.
 * @property {string} targetType What was subscribed to.
 * @property {string} targetId
 * @property {number} requestedFlushIntervalMs
 * @property {any} context The link the subscription arrived on.
 * @property {{ timestampMs: number, eventType: number, payload: any, planeId?: string|number|null }[]} buffer
 * @property {number} [overflow] Events dropped past the buffer budget
 *   since the last flush.
 * @property {number|null} [overflowAt] When the first drop happened.
 * @property {any} timer
 */

/**
 * The telemetry protocol handler, bound to a
 * {@link import("./runtime-server.js").RuntimeServer} via
 * {@link TelemetryProtocol#register}.
 */
export class TelemetryProtocol {
  /**
   * @param {object} options
   * @param {import("./network-host.js").NetworkHost} options.host The
   *   network lifecycle host whose events feed the streams.
   * @param {number} [options.flushFloorMs] Lower bound the runtime imposes
   *   on flush cadence regardless of the client's request — the
   *   physics-dictates-policy knob. Defaults to 0 (honor requests).
   * @param {number} [options.flushCeilingMs] Upper bound on the flush
   *   cadence regardless of the client's request. A client can otherwise
   *   buffer every event for days with one huge interval. Defaults to
   *   300000 (5 minutes); the floor wins when it sits above the ceiling.
   * @param {number} [options.maxSubscriptionsPerContext] Subscription
   *   budget per link context. A hostile or buggy client can otherwise
   *   create unbounded subscription state per unique `sub_id`. When the
   *   budget is exhausted the new subscription is rejected and a
   *   `subscriptionlimit` event surfaces on the server. Defaults to 32.
   * @param {number} [options.maxBufferedEvents] Per-subscription buffer
   *   budget, in events. A busy network buffers events until the flush
   *   fires — without a cap, a subscriber holding a long flush interval
   *   would accumulate unbounded memory between flushes. Events past the
   *   budget are dropped; the next flush reports the drop as a synthetic
   *   `0x04 ERROR` flowtrace event. Defaults to 4096.
   * @param {string} [options.stubErrorName] Error name classifying a
   *   process error as raised by a stub component (work document #19's
   *   `StubNotImplementedError`); mapped to `0x09 STUB_ERROR` instead of
   *   `0x04 ERROR` (work document #4 update #9).
   * @param {import("./graph-protocol.js").GraphProtocol} [options.graphProtocol]
   *   The plane registry owner, for effective-plane resolution of
   *   subgraph-sourced events (work document #4 update #42). Optional —
   *   without it, subgraph markers resolve to the host plane.
   */
  constructor(options) {
    this.host = options.host;
    this.flushFloorMs = options.flushFloorMs ?? 0;
    this.flushCeilingMs = options.flushCeilingMs ?? 300_000;
    this.maxSubscriptionsPerContext = options.maxSubscriptionsPerContext ?? 32;
    this.maxBufferedEvents = options.maxBufferedEvents ?? 4096;
    this.stubErrorName = options.stubErrorName ?? "StubNotImplementedError";
    /** @type {import("./graph-protocol.js").GraphProtocol|null} */
    this.graphProtocol = options.graphProtocol ?? null;
    /** Subscriptions keyed per link context, then per sub id. The sub id
     * namespace is client-chosen data: a flat map would let one client
     * replace another's subscription by reusing its id (work document #59
     * finding 3). The inner maps are created on first subscribe.
     *
     * @type {Map<any, Map<string|number, Subscription>>}
     */
    this.byContext = new Map();
  }

  /**
   * Register the `0x30` handler on a runtime server and start observing the
   * host's network events. Requires `TELEMETRY_READ` on the server's
   * advertised mask for subscriptions to be admitted.
   *
   * @param {import("./runtime-server.js").RuntimeServer} server
   * @returns {void}
   */
  register(server) {
    this.server = server;
    server.registerHandler(CMD_PUBSUB_SUB, (decoded, context) => {
      let contextSubs = this.byContext.get(context);
      if (!contextSubs) {
        contextSubs = new Map();
        this.byContext.set(context, contextSubs);
      }
      // The per-context subscription budget keeps one link from growing
      // the store without bound. A re-subscription of the same sub id
      // replaces, it does not count against the budget twice.
      if (
        !contextSubs.has(String(decoded.subId)) &&
        contextSubs.size >= this.maxSubscriptionsPerContext
      ) {
        this.server.dispatchEvent(
          new globalThis.CustomEvent("subscriptionlimit", {
            detail: {
              subId: decoded.subId,
              context,
              limit: this.maxSubscriptionsPerContext,
            },
          }),
        );
        return;
      }
      // The replaced subscription's armed flush timer must be cancelled:
      // otherwise it fires later and flushes a buffer no longer in the
      // store (work document #59 finding 3).
      const prior = contextSubs.get(String(decoded.subId));
      if (prior?.timer) {
        clearTimeout(prior.timer);
        prior.timer = null;
      }
      contextSubs.set(String(decoded.subId), {
        subId: decoded.subId,
        targetType: decoded.targetType,
        targetId: decoded.targetId,
        requestedFlushIntervalMs: decoded.requestedFlushIntervalMs,
        context,
        buffer: [],
        overflow: 0,
        overflowAt: null,
        timer: null,
      });
    });
    this.host.addEventListener("start", () => {
      this.record(EVENT_TYPE.LIFECYCLE, LIFECYCLE_CODE.START);
    });
    this.host.addEventListener("end", () => {
      this.record(EVENT_TYPE.LIFECYCLE, LIFECYCLE_CODE.STOP);
    });
    this.host.addEventListener("ip", (/** @type {any} */ event) => {
      this.#recordIp(event.detail);
    });
    this.host.addEventListener("connection", (/** @type {any} */ event) => {
      this.#recordConnection(event.detail);
    });
    this.host.addEventListener("process-error", (/** @type {any} */ event) => {
      this.#recordError(event.detail);
    });
    // A context that lost (or never had) TELEMETRY_READ holds no
    // subscriptions: a mid-link grant revocation must bite established
    // streams, not only new subscribers (work document #59 finding 2).
    server.addEventListener("capabilitychange", (/** @type {any} */ event) => {
      const { context, mask } = event.detail ?? {};
      if ((mask & CAPABILITY.TELEMETRY_READ) !== CAPABILITY.TELEMETRY_READ) {
        this.dropContext(context);
      }
    });
  }

  /**
   * Drop every subscription belonging to a context — the transport calls
   * this when a link closes. The protocol has no unsubscribe command; link
   * lifetime is the subscription lifetime.
   *
   * @param {any} context
   * @returns {void}
   */
  dropContext(context) {
    const contextSubs = this.byContext.get(context);
    if (!contextSubs) {
      return;
    }
    for (const subscription of contextSubs.values()) {
      if (subscription.timer) {
        clearTimeout(subscription.timer);
        subscription.timer = null;
      }
    }
    this.byContext.delete(context);
  }

  /**
   * Flush every subscription with buffered events, immediately. The flush
   * timers call this per subscription; transports (and tests) that prefer
   * explicit flushing may call it directly.
   *
   * @returns {void}
   */
  flushAll() {
    for (const contextSubs of this.byContext.values()) {
      for (const subscription of contextSubs.values()) {
        this.#flush(subscription);
      }
    }
  }

  /**
   * Observe an additional network host — ephemeral plane hosts started by
   * the execution protocol. Their events flow into the same subscription
   * buffers (work document #4 update #33: one identifier per graph
   * instance, shared by telemetry and commands).
   *
   * @param {import("./network-host.js").NetworkHost} host
   * @returns {void}
   */
  observeHost(host, planeId = null) {
    /** @type {string|number|null} */
    const currentPlane = planeId;
    host.addEventListener("start", () => {
      this.record(EVENT_TYPE.LIFECYCLE, LIFECYCLE_CODE.START, currentPlane);
    });
    host.addEventListener("end", () => {
      this.record(EVENT_TYPE.LIFECYCLE, LIFECYCLE_CODE.STOP, currentPlane);
    });
    host.addEventListener("ip", (/** @type {any} */ event) => {
      this.#recordIp(event.detail, currentPlane);
    });
    host.addEventListener("connection", (/** @type {any} */ event) => {
      this.#recordConnection(event.detail, currentPlane);
    });
    host.addEventListener("process-error", (/** @type {any} */ event) => {
      this.#recordError(event.detail, currentPlane);
    });
  }

  /**
   * Record one network IP event as flowtrace events: brackets become group
   * boundaries (plain string payloads), data becomes the `[src, tgt,
   * value]` envelope of §7 (work document #4 update #42: the live path
   * carries the same envelope as the tracefile). Events sourced inside a
   * nested subgraph resolve to the subgraph's plane first (update #42).
   *
   * @param {any} ip
   * @param {string|number|null} [planeId]
   * @returns {void}
   */
  #recordIp(ip, planeId = null) {
    const effectivePlane = this.#effectivePlaneId(planeId, ip?.subgraph);
    switch (ip?.type) {
      case "openBracket":
        this.record(EVENT_TYPE.BEGIN_BRACKET, ip.data ?? "", effectivePlane);
        break;
      case "closeBracket":
        this.record(EVENT_TYPE.END_BRACKET, ip.data ?? "", effectivePlane);
        break;
      case "data":
        // The value is frugalized before enveloping: an unserializable
        // packet must not take the refs down with it — the refs are the
        // join against the topology.
        this.record(
          EVENT_TYPE.DATA,
          dataEventEnvelope(
            this.#portRef(ip?.socket?.from),
            this.#portRef(ip?.socket?.to),
            frugalPayload(ip.data),
          ),
          effectivePlane,
        );
        break;
      default:
        // Connect/disconnect and other socket events are not flowtrace
        // events.
        break;
    }
  }

  /**
   * Record one boundary stream lifecycle event: an external sender opened
   * or closed a stream into one of the graph's inports (`0x0b
   * CONNECTION_OPEN` / `0x0c CONNECTION_CLOSE`). The wire payload is the
   * positional tuple `[src_node, src_port, tgt_node, tgt_port]` with a nil
   * source — the sender is outside the graph (work documents #40, #45).
   *
   * @param {any} detail
   * @param {string|number|null} [planeId]
   * @returns {void}
   */
  #recordConnection(detail, planeId = null) {
    const to = detail?.socket?.to;
    this.record(
      detail?.open ? EVENT_TYPE.CONNECTION_OPEN : EVENT_TYPE.CONNECTION_CLOSE,
      [null, null, to?.process?.id ?? null, to?.port ?? null],
      planeId,
    );
  }

  /**
   * A socket end as the envelope's port ref: `[node_id, port, index?]` or
   * nil (an IIP has no source; an unconnected outport no target). The
   * node id is the graph model's entity id within the attributed plane —
   * the exact identifier the `0x14` ops use.
   *
   * @param {any} end
   * @returns {{ node: string, port: string, index?: number }|null}
   */
  #portRef(end) {
    if (!end?.process?.id) return null;
    const ref = { node: end.process.id, port: end.port };
    if (typeof end.index === "number") ref.index = end.index;
    return ref;
  }

  /**
   * The plane an event belongs to (work document #4 update #42): events
   * without a subgraph marker belong to the host plane; marked events
   * resolve through the plane registry's parent chain — the engine's
   * internal path (outermost node id first) never travels the wire.
   *
   * @param {string|number|null} hostPlaneId
   * @param {string[]|string|null} subgraphPath
   * @returns {string|number|null}
   */
  #effectivePlaneId(hostPlaneId, subgraphPath) {
    if (
      !this.graphProtocol ||
      subgraphPath === null ||
      subgraphPath === undefined ||
      subgraphPath.length === 0
    ) {
      return hostPlaneId ?? null;
    }
    const path = Array.isArray(subgraphPath) ? subgraphPath : [subgraphPath];
    let parent = hostPlaneId ?? null;
    for (const nodeId of path) {
      const planeId = this.graphProtocol.subgraphPlane(parent, nodeId);
      if (planeId === null) break;
      parent = planeId;
    }
    return parent;
  }

  /**
   * Record a process error, classified as `STUB_ERROR` when it names the
   * stub error class — the event type itself is the classification (work
   * document #4 update #9). Subgraph-sourced errors attribute to the
   * subgraph's plane (update #42).
   *
   * @param {any} detail
   * @param {string|number|null} [planeId]
   * @returns {void}
   */
  #recordError(detail, planeId = null) {
    const error = detail?.error ?? detail;
    const message =
      typeof error?.message === "string"
        ? error.message
        : String(error ?? "unknown error");
    const type =
      error?.name === this.stubErrorName
        ? EVENT_TYPE.STUB_ERROR
        : EVENT_TYPE.ERROR;
    this.record(
      type,
      message,
      this.#effectivePlaneId(planeId, detail?.subgraph),
    );
  }

  /**
   * Record one event into every subscription's buffer.
   *
   * @param {number} eventType
   * @param {any} payload
   * @param {string|number|null} [planeId] The plane the event belongs to;
   *   nil for the main plane (work document #4 update #42).
   * @returns {void}
   */
  record(eventType, payload, planeId = null) {
    if (this.byContext.size === 0) {
      return;
    }
    const timestampMs = Date.now();
    const sanitized = frugalPayload(payload);
    for (const contextSubs of this.byContext.values()) {
      for (const subscription of contextSubs.values()) {
        if (subscription.buffer.length >= this.maxBufferedEvents) {
          // The buffer is a bounded holding area, not a queue: a subscriber
          // with a long flush interval must not accumulate unbounded memory
          // on a busy network. The drop is reported at the next flush.
          subscription.overflow = (subscription.overflow ?? 0) + 1;
          subscription.overflowAt ??= timestampMs;
          continue;
        }
        subscription.buffer.push({
          timestampMs,
          eventType,
          payload: sanitized,
          planeId,
        });
        this.#arm(subscription);
      }
    }
  }

  /**
   * Drop one subscription from its context's map, cancelling its flush
   * timer.
   *
   * @param {Subscription} subscription
   * @returns {void}
   */
  #dropSubscription(subscription) {
    const contextSubs = this.byContext.get(subscription.context);
    if (!contextSubs) {
      return;
    }
    if (contextSubs.get(String(subscription.subId)) === subscription) {
      contextSubs.delete(String(subscription.subId));
      if (contextSubs.size === 0) {
        this.byContext.delete(subscription.context);
      }
    }
    if (subscription.timer) {
      clearTimeout(subscription.timer);
      subscription.timer = null;
    }
  }

  /**
   * @param {Subscription} subscription
   * @returns {void}
   */
  #arm(subscription) {
    if (subscription.timer !== null) {
      return;
    }
    // The client's interval is a request: the runtime floors it to keep
    // constrained links from being stormed and ceilings it so one client
    // cannot buffer every event for days.
    const interval = Math.min(
      Math.max(subscription.requestedFlushIntervalMs, this.flushFloorMs),
      Math.max(this.flushCeilingMs, this.flushFloorMs),
    );
    subscription.timer = setTimeout(() => {
      subscription.timer = null;
      this.#flush(subscription);
    }, interval);
    // Unref where available: a telemetry timer must not keep a Node
    // process alive on its own.
    subscription.timer?.unref?.();
  }

  /**
   * @param {Subscription} subscription
   * @returns {void}
   */
  #flush(subscription) {
    // The flush-time capability recheck is the safety net behind the
    // capabilitychange eviction: a context whose TELEMETRY_READ grant
    // vanished without a refresh event cannot receive chunks, and its
    // dead subscription is evicted on sight.
    const granted = this.server.grantedFor?.(subscription.context) ?? 0;
    if ((granted & CAPABILITY.TELEMETRY_READ) !== CAPABILITY.TELEMETRY_READ) {
      this.#dropSubscription(subscription);
      return;
    }
    if (subscription.buffer.length === 0 && !(subscription.overflow > 0)) {
      return;
    }
    if (subscription.overflow > 0) {
      // Report the overflow as a synthetic flowtrace event, appended
      // after the retained events so the chunk stays chronological.
      const lastTimestamp = subscription.buffer.at(-1)?.timestampMs ?? 0;
      subscription.buffer.push({
        timestampMs: Math.max(subscription.overflowAt ?? 0, lastTimestamp),
        eventType: EVENT_TYPE.ERROR,
        payload: `${subscription.overflow} telemetry events dropped (buffer overflow)`,
        planeId: null,
      });
      subscription.overflow = 0;
      subscription.overflowAt = null;
    }
    const events = subscription.buffer;
    subscription.buffer = [];
    // Group events by their source plane (a subscription may observe
    // multiple planes through observeHost).
    /** @type {Map<string|number|null, typeof events>} */
    const byPlane = new Map();
    for (const event of events) {
      const key = event.planeId ?? null;
      if (!byPlane.has(key)) byPlane.set(key, []);
      byPlane.get(key).push(event);
    }
    for (const [planeId, planeEvents] of byPlane) {
      // MDU-aware telemetry (work document #57): each flush emits as many
      // chunks as the peer link's MDU requires, split chronologically; a
      // single oversized event rides the 0x33 carriage.
      const chunks = encodeFlowtraceChunksFromTimestamps({
        subId: subscription.subId,
        planeId,
        events: planeEvents,
        maxBytes: subscription.context?.mdu ?? DEFAULT_MDU,
      });
      for (const chunk of chunks) {
        this.server.sendCarried(
          chunk,
          subscription.context,
          CAPABILITY.TELEMETRY_READ,
        );
      }
    }
  }
}

/**
 * Frugalize a payload the wire cannot carry: probe-encode it, and on
 * failure replace the value with a type-named placeholder. Serialization
 * failures must never take down the flush loop (work document #4 §7:
 * frugalization is per local policy).
 *
 * @param {any} payload
 * @returns {any}
 */
function frugalPayload(payload) {
  try {
    MsgPack.encode([payload]);
    return payload;
  } catch {
    return `<unserializable ${typeName(payload)}>`;
  }
}

/**
 * @param {any} value
 * @returns {string}
 */
function typeName(value) {
  if (value === null) {
    return "null";
  }
  if (typeof value === "object") {
    return value.constructor?.name?.toLowerCase() ?? "object";
  }
  return typeof value;
}
