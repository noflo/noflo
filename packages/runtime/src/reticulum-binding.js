/**
 * (c) 2021-2026 Henri Bergius
 * SPDX-License-Identifier: EUPL-1.2
 * @module reticulum-binding
 * @description The Reticulum transport binding (work document #28 phase 6):
 *   binds a {@link import("./runtime-server.js").RuntimeServer} to the mesh.
 *   The binding owns the announce side of the RNS bootstrap (work document
 *   #4 §3) and the link lifecycle (§4); the runtime core owns everything
 *   else.
 *
 *   - A single-purpose IN destination announces under a stable aspect, its
 *     app_data the positional `msgpack([ protocol_version,
 *     destination_hash_raw16, node_name ])` of work document #4 §3 — a
 *     scanning client learns compatibility before spending link
 *     establishment airtime and Proof-of-Work.
 *   - Incoming LINKREQUESTs are answered; on each established link, the
 *     peer's verified identity (Reticulum's `link.identify()`, zero-trust)
 *     triggers the unilateral `0x02` auth response, and every decrypted
 *     DATA packet feeds the server's frame router with the link as context.
 *   - Epoch baselines for `0x12` stale-epoch replies are served through the
 *     link REQUEST/RESPONSE API: the resource token is the truncated SHA-256
 *     of the canonical graph bytes (content-addressed, like the epoch id
 *     itself), registered as the request path so a client can call
 *     `link.request(token)` with the token the wire carried. The same
 *     machinery carries every oversized frame (work document #57): the
 *     `0x33` carriage serves over-MDU replies capability-gated per command
 *     family, and the upload path receives over-MDU client payloads
 *     (`0x25` sources, `0x2a` schema bodies, `0x47` packet payloads)
 *     content-addressed per link, inert until a frame consumes them.
 *
 *   Isomorphic: the binding never constructs interfaces — the application
 *   brings its own `Reticulum` instance (TCP on servers, WebSocket/WebRTC in
 *   browsers). The destination is injectable for testing.
 */
/* @ts-self-types="./reticulum-binding.d.ts" */

import {
  ANNOUNCE_ASPECT,
  CAPABILITY,
  decodeFrame,
  encodeAnnounceAppData,
  fitsMdu,
  UPLOAD_PATH,
} from "@noflo/fbp-protocol";
import {
  Destination,
  DestType,
  Identity,
  LinkStatus,
  MsgPack,
  Packet,
  PacketType,
} from "@reticulum/core";

/**
 * The default destination aspect runtimes announce under: the protocol's
 * {@link ANNOUNCE_ASPECT} (`fbp.runtime`) — a stable discovery filter named
 * for the protocol, not any single runtime.
 *
 * @type {string}
 */
export const DEFAULT_ASPECT = ANNOUNCE_ASPECT;

/**
 * Options for {@link ReticulumBinding}.
 *
 * @typedef {object} ReticulumBindingOptions
 * @property {import("./runtime-server.js").RuntimeServer} options.server
 * @property {import("@reticulum/core").Reticulum} options.reticulum The
 *   application's RNS instance, with its interfaces already attached.
 * @property {import("@reticulum/core").Identity} options.identity The
 *   runtime's long-term identity.
 * @property {string} options.nodeName Human-readable runtime node name,
 *   carried in the announce app_data.
 * @property {string} [options.aspect] Destination aspect; defaults to
 *   {@link DEFAULT_ASPECT}.
 * @property {number} [options.announceIntervalMs] Announce cadence — the
 *   runtime's physical-policy decision; defaults to the RNS library floor.
 * @property {number} [options.maxResources] Budget for concurrently served
 *   baseline resources. Each `0x12` stale-epoch reply registers the
 *   current baseline under its content hash; without a cap a long-lived,
 *   heavily edited runtime would accumulate one full serialization per
 *   distinct graph state. Oldest-served baselines are evicted first.
 *   Defaults to 16.
 * @property {number} [options.maxUploadBytes] Per-link byte budget for
 *   buffered upload payloads (work document #57). Oldest-buffered uploads
 *   are evicted first; uploads are single-use, consumed by the frame that
 *   references their token. Defaults to 262144 (256 KiB).
 * @property {(binding: ReticulumBinding) => Promise<import("@reticulum/core").Destination>} [options.createDestination] Injectable
 *   destination factory for tests; the default builds the real IN
 *   destination from the binding's aspect, identity, and RNS instance.
 */

