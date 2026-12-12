/**
 * (c) 2021-2026 Henri Bergius
 * SPDX-License-Identifier: EUPL-1.2
 * @module @noflo/runtime-client
 * @description The client side of FBP Protocol 2.0 (work document #29):
 *   discovery through announce app_data, zero-trust link establishment,
 *   the graph mirror (epoch handshake, baseline fetch, `0x14` op
 *   consumption), the Two-Step Cache registry client, and plane listing.
 *
 *   Isomorphic: plain ESM over `@reticulum/core` primitives — a Reticulum
 *   instance is injected by the caller, so browsers and server-side
 *   runners share the library. Transports (TCP, BLE, pipes) are provided
 *   by platform packages such as `@reticulum/node`.
 *
 *   Seeded from the runtime's `spec/integration-rnsd.js` hand-rolled
 *   client (work document #28).
 */

/* @ts-self-types="./index.d.ts" */

import {
  ANNOUNCE_ASPECT,
  CMD_BREAKPOINT_CLEAR,
  CMD_BREAKPOINT_SET,
  CMD_CRDT_UPDATE,
  CMD_FLOWTRACE_CHUNK,
  CMD_HWM_SET,
  CMD_OP_REJECTED,
  CMD_PACKET_SEND,
  CMD_PROCESS_CTRL,
  CMD_PROCESS_LIST,
  CMD_RUN_CTRL,
  DEFAULT_MDU,
  decodeAnnounceAppData,
  decodeAuthResponse,
  decodeCompManifest,
  decodeCompSourceRes,
  decodeCrdtStaleEpoch,
  decodeCrdtUpToDate,
  decodeFrame,
  decodeGetStatusRes,
  decodePlaneListRes,
  encodeCompSourceReq,
  encodeCompSyncReq,
  encodeCompWrite,
  encodeCrdtSyncReq,
  encodeCrdtUpdate,
  encodeGetStatus,
  encodePlaneList,
  fitsMdu,
  isFrameRef,
  PROTOCOL_VERSION,
  UPLOAD_PATH,
} from "@noflo/fbp-protocol";
import { GraphModel } from "@noflo/graph";
import {
  Destination,
  fromHex,
  MsgPack,
  Packet,
  PacketType,
} from "@reticulum/core";
import { ExecutionClient } from "./execution.js";
import { RegistryCache } from "./registry-cache.js";
import { SchemaCache } from "./schema-cache.js";

export {
  ANNOUNCE_ASPECT,
  decodeAnnounceAppData,
  decodeAuthResponse,
  decodeCompManifest,
  decodeCrdtStaleEpoch,
  decodeCrdtUpdate,
  decodeCrdtUpToDate,
  decodeFlowtraceChunk,
  decodeGetStatusRes,
  decodeOpRejected,
  decodePlaneListRes,
  encodeCompManifest,
  encodeCompSourceRes,
  encodeCompSyncReq,
  encodeCrdtStaleEpoch,
  encodeCrdtSyncReq,
  encodeCrdtUpdate,
  encodeCrdtUpToDate,
  encodeGetStatus,
  encodeGetStatusRes,
  encodePlaneList,
  encodePlaneListRes,
  encodePubsubSub,
  OP_TYPE,
  PROTOCOL_VERSION,
  RUN_STATE,
} from "@noflo/fbp-protocol";
export { ExecutionClient, PROCESS_ACTIONS, RUN_ACTIONS } from "./execution.js";

/**
 * One registry catalog entry: the manifest's `sigHash` and declared kind,
 * plus the full wire signature once the detail was fetched.
 *
 * @typedef {import("./registry-cache.js").CachedComponent} CachedComponent
 */

/**
 * The component registry as the client knows it: component name to
 * {@linkcode CachedComponent}, after the latest Two-Step Cache sync.
 *
 * @typedef {import("./registry-cache.js").RegistryCatalog} RegistryCatalog
 */
export { RegistryCache } from "./registry-cache.js";
export { SchemaCache } from "./schema-cache.js";
export { TelemetryClient } from "./telemetry.js";
export { UiEventSurface } from "./ui-events.js";

/**
 * Recall a previously learned runtime from the transport's known-destination
 * cache: announces do not reliably echo to late-joining clients within a
 * shared rnsd instance, so a client whose transport state persists (a
 * storage adapter) must be able to rediscover without waiting for the next
 * announce. The cache entries carry the announce app_data.
 *
 * @param {import("@reticulum/core").Reticulum} reticulum
 * @param {string|null} nodeName - Pin to one runtime name; nil accepts the first FBP runtime
 * @returns {{ destinationHash: Uint8Array, nodeName: string }|null}
 */
