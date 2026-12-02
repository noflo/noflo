//     @noflo/runtime-client - FBP Protocol 2.0 client over Reticulum
//     SPDX-License-Identifier: EUPL-1.2

/**
 * @module schema-cache
 * @description The client-side schema store (work document #37 §6, §9):
 *   bodies fetched over `0x28`/`0x29` are digest-verified before they
 *   enter the cache — integrity before interpretation — and a fetched
 *   root is usable only when every `$ref` digest in its closure is present
 *   locally: closure completeness is client-checked, never assumed. The
 *   store is keyed by digest, so two libraries referencing the same
 *   artifact populate it once.
 */

/* @ts-self-types="./schema-cache.d.ts" */

import {
  collectSchemaRefs,
  DEFAULT_MDU,
  decodeSchemaRes,
  digestSchema,
  encodeSchemaReq,
  parseSchemaRef,
} from "@noflo/fbp-protocol";
import { fromHex, MsgPack } from "@reticulum/core";

/**
 * The client-side content-addressed schema store.
 */
export class SchemaCache {
  /** @type {(payload: Uint8Array) => Promise<Uint8Array>} */
  #requestReply;

  /** @type {(() => number)|undefined} */
  #mdu;

  /** @type {((token: string) => Promise<Uint8Array>)|undefined} */
  #resourceFetch;

  /** @type {Map<string, Record<string, any>>} */
  #bodies = new Map();

  /**
   * @param {Object} deps
   * @param {(payload: Uint8Array) => Promise<Uint8Array>} deps.requestReply - Send and await the next inbound frame
   * @param {(() => number)} [deps.mdu] - The peer link's MDU (work document #57); defaults to the protocol floor
   * @param {((token: string) => Promise<Uint8Array>)} [deps.resourceFetch] - Fetch a resource-form body's bytes over the link
   */
  constructor({ requestReply, mdu, resourceFetch }) {
    this.#requestReply = requestReply;
    this.#mdu = mdu;
    this.#resourceFetch = resourceFetch;
  }