/**
 * The Reticulum transport binding for the FBP runtime: announces the
 * runtime's destination, establishes and authorizes links, and carries
 * protocol frames between live links and the server core.
 */
export class ReticulumBinding extends EventTarget {
  /**
   * @param {ReticulumBindingOptions} options
   */
  constructor(options) {
    super();
    this.server = options.server;
    this.reticulum = options.reticulum;
    this.identity = options.identity;
    this.nodeName = options.nodeName;
    this.aspect = options.aspect ?? DEFAULT_ASPECT;
    this.announceIntervalMs = options.announceIntervalMs;
    this.maxResources = options.maxResources ?? 16;
    this.maxUploadBytes = options.maxUploadBytes ?? 262144;
    this.createDestination =
      options.createDestination ??
      (async (binding) =>
        await Destination.IN(
          binding.aspect,
          DestType.SINGLE,
          binding.identity,
          binding.reticulum,
        ));
    /** @type {import("@reticulum/core").Destination|null} */
    this.destination = null;
    /** @type {Set<import("@reticulum/core").Link>} Live links, for broadcast. */
    this.links = new Set();
    /** @type {Map<string, Uint8Array>} Served resources, token → bytes. */
    this.resources = new Map();
    /** @type {Map<any, Map<string, Uint8Array>>} Buffered uploads, link → token → bytes. */
    this.uploads = new Map();
  }

