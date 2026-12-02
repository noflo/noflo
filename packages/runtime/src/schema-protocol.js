//     @noflo/runtime - FBP Protocol 2.0 runtime over Reticulum
//     SPDX-License-Identifier: EUPL-1.2

/**
 * @module schema-protocol
 * @description The runtime's schema table and the `0x28`/`0x29`/`0x2a`
 *   handlers (work document #37 phase 2). The table is a grow-only
 *   content-addressed store with two provenance sections: package-loaded
 *   at startup from installed packages' `noflo.json` schemas tables (the
 *   WD #24 manifest ladder — data consumed as JSON, never as a package
 *   dependency; the host reads and hands them over via
 *   {@linkcode SchemaTable.addPackageSchema}), and project-authored via
 *   `0x2a` (live programming).
 *   Persistence of both is runtime policy, not protocol.
 *
 *   Tier A rules hold throughout: serving bodies is introspection, the
 *   runtime never validates packets against schema bodies, and a runtime
 *   without any schema table answers all-nil rather than staying silent.
 */

/* @ts-self-types="./schema-protocol.d.ts" */

import {
  CAPABILITY,
  CMD_SCHEMA_REQ,
  CMD_SCHEMA_WRITE,
  collectSchemaRefs,
  digestSchema,
  encodeOpRejected,
  encodeSchemaRes,
  parseSchemaRef,
  REASON,
  SCHEMA_BUNDLE_MAX_ENTRIES,
  SCHEMA_INLINE_LIMIT,
} from "@noflo/fbp-protocol";
import { MsgPack } from "@reticulum/core";

/**
 * The project schema store's budget is exhausted: the write is refused as
 * a capacity matter (`0x17 REASON.LINK_SATURATED`), distinct from a body
 * failing its claimed digest (`REASON.PAYLOAD_UNSUPPORTED`).
 */
class StoreFullError extends Error {
  constructor(message) {
    super(message);
    this.name = "StoreFullError";
  }
}

/**
 * A resolved schema entry: an inline body or a resource-backed reference.
 *
 * @typedef {object} SchemaEntry
 * @property {Record<string, any>} [body] The inline body, when held.
 * @property {string} [ref] The RNS resource hash, for bodies not held inline.
 */

/**
 * The grow-only schema store. Bodies and resource references are keyed by
 * the hex SHA-256 digest of the body's canonical form; a digest is
 * immutable, so concurrent writes of the same body converge trivially and
 * two clients writing different schemas both succeed.
 */
export class SchemaTable {
  /** @type {Map<string, SchemaEntry>} */
  #packageLoaded = new Map();

  /** @type {Map<string, SchemaEntry>} */
  #project = new Map();

  /** @type {Map<string, string>} */
  #idIndex = new Map();

  /**
   * @param {object} [options]
   * @param {number} [options.maxProjectEntries] Budget for project-authored
   *   entries (the `0x2a` live-programming writes). The store is grow-only;
   *   without a budget a COMPONENT_WRITE peer could grow it without bound,
   *   one wire frame at a time. Defaults to 1024. Package-loaded entries
   *   (installed manifests, digest-verified at startup) are the host's own
   *   trust domain and stay outside the budget.
   */
  constructor(options = {}) {
    this.maxProjectEntries = options.maxProjectEntries ?? 1024;
  }

  /**
   * Ingest one package-loaded schema body: the platform-neutral half of
   * package loading. Hosts read manifests and bodies themselves —
   * persistence is runtime policy, and reading a package directory is
   * the host's business (`@noflo/nodejs` ships the filesystem loader) —
   * then hand each body here for digest verification and entry into the
   * package-loaded section: the host's own trust domain, outside the
   * project-write budget. A body failing its manifest pin is a corrupt
   * closure and fails loudly.
   *
   * @param {string} id The manifest's schema id (e.g. `noflo/port-behavior`).
   * @param {string} digest The manifest's digest pin for the body.
   * @param {Record<string, any>} body The schema body.
   * @returns {Promise<void>}
   * @throws {Error} When the body fails its digest verification.
   */
  async addPackageSchema(id, digest, body) {
    const computed = await digestSchema(body);
    if (computed !== digest) {
      throw new Error(
        `Digest mismatch loading the schema closure: ${id} is pinned at ${digest} by the package manifest but its body digests to ${computed}`,
      );
    }
    this.#packageLoaded.set(digest, { body });
    this.#idIndex.set(id, digest);
  }

  /**
   * @param {string} digest Hex digest.
   * @returns {boolean}
   */
  has(digest) {
    return this.#packageLoaded.has(digest) || this.#project.has(digest);
  }

  /**
   * @param {string} digest Hex digest.
   * @returns {SchemaEntry|null} Null when the table holds nothing for the digest.
   */
  entry(digest) {
    return this.#packageLoaded.get(digest) ?? this.#project.get(digest) ?? null;
  }