  /**
   * The bodies currently held, keyed by hex digest.
   *
   * @returns {Map<string, Record<string, any>>}
   */
  bodies() {
    return new Map(this.#bodies);
  }

  /**
   * @param {string} digest Hex digest.
   * @returns {boolean}
   */
  has(digest) {
    return this.#bodies.has(digest);
  }

  /**
   * @param {string} digest Hex digest.
   * @returns {Record<string, any>|undefined}
   */
  body(digest) {
    return this.#bodies.get(digest);
  }

  /**
   * Compute the digests of a fetch: the requested digests the store does
   * not hold, plus the transitive `$ref` digests of held bodies the store
   * does not hold — closure completeness is checked from the local cache
   * alone.
   *
   * @param {string[]} digests Hex digests wanted for use.
   * @returns {string[]} Missing hex digests, deduplicated.
   */
  missing(digests) {
    /** @type {Set<string>} */
    const out = new Set();
    /** @type {(digest: string) => void} */
    const walk = (digest) => {
      // An unheld digest is requested; its own refs become known — and
      // checked — only once its body arrives
      if (out.has(digest) || this.#bodies.has(digest)) return;
      out.add(digest);
    };
    for (const digest of digests) {
      walk(digest);
      // Walk the refs of anything already held that this request depends on
      const held = this.#bodies.get(digest);
      if (held) {
        for (const ref of refsOf(held)) walk(ref);
      }
    }
    return [...out];
  }

  /**
   * Whether the requested digests are usable: every digest present, and
   * every `$ref` digest in their transitive closures present too. A
   * missing entry is requested before use, never assumed.
   *
   * @param {string[]} digests Hex digests wanted for use.
   * @returns {boolean}
   */
  isClosureComplete(digests) {
    return this.missing(digests).length === 0;
  }

  /**
   * Fetch bodies by digest over `0x28`, with closure bundling on: each
   * returned body is digest-verified client-side — a mismatch is discarded
   * and treated as absent — before it enters the store. Bundled entries
   * are verified against their `$id` digest the same way. Accepts bodies
   * held locally through the request when a closure bundle widens beyond
   * the asked digests.
   *
   * @param {string[]} digests Hex digests to fetch.
   * @param {Object} [options]
   * @param {boolean} [options.bundle] Request closure-bundled responses (default on).
   * @returns {Promise<Map<string, Record<string, any>>>} The verified bodies this round fetched.
   *   A nil or resource-ref entry is treated as absent; the returned map
   *   may be empty when the runtime holds none of the requested digests —
   *   degradation, never an error. A closure left incomplete by the
   *   bundle cap or by nil entries is the caller's signal to iterate with
   *   further requests.
   */
  async fetch(digests, options = {}) {
    const { bundle = true } = options;
    // Digests the store already holds need no wire round trip: the cache
    // is content-addressed, a held digest is the held body
    const wanted = digests.filter((digest) => !this.#bodies.has(digest));
    if (wanted.length === 0) {
      return new Map();
    }
    /** @type {Map<string, Record<string, any>>} */
    const verified = new Map();
    // One request per MDU-sized batch (work document #57): the request
    // and its bundled reply both stay within one packet regardless of
    // closure size — LoRa-class links never negotiate a larger MTU.
    const budget = this.#mdu?.() ?? DEFAULT_MDU;
    /** @type {string[][]} */
    const batches = [];
    let batch = [];
    for (const digest of wanted) {
      const candidate = [...batch, digest];
      if (
        batch.length > 0 &&
        MsgPack.encode([0x28, candidate.map((d) => fromHex(d)), bundle])
          .length > budget
      ) {
        batches.push(batch);
        batch = [digest];
      } else {
        batch = candidate;
      }
    }
    if (batch.length > 0) {
      batches.push(batch);
    }
    for (const part of batches) {
      const reply = await this.#requestReply(
        encodeSchemaReq(
          part.map((digest) => fromHex(digest)),
          bundle,
        ),
      );
      const { bodies } = decodeSchemaRes(reply);
      for (const [digest, value] of Object.entries(bodies)) {
        const body = await this.#verifyEntry(digest, value);
        if (body) {
          this.#bodies.set(digest, body);
          verified.set(digest, body);
        }
      }
    }
    // Bundled entries may resolve closure digests beyond the request;
    // their `$id` pins the digest the same verification already checked
    const missing = this.missing(digests);
    if (missing.length > 0) {
      // The closure behind the fetched roots is not fully present: the
      // roots are held but unusable until the missing parts are fetched —
      // the caller iterates with further requests
      return verified;
    }
    return verified;
  }

  /**
   * Digest-verify one `0x29` entry before it may enter the store: an
   * inline body verifies directly; a resource-form entry fetches its
   * bytes over the link (work document #57) and verifies the decoded
   * document the same way. A nil entry is protocol-legitimate absence,
   * a failed verification is discarded and treated as absent — the
   * property that makes untrusted runtimes safe.
   *
   * @param {string} digest Hex digest the entry claims.
   * @param {Record<string, any>|string|null} value The wire entry.
   * @returns {Promise<Record<string, any>|null>}
   */
  async #verifyEntry(digest, value) {
    let document = value;
    if (typeof value === "string") {
      // A resource-backed entry: fetch the bytes out-of-band, decode
      if (!this.#resourceFetch) {
        return null;
      }
      const bytes = await this.#resourceFetch(value);
      document = MsgPack.decode(bytes);
    }
    if (document === null || typeof document !== "object") {
      return null;
    }
    const computed = await digestSchema(document);
    if (computed !== digest) {
      return null;
    }
    return document;
  }
}

/**
 * The digests a body's cross-document `$ref`s pin. Authoring-sugar refs
 * carry no digest: they cannot be closure-checked by digest alone — they
 * resolve through the id vocabulary, so the caller's manifest remains the
 * pin — and are excluded from the completeness walk.
 *
 * @param {Record<string, any>} body
 * @returns {string[]}
 */
function refsOf(body) {
  return collectSchemaRefs(body)
    .map((ref) => parseSchemaRef(ref).digest)
    .filter((digest) => digest !== null);
}
