//     @noflo/runtime-client - FBP Protocol 2.0 client over Reticulum
//     SPDX-License-Identifier: EUPL-1.2

/**
 * @file registry-cache module
 * @description The Two-Step Cache consumer (work document #29 phase 3).
 *   The client computes the registry hash locally from its known catalog
 *   (the algorithm is pinned in the codec package as `registryHash`),
 *   sends it in the `0x20` sync request, and the runtime answers with a
 *   manifest only when it differs. Component details (`0x23`/`0x24`) are
 *   requested per component name and cached per `sig_hash` — a detail is
 *   re-requested only when a manifest entry's signature hash changes.
 */

/* @ts-self-types="./registry-cache.d.ts" */

import {
  batchNames,
  DEFAULT_MDU,
  decodeCompDetailRes,
  decodeCompManifest,
  decodeCompUpToDate,
  encodeCompDetailReq,
  encodeCompSyncReq,
  registryHash,
} from "@noflo/fbp-protocol";
/**
 * A cached component signature: the manifest wire entry plus the full
 * detail once requested.
 *
 * @typedef {Object} CachedComponent
 * @property {string} sigHash - The signature hash from the manifest
 * @property {string} type - The declared component kind
 * @property {any} [signature] - The full signature from the detail response
 */
/**
 * @typedef {Object<string, CachedComponent>} RegistryCatalog
 */

/**
 * The Two-Step Cache client state over an established link.
 */
export class RegistryCache {
  /** @type {(payload: Uint8Array) => Promise<Uint8Array>} */
  #requestReply;

  /** @type {(() => number)|undefined} */
  #mdu;

  /** @type {RegistryCatalog} */
  #catalog = {};

  /** @type {string|undefined} The runtime's registry hash from the latest sync */
  #registryHash = undefined;

  /**
   * @param {Object} deps
   * @param {(payload: Uint8Array) => Promise<Uint8Array>} deps.requestReply - Send and await the next inbound frame
   * @param {(() => number)} [deps.mdu] - The peer link's MDU (work document #57); defaults to the protocol floor
   */
  constructor({ requestReply, mdu }) {
    this.#requestReply = requestReply;
    this.#mdu = mdu;
  }

  /**
   * The catalog after the latest sync.
   *
   * @returns {RegistryCatalog}
   */
  catalog() {
    return this.#catalog;
  }

  /**
   * The runtime's registry hash from the latest manifest.
   *
   * @returns {string|undefined}
   */
  registryHashValue() {
    return this.#registryHash;
  }

  /**
   * Run the Two-Step Cache sync: send the locally computed registry hash
   * (or `"stale"` to force a manifest), merge the manifest into the
   * catalog, and request details for entries whose signature hash is new
   * or changed. Entries keep their previous details when their signature
   * hash is unchanged.
   *
   * @param {string} [localRegistryHash] - `"stale"` (default) forces a full manifest; otherwise the hash of the client's known catalog
   * @returns {Promise<RegistryCatalog>} The merged catalog
   */
  async sync(localRegistryHash = "stale") {
    const reply = await this.#requestReply(
      encodeCompSyncReq(localRegistryHash),
    );
    // The runtime answers `0x21` up-to-date when the client's hash
    // matches; anything that decodes as neither that nor a manifest is a
    // protocol error, not a healthy registry
    try {
      decodeCompUpToDate(reply);
      return this.#catalog;
    } catch {
      // Not an up-to-date reply; expect a manifest.
    }
    const manifest = decodeCompManifest(reply);
    this.#registryHash = manifest.newRegistryHash;

    /** @type {RegistryCatalog} */
    const fresh = {};
    /** @type {string[]} */
    const needDetails = [];
    for (const [name, entry] of Object.entries(manifest.entries ?? {})) {
      const known = this.#catalog[name];
      const sigHash = entry.sigHash;
      fresh[name] = {
        sigHash,
        type: entry.type,
        ...(known && known.sigHash === sigHash && known.signature
          ? { signature: known.signature }
          : {}),
      };
      if (!known || known.sigHash !== sigHash) {
        needDetails.push(name);
      }
    }
    this.#catalog = fresh;

    // One request per MDU-sized batch (work document #57): both the
    // request and its reply stay within one packet regardless of catalog
    // size — LoRa-class links never negotiate a larger MTU.
    const budget = this.#mdu?.() ?? DEFAULT_MDU;
    for (const batch of batchNames(needDetails, budget)) {
      const details = decodeCompDetailRes(
        await this.#requestReply(encodeCompDetailReq(batch)),
      );
      for (const [name, signature] of Object.entries(
        details.components ?? {},
      )) {
        if (this.#catalog[name]) {
          this.#catalog[name].signature = signature;
        }
      }
    }
    return this.#catalog;
  }

  /**
   * The locally computed registry hash for a catalog — the value to pass
   * as `localRegistryHash` on subsequent syncs (the codec pins the
   * algorithm).
   *
   * @param {RegistryCatalog} [catalog]
   * @returns {Promise<string>}
   */
  async computeLocalHash(catalog = this.#catalog) {
    /** @type {import("@noflo/fbp-protocol").ManifestEntries} */
    const entries = {};
    for (const [name, entry] of Object.entries(catalog)) {
      if (entry.sigHash !== undefined && entry.type !== undefined) {
        entries[name] = { sigHash: entry.sigHash, type: entry.type };
      }
    }
    return registryHash(entries);
  }

  /**
   * The cached full signature for a component, if its detail was fetched.
   *
   * @param {string} name - Library-namespaced component name
   * @returns {any|undefined}
   */
  signature(name) {
    return this.#catalog[name]?.signature;
  }
}