  /**
   * Answer a `0x28` request: the requested digests, optionally bundled with
   * the transitive `$ref` closure of the served bodies. Bundling is capped
   * responder-side at the protocol-stated maximum; a client treats a
   * fetched closure as usable only when every referenced digest is present,
   * so undersized bundles are degraded service, never wrong service.
   *
   * @param {string[]} digests Hex digests requested.
   * @param {boolean} bundle Whether closure bundling was requested.
   * @returns {Map<string, SchemaEntry|null>} Entries keyed by hex digest; null for not held.
   */
  request(digests, bundle) {
    /** @type {Map<string, SchemaEntry|null>} */
    const answer = new Map();
    for (const digest of digests) {
      answer.set(digest, this.servable(digest));
    }
    if (!bundle) {
      return answer;
    }
    for (const digest of digests) {
      const entry = answer.get(digest);
      if (!entry?.body) continue;
      this.#bundleClosure(entry.body, answer);
      if (answer.size >= SCHEMA_BUNDLE_MAX_ENTRIES) break;
    }
    return answer;
  }

  /**
   * The servable form of an entry: a body over the protocol's inline cap
   * cannot ride `0x29` inline (the codec rejects it), so it degrades to
   * its resource ref when one exists and to nil otherwise — degraded
   * service, never a silenced handler. Over-cap bodies should not occur
   * (publish policy), but serving one would throw in `encodeSchemaRes`
   * and leave the request unanswered, which the all-nil rule forbids.
   *
   * @param {string} digest Hex digest.
   * @returns {SchemaEntry|null}
   */
  servable(digest) {
    const entry = this.entry(digest);
    if (
      entry?.body &&
      MsgPack.encode(entry.body).length > SCHEMA_INLINE_LIMIT
    ) {
      return entry.ref ? { ref: entry.ref } : null;
    }
    return entry;
  }

  /**
   * @param {Record<string, any>} body
   * @param {Map<string, SchemaEntry|null>} answer
   * @returns {void}
   */
  #bundleClosure(body, answer) {
    for (const ref of collectSchemaRefs(body)) {
      if (answer.size >= SCHEMA_BUNDLE_MAX_ENTRIES) return;
      // The published ref pins the digest: serve the pinned revision when
      // the table holds it, since the client's closure check matches on
      // the pin. The id index is the fallback for authoring-sugar refs
      const parsed = parseSchemaRef(ref);
      const digest = parsed.digest ?? this.#idIndex.get(parsed.id);
      if (!digest || answer.has(digest)) continue;
      const entry = this.servable(digest);
      if (!entry) continue;
      answer.set(digest, entry);
      if (entry.body) this.#bundleClosure(entry.body, answer);
    }
  }

  /**
   * Write a body (live programming, `0x2a`): content-addressed and
   * idempotent. Inline bodies are verified against the digest before they
   * enter the store — a body failing its digest check is discarded;
   * resource-backed entries are verifiable when fetched. Writing a body
   * with dangling `$ref`s is accepted: the store cannot know, and the
   * client's closure-completeness check catches it at first use.
   *
   * @param {string} digest Hex digest the write claims.
   * @param {{ body: Record<string, any>|null, ref: string|null }} write
   * @returns {Promise<void>}
   * @throws {Error} When an inline body fails its digest verification.
   */
  async write(digest, { body, ref }) {
    if (body) {
      const computed = await digestSchema(body);
      if (computed !== digest) {
        throw new Error(
          `Schema write rejected: the body digests to ${computed}, not the claimed ${digest}`,
        );
      }
      if (this.has(digest)) {
        // Grow-only and idempotent: the same digest is the same body
        return;
      }
      if (this.#project.size >= this.maxProjectEntries) {
        throw new StoreFullError(
          `the project schema store is full (${this.maxProjectEntries} entries)`,
        );
      }
      const $id =
        typeof body.$id === "string" ? parseSchemaRef(body.$id).id : null;
      if ($id) {
        this.#idIndex.set($id, digest);
      }
      this.#project.set(digest, { body });
      return;
    }
    if (ref && !this.has(digest)) {
      if (this.#project.size >= this.maxProjectEntries) {
        throw new StoreFullError(
          `the project schema store is full (${this.maxProjectEntries} entries)`,
        );
      }
      this.#project.set(digest, { ref });
    }
  }

  /**
   * The number of bodies held across both sections (host-side visibility).
   *
   * @returns {number}
   */
  get size() {
    return this.#packageLoaded.size + this.#project.size;
  }
}

/**
 * The `0x28`/`0x29`/`0x2a` protocol handler, bound to a {@link RuntimeServer}.
 * Reads require `COMPONENT_READ`; writes require `COMPONENT_WRITE`
 * (enforced by the server core's capability map).
 */