  /**
   * Create the destination, encode the announce app_data, and start
   * announcing. Idempotent.
   *
   * @returns {Promise<void>}
   */
  async start() {
    if (this.destination) {
      return;
    }
    const destination = await this.createDestination(this);
    destination.appData = encodeAnnounceAppData({
      destinationHash: destination.destinationHash,
      nodeName: this.nodeName,
    });
    // Bind the destination to the transport: without registration, inbound
    // LINKREQUESTs addressed to its hash are dropped as "not addressed to
    // us". Test fakes have no RNS instance to register with.
    this.reticulum.registerDestination?.(destination);
    destination.addEventListener("link_request", (/** @type {any} */ event) => {
      this.#onLinkRequest(event.detail).catch((error) => {
        this.#emit("error", { error, detail: event.detail });
      });
    });
    this.destination = destination;
    // The binding is the transport: from here on, the server's send and
    // broadcast deliver frames over links.
    this.server.send = (bytes, context) => this.deliver(bytes, context);
    this.server.broadcast = (bytes, exceptContext) =>
      this.broadcast(bytes, exceptContext);
    // The carriage seam (work document #57): over-MDU replies serve as
    // content-addressed resources and travel as `0x33` carriers. The link
    // context carries its live `mdu`; without one the protocol floor holds.
    this.server.carriage = {
      fits: (bytes, context) => fitsMdu(bytes, context?.mdu),
      serve: async (bytes, _context, capability) =>
        await this.serveResource(bytes, { capability }),
    };
    // The upload resolver (work document #57): frames carrying the
    // `{"rns": token}` form consume the sending link's buffered uploads.
    // Without this wiring every token reference would be rejected after
    // its bytes were accepted and buffered.
    this.server.resolveUpload = (token, context) =>
      this.takeUpload(token, context);
    // The upload path (work document #57): over-MDU client payloads ride
    // the request body and buffer content-addressed per link until a
    // referencing frame consumes them.
    await this.destination?.registerRequestHandler?.(UPLOAD_PATH, {
      responseGenerator: (_path, data, _requestId, remoteIdentity) =>
        this.#takeUploadBytes(data, remoteIdentity),
    });
    destination.startAnnouncing(
      this.announceIntervalMs === undefined
        ? {}
        : { intervalMs: this.announceIntervalMs },
    );
  }

  /**
   * Stop announcing; established links keep running.
   *
   * @returns {void}
   */
  stop() {
    this.destination?.stopAnnouncing();
  }

  /**
   * Serve bytes as a baseline resource for `0x12` stale-epoch replies.
   * Returns the resource token: the truncated SHA-256 of the bytes,
   * content-addressed like the epoch id. A client fetches it with
   * `link.request(token)`.
   *
   * Used by the `0x12` baseline (the original caller) and by the `0x33`
   * carriage and upload-referenced replies (work document #57).
   *
   * The token is addressing and integrity, not authorization: every fetch
   * re-consults the requester's identity-based capability decision — the
   * same resolution `authorize` applies — and requires the capability the
   * serve call named (default `GRAPH_READ`, the `0x12` baseline's gate; the
   * `0x33` carriage names the referenced command family's capability). A
   * shared or stale token earns a denied peer nothing, and a mid-link
   * revocation bites the next fetch instead of the next link. The
   * response is suppressed for unidentified or ungranted requesters.
   *
   * @param {Uint8Array} bytes
   * @param {object} [options]
   * @param {number} [options.capability] Capability bit gating every fetch.
   * @returns {Promise<string>}
   */
  async serveResource(bytes, options = {}) {
    const capability = options.capability ?? CAPABILITY.GRAPH_READ;
    const token = toHex(await Identity.truncatedHash(bytes));
    this.resources.set(token, bytes);
    await this.destination?.registerRequestHandler(token, {
      responseGenerator: (_path, _data, _requestId, remoteIdentity) =>
        this.#serveResource(token, remoteIdentity, capability),
    });
    // Bound the served resources: evict the oldest-served one and drop its
    // request handler, so churn cannot accumulate unbounded state.
    if (this.resources.size > this.maxResources) {
      const oldest = /** @type {string} */ (this.resources.keys().next().value);
      this.resources.delete(oldest);
      await this.destination?.removeRequestHandler?.(oldest);
    }
    return token;
  }

  /**
   * Serve one resource fetch after re-checking the requester's
   * identity-based capabilities. Returning null suppresses the response.
   *
   * @param {string} token
   * @param {any} remoteIdentity The verified identity of the requester.
   * @param {number} capability The capability bit the fetch requires.
   * @returns {Promise<Uint8Array|null>}
   */
  async #serveResource(token, remoteIdentity, capability) {
    if (!remoteIdentity?.identityHash) {
      return null;
    }
    const identityHash = toHex(remoteIdentity.identityHash);
    try {
      const mask = await this.server.resolveCapabilities(
        identityHash,
        this.#linkForIdentity(identityHash),
      );
      if ((mask & capability) !== capability) {
        return null;
      }
    } catch {
      // A failing authorization plane denies closed: no resource.
      return null;
    }
    return this.resources.get(token) ?? null;
  }

  /**
   * Receive one upload push (work document #57): buffer the bytes
   * content-addressed per link and answer the content-addressed token.
   * The bytes are inert until a referencing frame consumes them via
   * {@linkcode takeUpload}; the per-command capability gate applies at
   * consumption, so the push itself needs only an identified peer.
   *
   * @param {Uint8Array|undefined} data The uploaded bytes (the request body).
   * @param {any} remoteIdentity The verified identity of the uploader.
   * @returns {Promise<Uint8Array|null>} MsgPack `{token}` — null suppresses.
   */
  async #takeUploadBytes(data, remoteIdentity) {
    if (!remoteIdentity?.identityHash) {
      return null;
    }
    if (!(data instanceof Uint8Array) || data.length === 0) {
      return null;
    }
    // Per-item cap aligned with the server's frame intake: a buffered
    // upload is decoded wholesale by its consuming frame, so an item
    // larger than maxFrameSize must never park here — rejecting the push
    // bounds both the buffer residency and the decode path (work document
    // #59 finding 7).
    if (data.length > (this.server.maxFrameSize ?? Infinity)) {
      return null;
    }
    const token = toHex(await Identity.truncatedHash(data));
    // Content-addressed: re-uploading the same bytes is idempotent
    const link = this.#linkForIdentity(toHex(remoteIdentity.identityHash));
    if (!link) {
      return null;
    }
    let buffer = this.uploads.get(link);
    if (!buffer) {
      buffer = new Map();
      this.uploads.set(link, buffer);
    }
    buffer.delete(token);
    buffer.set(token, data);
    // Bound the per-link buffer: evict the oldest uploads first. One
    // upload over the budget is kept (buffer.size > 1 guard): a single
    // legitimate payload may exceed the budget — evicting it would make
    // every write of a huge source fail after a successful push — while
    // the attacker's next push evicts the oversized one it just parked,
    // so the residency stays bounded at one overflow per link.
    let total = [...buffer.values()].reduce(
      (sum, bytes) => sum + bytes.length,
      0,
    );
    while (total > this.maxUploadBytes && buffer.size > 1) {
      const oldest = /** @type {string} */ (buffer.keys().next().value);
      total -= buffer.get(oldest)?.length ?? 0;
      buffer.delete(oldest);
    }
    return MsgPack.encode({ token });
  }

  /**
   * Consume one buffered upload: the single-use bytes a referencing frame
   * (`0x25`, `0x2a`, `0x47`) resolves. Only uploads pushed over the same
   * link resolve — a token is not a capability, but it is not portable
   * across peers either.
   *
   * @param {string} token
   * @param {any} context The link context of the referencing frame.
   * @returns {Uint8Array|null}
   */
  takeUpload(token, context) {
    const buffer = this.uploads.get(context);
    if (!buffer) {
      return null;
    }
    const bytes = buffer.get(token);
    if (!bytes) {
      return null;
    }
    buffer.delete(token);
    return bytes;
  }

  /**
   * @param {string} identityHash
   * @returns {any} A live link carrying this identity, if any.
   */
  #linkForIdentity(identityHash) {
    for (const link of this.links) {
      if (
        link.remoteIdentity?.identityHash &&
        toHex(link.remoteIdentity.identityHash) === identityHash
      ) {
        return link;
      }
    }
    return null;
  }

  /**
   * @param {{ packet: any, transport: any }} detail
   * @returns {Promise<void>}
   */
  async #onLinkRequest(detail) {
    const link = await this.destination?.respondToLinkRequest(detail.packet);
    if (!link) {
      return;
    }
    this.links.add(link);
    this.#wireLink(link);
  }

  /**
   * Deliver one frame to one link context.
   *
   * @param {Uint8Array} bytes
   * @param {any} context The link the frame is bound for.
   * @returns {void}
   */
  deliver(bytes, context) {
    if (typeof context?.send !== "function") {
      // Not a link context: frames only travel over links.
      this.#emit("error", {
        error: new Error("cannot deliver: context is not a link"),
        detail: { bytes },
      });
      return;
    }
    this.#transmit(context, bytes);
  }

  /**
   * Deliver one frame to every live link except the given one — but only
   * to links whose granted capabilities cover the frame's outbound
   * requirement: a peer the runtime denied must not receive operation
   * streams it was not granted, even though the link itself stays open.
   *
   * @param {Uint8Array} bytes
   * @param {any} [exceptContext]
   * @returns {void}
   */
  broadcast(bytes, exceptContext) {
    let opcode;
    try {
      opcode = decodeFrame(bytes).cmd;
    } catch {
      // The runtime's own frames decode; if one ever does not, deliver it
      // rather than silently dropping it.
      opcode = undefined;
    }
    for (const link of this.links) {
      if (link !== exceptContext && this.server.canReceive(link, opcode)) {
        this.#transmit(link, bytes);
      }
    }
  }

  /**
   * @param {import("@reticulum/core").Link} link
   * @param {Uint8Array} bytes
   * @returns {void}
   */
  #transmit(link, bytes) {
    // The link outbound path overrides the destination; the Packet typedef
    // marks destinationHash required regardless.
    const packet = new Packet(
      /** @type {any} */ ({ packetType: PacketType.DATA, payload: bytes }),
    );
    link.send(packet).catch((error) => {
      this.#emit("error", { error, detail: { link, bytes } });
    });
  }

  /**
   * @param {import("@reticulum/core").Link} link
   * @returns {void}
   */
  #wireLink(link) {
    // Fail closed: the link is denied everything until the peer
    // identifies — an unidentified peer has no identity for the
    // authorization plane to evaluate, so there is nothing to grant it.
    // Zero-trust auth: the link handshake verified cryptography; the peer's
    // `link.identify()` gives us its long-term identity. On verification,
    // unilaterally advertise what the identified peer may do (work document
    // #4 §4). Per-link DACAR capability narrowing is the application's
    // concern; the binding advertises the server's mask.
    link.addEventListener("identify", (/** @type {any} */ event) => {
      // The peer proved who it is: resolve its mask from the DACAR store
      // and enforce per context from here on.
      const identityHash = event.detail?.identity
        ? toHex(event.detail.identity.identityHash)
        : undefined;
      this.server.authorize(link, identityHash);
    });
    link.addEventListener("data", (/** @type {any} */ event) => {
      this.server.handleFrame(event.detail.packet.payload, link);
    });
    link.addEventListener("statuschange", (/** @type {any} */ event) => {
      if (event.detail.status === LinkStatus.CLOSED) {
        // Subscriptions and other per-link state live with the link.
        this.links.delete(link);
        this.uploads.delete(link);
        this.server.forgetContext(link);
        this.#emit("linkclosed", { link });
      }
    });
    this.#emit("linkestablished", { link });
  }

  /**
   * @param {string} type
   * @param {any} detail
   * @returns {void}
   */
  #emit(type, detail) {
    this.dispatchEvent(new globalThis.CustomEvent(type, { detail }));
  }
}

/**
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function toHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}