function recallRuntimeFromCache(reticulum, nodeName) {
  const cache = /** @type {any} */ (reticulum.transport)?.caches
    ?.knownDestinations;
  if (!cache) {
    return null;
  }
  /** @type {{ destinationHash: Uint8Array, nodeName: string }|null} */
  let firstMatch = null;
  for (const [hashHex, entry] of /** @type {any} */ (cache).entries()) {
    if (!entry?.appData) {
      continue;
    }
    try {
      const decoded = decodeAnnounceAppData(new Uint8Array(entry.appData));
      if (decoded.protocolVersion !== PROTOCOL_VERSION) {
        continue;
      }
      if (nodeName && decoded.nodeName !== nodeName) {
        continue;
      }
      const destinationHash = fromHex(hashHex);
      // Prefer a destination whose path is still live: the cache may hold
      // several runs of the same runtime name under different identities,
      // and a dead one would waste the connect attempt
      if (reticulum.transport.hasPath(destinationHash)) {
        return { destinationHash, nodeName: decoded.nodeName };
      }
      firstMatch ??= { destinationHash, nodeName: decoded.nodeName };
    } catch {
      // Not an FBP announce; ignore.
    }
  }
  return firstMatch;
}

/**
 * Subscribe to announce events on a Reticulum instance and resolve with
 * the first FBP Protocol 2.0 runtime announcement (the §3 app_data decode
 * of work document #28). A runtime already known to the transport's
 * destination cache resolves immediately without waiting for an announce
 * echo — within a shared rnsd instance those do not reliably reach
 * late-joining clients.
 *
 * @param {Object} options
 * @param {import("@reticulum/core").Reticulum} options.reticulum - The local Reticulum instance
 * @param {number} [options.timeoutMs] - Reject after this long without a matching announce (default 30s)
 * @param {string} [options.nodeName] - Optionally pin the discovery to one runtime name. Display label only: any node may announce any name, so this filters, it does not authenticate
 * @param {boolean} [options.solicit] - Do not trust the cached entry: solicit a fresh
 *   announce (a forced path request when the destination is known) and only
 *   resolve on a live announce — used when a cached path turned out stale
 * @returns {Promise<{ destinationHash: Uint8Array, nodeName: string, identityHash: string|null }>} The discovered runtime, with the announcer's verified identity hash (hex, or null when the announce carried none) for pinning via {@link connectRuntime}
 */
export async function discoverRuntime(options) {
  const {
    reticulum,
    timeoutMs = 30_000,
    nodeName = null,
    solicit = false,
  } = options;
  // The destination cache hydrates asynchronously from the storage
  // adapter: recall only after the load promise settles
  await /** @type {any} */ (reticulum).persistorLoadPromise?.catch?.(() => {});
  const transport = reticulum.transport;
  const cached = recallRuntimeFromCache(reticulum, nodeName);
  if (!solicit && cached && transport.hasPath(cached.destinationHash)) {
    // Known destination with a live path: connect straight away. The
    // cache carries no verified identity — pinning needs a live announce
    // (or an out-of-band hash passed to connectRuntime).
    return { ...cached, identityHash: null };
  }
  return new Promise((resolve, reject) => {
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    let timer;
    const listener = (/** @type {any} */ event) => {
      if (!event.detail?.appData) {
        return;
      }
      try {
        const decoded = decodeAnnounceAppData(event.detail.appData);
        if (decoded.protocolVersion !== PROTOCOL_VERSION) {
          return;
        }
        if (nodeName && decoded.nodeName !== nodeName) {
          return;
        }
        // The app_data's declared destination hash is self-declared,
        // untrusted data: bind it to the transport-validated announcer
        // before resolving (work document #59 finding 4). An impostor can
        // announce any node name and any declared hash; it cannot fabricate
        // the validated announcer hash the transport event carries.
        if (
          !bytesEqual(
            decoded.destinationHash,
            event.detail.destinationHash,
          )
        ) {
          return;
        }
        cleanup();
        resolve({
          destinationHash: decoded.destinationHash,
          nodeName: decoded.nodeName,
          identityHash: bytesToHex(event.detail.identity?.identityHash),
        });
      } catch {
        // Not an FBP announce; ignore.
      }
    };
    function cleanup() {
      clearTimeout(timer);
      reticulum.transport.removeEventListener("announce", listener);
    }
    timer = setTimeout(() => {
      cleanup();
      reject(new Error("timed out waiting for a runtime announce"));
    }, timeoutMs);
    reticulum.transport.addEventListener("announce", listener);
    if (cached) {
      // Known destination on a stale path: solicit a fresh announce — the
      // transport node answers with the runtime's current announce, which
      // the listener above catches. The transport applies its own
      // solicitation discipline (rate limiting, unresponsive-route
      // marking) via `requestPathAuto`; a forced solicit after a failed
      // link requests unconditionally
      const solicited = solicit
        ? transport.requestPath(cached.destinationHash)
        : transport.requestPathAuto(cached.destinationHash);
      solicited?.catch(() => {
        // Best effort: a periodic announce may still arrive
      });
    }
  });
}