export class SchemaProtocol {
  /**
   * @param {object} options
   * @param {SchemaTable} options.table
   */
  constructor(options) {
    this.table = options.table;
  }

  /**
   * Register the schema handlers on a runtime server.
   *
   * @param {import("./runtime-server.js").RuntimeServer} server
   * @returns {void}
   */
  register(server) {
    server.registerHandler(CMD_SCHEMA_REQ, (decoded, context) => {
      // Always answer: all-nil is the legitimate no-table answer, silence
      // never carries semantics. Requested digests always carry an entry
      // (nil for not held); bundled closure entries join only while the
      // encoded reply fits the peer MDU (work document #57) — over it, the
      // responder returns what fits and the client iterates.
      const requested = decoded.digests.map((d) => bytesToHex(d));
      const answer = this.table.request(requested, decoded.bundle);
      /** @type {Record<string, Record<string, any>|string|null>} */
      const bodies = {};
      if (!server.carriage) {
        // No carriage wired: the plain table answer, synchronous as always.
        for (const [digest, entry] of answer) {
          bodies[digest] = entry?.body ?? entry?.ref ?? null;
        }
        server.send(encodeSchemaRes(bodies), context);
        return;
      }
      // Carriage wired: over-MDU bodies resolve to served resource form,
      // fetch-gated by COMPONENT_READ; a body whose own inline form would
      // still overflow after serving degrades to nil — degraded service,
      // never a silenced handler.
      return (async () => {
        /**
         * @param {{ body?: Record<string, any>, ref?: string }|null} entry
         * @returns {Promise<Record<string, any>|string|null>}
         */
        const wireForm = async (entry) => {
          if (!entry?.body) {
            return entry?.ref ?? null;
          }
          const inline = MsgPack.encode(entry.body);
          if (server.carriage.fits(inline, context)) {
            return entry.body;
          }
          try {
            return await server.carriage.serve(
              inline,
              context,
              CAPABILITY.COMPONENT_READ,
            );
          } catch {
            // A serve failure degrades the entry to nil — degraded
            // service, never a silenced handler (the all-nil rule).
            return null;
          }
        };
        try {
          // Requested digests first — always present, whatever it takes
          for (const digest of requested) {
            bodies[digest] = await wireForm(answer.get(digest));
          }
          // Bundled closure extras join only while the frame stays within
          // one packet on the peer link
          for (const [digest, entry] of answer) {
            if (digest in bodies) continue;
            const value = await wireForm(entry);
            const candidate = encodeSchemaRes({ ...bodies, [digest]: value });
            if (!server.carriage.fits(candidate, context)) {
              break;
            }
            bodies[digest] = value;
          }
          // The requested-digest floor may itself exceed one packet (a
          // huge batch of plain entries does not): ride the 0x33 carriage
          // whole rather than splitting the answer set.
          await server.sendCarried(
            encodeSchemaRes(bodies),
            context,
            CAPABILITY.COMPONENT_READ,
          );
        } catch {
          // Carriage failure must never silence the handler (the all-nil
          // rule): answer the requested digests as not-held inline, which
          // always fits, and let the client iterate.
          server.send(
            encodeSchemaRes(
              Object.fromEntries(requested.map((digest) => [digest, null])),
            ),
            context,
          );
        }
      })();
    });
    server.registerHandler(CMD_SCHEMA_WRITE, async (decoded, context) => {
      try {
        // The upload-reference form (work document #57) resolves against
        // the sending link's buffered uploads: the bytes decode as the
        // body and store inline, digest-verified like every write.
        let body = decoded.body;
        let ref = decoded.ref;
        if (decoded.uploadToken !== undefined) {
          const bytes = server.resolveUpload?.(decoded.uploadToken, context);
          if (!bytes) {
            throw new Error("schema upload not found or already consumed");
          }
          body = MsgPack.decode(bytes);
          ref = undefined;
        }
        await this.table.write(decoded.digest, { body, ref });
      } catch (error) {
        // A rejected write (digest mismatch, store budget exhausted)
        // answers the wire: silence never carries semantics.
        server.send(
          encodeOpRejected({
            rejectedCmd: CMD_SCHEMA_WRITE,
            planeId: null,
            detail: {
              reason:
                error instanceof StoreFullError
                  ? REASON.LINK_SATURATED
                  : REASON.PAYLOAD_UNSUPPORTED,
              message: error instanceof Error ? error.message : String(error),
            },
          }),
          context,
        );
        return;
      }
      // No reply on success: writes are content-addressed, idempotent, and
      // confirmed by the client's own digest verification on first use —
      // the same fire-and-forget shape as 0x25 COMP_WRITE
    });
  }
}

/**
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function bytesToHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}