/**
 * A decoded `0x17` rejection: the runtime's explicit "no" to a command
 * (work document #4 updates #34/#35). For refused `0x14` operations the
 * detail carries `{ client_id, logical_clock, entity_id, reason }` so the
 * client can match the rejection to the op it sent and learn why it was
 * refused; for other commands it carries `{ reason, message? }`.
 *
 * @typedef {Object} OpRejection
 * @property {number} rejectedCmd - The command code that was refused
 * @property {number|string|null} planeId - The plane the refused command targeted
 * @property {any} detail - The rejection detail payload
 */

/**
 * Establish a protocol link to a discovered runtime: recall the announce
 * destination, create the link, identify with the client identity, and
 * wait for the runtime's unilateral `0x02` auth response (§4 of work
 * document #28) carrying the capability mask.
 *
 * @param {Object} options
 * @param {import("@reticulum/core").Reticulum} options.reticulum
 * @param {Uint8Array} options.destinationHash - The runtime's announce destination hash
 * @param {import("@reticulum/core").Identity} options.identity - The client identity used for `link.identify()`
 * @param {string} [options.expectedIdentityHash] - Pin the runtime's verified identity (hex, from `discoverRuntime`'s `identityHash` or an out-of-band source): after the link establishes, the runtime's identity must match or the link is torn down and the connect rejected. Node names are display labels, not identities — pin wherever the runtime is known
 * @param {number} [options.timeoutMs] - Auth response timeout (default 15s)
 * @returns {Promise<{ link: import("@reticulum/core").Link, auth: { protocolVersion: number, capabilityMask: number }, client: RuntimeClient }>}
 */
export async function connectRuntime(options) {
  const {
    reticulum,
    destinationHash,
    identity,
    expectedIdentityHash,
    timeoutMs = 15_000,
  } = options;
  const destination = await Destination.recalled(
    ANNOUNCE_ASPECT,
    destinationHash,
    reticulum,
  );
  const link = await destination.createLink();

  /** @type {Uint8Array[]} */
  const frames = [];
  const frameListener = (/** @type {any} */ event) => {
    frames.push(event.detail.packet.payload);
  };
  link.addEventListener("data", frameListener);

  await link.identify(identity);
  const deadline = Date.now() + timeoutMs;
  while (frames.length === 0) {
    if (Date.now() > deadline) {
      link.removeEventListener("data", frameListener);
      throw new Error("timed out waiting for the 0x02 auth response");
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const auth = decodeAuthResponse(frames[0]);
  if (auth.protocolVersion !== PROTOCOL_VERSION) {
    link.removeEventListener("data", frameListener);
    throw new Error(
      `protocol version mismatch: runtime ${auth.protocolVersion}, client ${PROTOCOL_VERSION}`,
    );
  }
  if (expectedIdentityHash !== undefined) {
    // The peer proved its long-term identity during link establishment:
    // an explicitly pinned expectation must match it, or everything the
    // client sends next would go to an impostor (work document #59
    // finding 4).
    const remote = bytesToHex(link.remoteIdentity?.identityHash);
    if (remote === null || remote !== expectedIdentityHash.toLowerCase()) {
      link.removeEventListener("data", frameListener);
      await link.teardown?.();
      throw new Error(
        "runtime identity mismatch: the link's verified identity does not match the pinned one",
      );
    }
  }

  const client = new RuntimeClient({ link, auth });
  return { link, auth, client };
}

/**
 * The protocol client over an established link: frame send/receive, the
 * registry Two-Step Cache client, the graph mirror (epoch handshake,
 * baseline fetch, `0x14` op consumption), and plane listing.
 *
 * Extends EventTarget and re-emits every decoded `0x14` graph op as an
 * `op` event ({ planeId, op }) so mirror consumers can apply remote
 * changes incrementally; inbound execution-control frames (`0x40`–`0x47`
 * family) as typed `execution` events.
 *
 * @extends EventTarget
 */
export class RuntimeClient extends EventTarget {
  /**
   * The serial inbound-processing chain (work document #57): each inbound
   * frame appends to it when a carrier fetch is outstanding, so a carried
   * frame settles before later frames process — ordering is the contract.
   *
   * @type {Promise<void>}
   */
  #ingestChain = Promise.resolve();

  /**
   * Queue depth of the ingest chain: incremented synchronously on every
   * append (carriers always; plain frames while any fetch is outstanding),
   * decremented when that append completes. The synchronous fast path
   * applies only at depth zero — a plain frame must never overtake a
   * queued carrier's fetch, which is exactly the mispairing a boolean
   * flag caused (each append's finally cleared it while later appends
   * were still queued).
   *
   * @type {number}
   */
  #ingestDepth = 0;

  /**
   * @param {Object} options
   * @param {import("@reticulum/core").Link} options.link - The established protocol link
   * @param {{ protocolVersion: number, capabilityMask: number }} options.auth - The decoded auth response
   * @param {string} [options.clientId] - This client's identity in the CRDT op stream; required before `sendGraphOp`
   */
  constructor({ link, auth, clientId }) {
    super();
    this.link = link;
    this.auth = auth;
    /**
     * This client's identity in the CRDT op stream, stamped onto every
     * outgoing `0x14` op. Set by the caller (work document #34 phase 4:
     * the CLI derives it from its persisted Reticulum identity) — ops
     * without a client id cannot be sent.
     *
     * @type {string|null}
     */
    this.clientId = clientId ?? null;
    /**
     * This client's logical clock, incremented per emitted op (work
     * document #4 §5). Monotonic within the process; persisting it
     * across sessions is not required — the runtime takes the max of
     * learned clocks.
     *
     * @type {number}
     */
    this.logicalClock = 0;
    /** @type {GraphModel|undefined} The graph mirror for the main plane */
    this.graph = undefined;
    /** @type {number|string|undefined} The epoch the mirror was baselined at */
    this.epoch = undefined;
    /** @type {(op: any) => void} Applied for each remote `0x14` op */
    this.onGraphOp = () => {};

    /** @type {Uint8Array[]} Frames awaiting a waiter, in arrival order. */
    this.pending = [];
    /** @type {Array<(value: any) => void>} */
    this.waiters = [];

    /**
     * The peer link's usable packet payload. A link exposes its live MDU
     * (negotiated up from the 500-byte protocol floor when the path
     * allows); without one, the protocol floor is the honest answer.
     *
     * @returns {number}
     */
    this.peerMdu = () => this.link?.mdu ?? DEFAULT_MDU;

    /**
     * Push bytes to the runtime's upload path and return the
     * content-addressed token (work document #57): the over-MDU carriage
     * for `0x25` sources, `0x2a` schema bodies, and `0x47` payloads.
     *
     * @type {(bytes: Uint8Array) => Promise<string>}
     */
    this.upload = async (bytes) => {
      const response = await this.link.request(UPLOAD_PATH, bytes);
      const { token } = MsgPack.decode(response);
      if (typeof token !== "string" || token.length === 0) {
        throw new Error("upload reply carried no token");
      }
      return token;
    };

    /**
     * The Two-Step Cache registry client (work document #29 phase 3):
     * local-hash sync, sig-hash-keyed detail caching. Detail requests
     * batch to the peer MDU (work document #57).
     *
     * @type {RegistryCache}
     */
    this.registry = new RegistryCache({
      requestReply: async (payload) => {
        const reply = this.nextFrame();
        await this.send(payload);
        return reply;
      },
      mdu: this.peerMdu,
    });

    /**
     * The client-side schema store (work document #37 phase 2): bodies
     * fetched over `0x28`/`0x29`, digest-verified, closure-complete.
     * Requests batch to the peer MDU; resource-form entries fetch through
     * the same link (work document #57).
     *
     * @type {SchemaCache}
     */
    this.schemas = new SchemaCache({
      requestReply: async (payload) => {
        const reply = this.nextFrame();
        await this.send(payload);
        return reply;
      },
      mdu: this.peerMdu,
      resourceFetch: async (token) => await this.fetchResource(token),
    });

    /**
     * The execution-control sender (work document #29 phase 4):
     * run control, breakpoints, process control, packet injection.
     *
     * @type {import("./execution.js").ExecutionClient}
     */
    this.execution = new ExecutionClient({
      send: (payload) => this.send(payload),
      upload: this.upload,
      mdu: this.peerMdu,
    });

    link.addEventListener("data", (/** @type {any} */ event) => {
      const payload = event.detail.packet.payload;
      let decoded = null;
      try {
        decoded = /** @type {any} */ (decodeFrame(payload));
      } catch {
        // Not a decodable frame; surface as a generic frame event.
      }
      if (this.#ingestDepth > 0 || (decoded && isFrameRef(decoded))) {
        // Queue behind the in-flight work — ordering is the contract
        // (work document #57). Carriers always queue (their fetch is
        // asynchronous); plain frames queue whenever anything is already
        // in flight, so a mid-fetch arrival cannot overtake the queue.
        this.#ingestDepth += 1;
        this.#ingestChain = this.#ingestChain
          .then(() => this.#processInbound(payload))
          .catch(() => {})
          .finally(() => {
            this.#ingestDepth -= 1;
          });
        return;
      }
      // Fast path at depth zero: synchronous dispatch and queueing —
      // consumers that deliver and assert in the same tick keep their
      // semantics.
      this.#dispatchAndQueue(payload, decoded);
    });
  }

  /**
   * Process one inbound frame asynchronously: resolve a `0x33` carrier to
   * its carried bytes first, then dispatch (work document #57).
   *
   * @param {Uint8Array} payload
   * @returns {Promise<void>}
   */
  async #processInbound(payload) {
    // Unwrap carriers, bounded: a hostile or broken runtime could nest a
    // carrier inside a carried frame — an unbounded loop would hang the
    // ingest chain on its own bytes.
    for (let depth = 0; depth < 8; depth += 1) {
      let decoded = null;
      try {
        decoded = /** @type {any} */ (decodeFrame(payload));
      } catch {
        // Not a decodable frame; surface as a generic frame event.
      }
      if (!decoded || !isFrameRef(decoded)) {
        this.#dispatchAndQueue(payload, decoded);
        return;
      }
      try {
        payload = await this.fetchResource(decoded.token);
      } catch (error) {
        // A failed fetch breaks the carried frame's delivery: surface it
        // and keep the chain alive. Armed waiters settle via their own
        // timeouts.
        this.dispatchEvent(
          new CustomEvent("frameerror", {
            detail: { token: decoded.token, error },
          }),
        );
        return;
      }
    }
    // The depth bound hit: the carriage never terminates — surface the
    // last carrier as a frame error rather than dispatching raw carrier
    // bytes into the FIFO, where no consumer could decode them.
    let stuck = null;
    try {
      stuck = decodeFrame(payload);
    } catch {
      // unreachable in practice: the loop exited with a decodable carrier
    }
    this.dispatchEvent(
      new CustomEvent("frameerror", {
        detail: {
          token: /** @type {any} */ (stuck)?.token ?? "unknown",
          error: new Error(
            "nested 0x33 carriage exceeded the unwrapping bound",
          ),
        },
      }),
    );
  }

  /**
   * Dispatch one resolved frame: typed events, the generic `frame` event,
   * and the reply queue. Carriers never reach this — they resolve to the
   * carried frame first (work document #57).
   *
   * @param {Uint8Array} payload
   * @param {any} decoded The decoded frame, or null when undecodable.
   * @returns {void}
   */
  #dispatchAndQueue(payload, decoded) {
    if (decoded) {
      switch (decoded.cmd) {
        case CMD_CRDT_UPDATE:
          this.dispatchEvent(
            new CustomEvent("op", {
              detail: { planeId: decoded.planeId, op: decoded },
            }),
          );
          this.onGraphOp(decoded);
          break;
        case CMD_OP_REJECTED:
          this.dispatchEvent(
            new CustomEvent("oprejected", {
              detail: {
                rejectedCmd: decoded.rejectedCmd,
                planeId: decoded.planeId,
                detail: decoded.detail,
              },
            }),
          );
          break;
        case CMD_PROCESS_LIST:
          this.dispatchEvent(
            new CustomEvent("processlist", {
              detail: { epochId: decoded.epochId, entries: decoded.entries },
            }),
          );
          break;
        case CMD_FLOWTRACE_CHUNK:
          this.dispatchEvent(new CustomEvent("telemetry", { detail: decoded }));
          break;
        case CMD_RUN_CTRL:
        case CMD_BREAKPOINT_SET:
        case CMD_BREAKPOINT_CLEAR:
        case CMD_PROCESS_CTRL:
        case CMD_HWM_SET:
        case CMD_PACKET_SEND:
          this.dispatchEvent(new CustomEvent("execution", { detail: decoded }));
          break;
      }
    }
    this.dispatchEvent(new CustomEvent("frame", { detail: { payload } }));
    // Reply queue: each frame goes to exactly one waiter, in arrival
    // order — concurrent requesters (the UI surface's parallel graph
    // and registry syncs) each get the reply addressed to them.
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter(payload);
    } else {
      // No waiter armed: buffer the frame for a later `nextFrame()`.
      // Bounded so an unread stream cannot grow without limit
      this.pending.push(payload);
      if (this.pending.length > 256) {
        this.pending.shift();
      }
    }
  }

  /**
   * Send a raw protocol payload over the link.
   *
   * @param {Uint8Array} payload
   * @returns {Promise<void>}
   */
  async send(payload) {
    // The link is the packet's destination: a bare DATA datagram with no
    // destination hash (the same shape the runtime's integration client
    // uses over an established link)
    const packet = new /** @type {any} */ (Packet)({
      packetType: PacketType.DATA,
      payload,
    });
    await this.link.send(packet);
  }

  /**
   * Take the next inbound frame payload: a FIFO reply queue where each
   * frame is delivered to exactly one waiter, in arrival order. Frames
   * that arrived while no waiter was armed are served from the buffer.
   * `0x33` carriers are transparent without special handling here: the
   * inbound chain resolves them to the carried frame before queueing, so
   * every payload this returns is a plain frame (work document #57). The
   * returned promise carries a `cancel()` — an abandoned waiter (the
   * sync loop re-arms per frame) must never reject into the void after
   * its consumer left.
   *
   * @param {number} [timeoutMs]
   * @returns {Promise<Uint8Array> & { cancel: () => void }}
   */
  nextFrame(timeoutMs = 15_000) {
    const existing = this.pending.shift();
    if (existing) {
      const resolved = /** @type {any} */ (Promise.resolve(existing));
      resolved.cancel = () => {};
      return resolved;
    }
    /** @type {(value: any) => void} */
    let waiter;
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    let timer;
    const promise = /** @type {any} */ (
      new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          const i = this.waiters.indexOf(waiter);
          if (i !== -1) {
            this.waiters.splice(i, 1);
          }
          reject(new Error("timed out waiting for a frame"));
        }, timeoutMs);
        waiter = (payload) => {
          clearTimeout(timer);
          resolve(payload);
        };
        this.waiters.push(waiter);
      })
    );
    promise.cancel = () => {
      clearTimeout(timer);
      const i = this.waiters.indexOf(waiter);
      if (i !== -1) {
        this.waiters.splice(i, 1);
      }
    };
    return promise;
  }

  /**
   * Fetch one carried frame (or baseline, or resource-form body) from the
   * runtime over the link REQUEST/RESPONSE API: the token names the bytes
   * content-addressed.
   *
   * @param {string} token
   * @param {number} [timeoutMs]
   * @returns {Promise<Uint8Array>}
   */
  fetchResource(token, timeoutMs) {
    return this.link.request(
      token,
      null,
      timeoutMs ? { timeout: timeoutMs } : {},
    );
  }

  /**
   * Registry Two-Step Cache, client side: request the manifest for a
   * registry hash and return the decoded entry list.
   *
   * @param {string} [registryHash] - The locally computed registry hash ("stale" forces a full manifest)
   * @returns {Promise<{ cmd: number, entries: Object<string, any> }>}
   */
  async syncRegistry(registryHash = "stale") {
    // Arm the receive path before the request goes out: the reply may
    // arrive in the same tick as the send
    const reply = this.nextFrame();
    await this.send(encodeCompSyncReq(registryHash));
    return decodeCompManifest(await reply);
  }

  /**
   * Run the Two-Step Cache sync: compute the local registry hash from
   * the known catalog, request the manifest, fetch details for new or
   * changed components, and return the full catalog with signatures.
   *
   * @returns {Promise<RegistryCatalog>}
   */
  syncComponents() {
    return this.registry.sync();
  }

  /**
   * Fetch the schema bodies the synced catalog references (work document
   * #37 phase 2): every port schema digest and component config-catalog
   * digest in the catalog's cached details is requested when not held
   * locally, with closure bundling; every arriving body is digest-verified
   * before it enters the store. A runtime without a schema table answers
   * all-nil and the store stays empty — the degradation ladder, not an
   * error.
   *
   * @param {RegistryCatalog} [catalog] Defaults to the last synced catalog.
   * @returns {Promise<Map<string, Record<string, any>>>} The verified bodies this round fetched.
   */
  async syncSchemaBodies(catalog = this.registry.catalog()) {
    /** @type {Set<string>} */
    const digests = new Set();
    for (const entry of Object.values(catalog)) {
      const signature = /** @type {any} */ (entry).signature;
      if (!signature) continue;
      for (const side of ["in", "out"]) {
        for (const port of signature[side] ?? []) {
          if (port.schema?.digest) digests.add(port.schema.digest);
        }
      }
      if (signature.metadata?.digest) digests.add(signature.metadata.digest);
    }
    const missing = this.schemas.missing([...digests]);
    if (missing.length === 0) {
      return new Map();
    }
    return this.schemas.fetch(missing, { bundle: true });
  }

  /**
   * List the runtime's graph planes (`0x16`).
   *
   * @returns {Promise<{ cmd: number, entries: any[] }>}
   */
  async planes() {
    const reply = this.nextFrame();
    await this.send(encodePlaneList());
    return decodePlaneListRes(await reply);
  }

  /**
   * Ask the runtime for its status (`0x48`): the main plane's epoch,
   * run state, uptime, and the full advertised capability mask.
   *
   * @returns {Promise<{ cmd: number, epochId: number|string, runState: number, uptimeMs: number, advertisedMask: number }>}
   */
  async status() {
    const reply = this.nextFrame();
    await this.send(encodeGetStatus());
    return decodeGetStatusRes(await reply);
  }

  /**
   * Read a component's source from the runtime (`0x26`): nil when the
   * runtime holds no source for the component. Sources over the peer
   * link's MDU arrive as `{"rns": token}` references (work document
   * #57); the bytes are fetched over the same link and returned as the
   * source string, so callers never see the carriage.
   *
   * @param {string} componentName - Library-namespaced component name
   * @returns {Promise<{ cmd: number, componentName: string, source: string|null }>}
   */
  async getSource(componentName) {
    const reply = this.nextFrame();
    await this.send(encodeCompSourceReq(componentName));
    const decoded = decodeCompSourceRes(await reply);
    if (decoded.rnsToken === undefined) {
      return {
        cmd: decoded.cmd,
        componentName: decoded.componentName,
        source: decoded.source ?? null,
      };
    }
    const bytes = await this.fetchResource(decoded.rnsToken);
    return {
      cmd: decoded.cmd,
      componentName: decoded.componentName,
      source: new TextDecoder().decode(bytes),
    };
  }

  /**
   * Write a component's full source to the runtime (`0x25`, atomic).
   * Sources over the peer link's MDU travel the upload path: the bytes
   * push content-addressed and the frame carries the `{"rns": token}`
   * reference form (work document #57). The registry hash changes; the
   * next Two-Step sync picks up the new signature.
   *
   * @param {string} componentName - Library-namespaced component name
   * @param {string} source - Full source string
   * @returns {Promise<void>}
   */
  async setSource(componentName, source) {
    const inline = encodeCompWrite(componentName, source);
    if (fitsMdu(inline, this.peerMdu())) {
      return this.send(inline);
    }
    const token = await this.upload(new TextEncoder().encode(source));
    return this.send(encodeCompWrite(componentName, { rns: token }));
  }

  /**
   * The graph mirror sync (§5 of work document #28): run the epoch
   * handshake for the main plane. On `0x11 UP_TO_DATE` the existing
   * mirror stands; on `0x12 STALE_EPOCH` the canonical baseline is
   * fetched via `link.request` and imported into the mirror.
   *
   * @param {Object} [options]
   * @param {string} [options.planeId] - Plane id (nil = main graph)
   * @param {string} [options.epochId] - The client's current epoch ("0000" = no mirror)
   * @param {Object<string, number>} [options.clocks] - Per-client logical clocks
   * @param {number} [options.timeoutMs] - Baseline fetch timeout
   * @returns {Promise<{ upToDate: boolean, epochId: string, graph: GraphModel }>} The mirror after sync
   */
  async syncGraph(options = {}) {
    /** @type {number|string|undefined} */
    const currentEpoch = this.epoch;
    const {
      planeId = null,
      epochId = currentEpoch ?? "0000",
      clocks = {},
      timeoutMs = 30_000,
    } = options;
    let deadline = Date.now() + timeoutMs;
    let reply = this.nextFrame(Math.max(1000, deadline - Date.now()));
    await this.send(encodeCrdtSyncReq(planeId, epochId, clocks));
    for (;;) {
      const frame = await reply;
      deadline = Date.now() + timeoutMs;
      try {
        const upToDate = decodeCrdtUpToDate(frame);
        if (upToDate.cmd === 0x11 && upToDate.epochId === epochId) {
          this.epoch = epochId;
          return {
            upToDate: true,
            epochId: /** @type {string} */ (epochId),
            graph: /** @type {GraphModel} */ (this.graph ?? new GraphModel()),
          };
        }
      } catch {
        // Not an UP_TO_DATE frame; try STALE_EPOCH.
      }
      let stale;
      try {
        stale = decodeCrdtStaleEpoch(frame);
      } catch {
        // Neither an UP_TO_DATE nor a STALE_EPOCH frame: keep waiting
        // for the handshake reply
        reply = this.nextFrame(Math.max(1000, deadline - Date.now()));
        continue;
      }
      if (stale.cmd !== 0x12) {
        reply = this.nextFrame(Math.max(1000, deadline - Date.now()));
        continue;
      }
      this.epoch = stale.newEpochId;
      // Fetch the baseline; frames landing while the resource transfer is
      // in flight buffer in `pending` for the next `nextFrame()` caller
      const baseline = await this.link.request(stale.rnsResourceHash);
      // The runtime serves the canonical serialization (the epoch is its
      // content hash), not FBP JSON
      const canonical = JSON.parse(new TextDecoder().decode(baseline));
      this.graph = GraphModel.fromCanonical(canonical);
      return {
        upToDate: false,
        epochId: /** @type {string} */ (stale.newEpochId),
        graph: /** @type {GraphModel} */ (this.graph),
      };
    }
  }

  /**
   * Emit a `0x14` graph op to the runtime. The client id and logical
   * clock default to the client's own (`clientId`, `logicalClock`
   * incremented per emission) so callers send semantic ops without
   * touching CRDT bookkeeping.
   *
   * @param {Object} op
   * @param {number|string} [op.planeId] - the plane id (per the codec d.ts, non-nil)
   * @param {string} [op.clientId] - Defaults to the client's own id
   * @param {number} [op.logicalClock] - Defaults to the next clock tick
   * @param {number} op.opType
   * @param {string} op.entityId
   * @param {any} op.payload
   * @returns {Promise<void>}
   */
  async sendGraphOp(op) {
    const clientId = op.clientId ?? this.clientId;
    if (!clientId) {
      throw new Error(
        "the client has no CRDT identity: set clientId before emitting graph ops",
      );
    }
    let logicalClock = op.logicalClock;
    if (logicalClock === undefined) {
      this.logicalClock += 1;
      logicalClock = this.logicalClock;
    }
    await this.send(
      encodeCrdtUpdate({
        ...op,
        planeId: op.planeId ?? null,
        clientId,
        logicalClock,
      }),
    );
  }

  /**
   * Tear down the link.
   *
   * @returns {Promise<void>}
   */
  async close() {
    await this.link.teardown();
  }
}

/**
 * Compare two byte arrays for equality.
 *
 * @param {Uint8Array|undefined} a
 * @param {Uint8Array|undefined} b
 * @returns {boolean}
 */
function bytesEqual(a, b) {
  if (!a || !b || a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Encode bytes as lowercase hex, or null when there is nothing to encode.
 *
 * @param {Uint8Array|undefined} bytes
 * @returns {string|null}
 */
function bytesToHex(bytes) {
  if (!bytes) {
    return null;
  }
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}
