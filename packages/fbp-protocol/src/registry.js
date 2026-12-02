/**
 * (c) 2021-2026 Henri Bergius
 * SPDX-License-Identifier: EUPL-1.2
 * @module registry
 * @description Component registry and code management codecs (work document
 *   #4 §6): the Two-Step Cache handshake (`0x20`–`0x24`), atomic full-source
 *   writes (`0x25`), and dynamic library install requests (`0x27`).
 *
 *   Component kinds and port fields are the shared vocabulary of the
 *   publish-time manifests (work document #25): the kind is declared data —
 *   never inferred — and a wire signature, a manifest signature, and a
 *   sidecar signature are the same data. `sig_hash` values are SHA-256 over
 *   the canonical signature serialization defined here, so a client can
 *   match a catalog manifest against a runtime advertisement without
 *   fetching details.
 */
/* @ts-self-types="./registry.d.ts" */

import { fromHex, MsgPack, toHex } from "@reticulum/core";
import {
  CMD_COMP_DETAIL_REQ,
  CMD_COMP_DETAIL_RES,
  CMD_COMP_INSTALL_REQ,
  CMD_COMP_MANIFEST,
  CMD_COMP_SOURCE,
  CMD_COMP_SYNC_REQ,
  CMD_COMP_UP_TO_DATE,
  CMD_COMP_WRITE,
  CMD_SCHEMA_REQ,
  CMD_SCHEMA_RES,
  CMD_SCHEMA_WRITE,
  COMPONENT_TYPE,
  SCHEMA_INLINE_LIMIT,
} from "./constants.js";
import { ProtocolError } from "./errors.js";
import { validateGuard } from "./schema-guards.js";
import { isValidSchemaId } from "./schema-identity.js";

/**
 * A port schema reference: id plus digest. The id is compatibility
 * vocabulary, the digest the integrity pin (work document #37 §3.1);
 * either may be present. In JS structures the digest is a 64-character hex
 * string; the `0x24` codecs convert to and from the raw 32-byte form the
 * wire carries.
 *
 * @typedef {object} PortSchemaRef
 * @property {string} [id] Bare `ns/name` schema id. Absent for anonymous entries.
 * @property {string} [digest] SHA-256 hex digest of the schema body.
 */

/**
 * A port in a component signature. Wire field names follow the FBP runtime
 * protocol convention (`id`); the publish-time manifest's `name` field
 * (work document #25) maps onto it. `type` is the port datatype; the
 * optional fields are omitted from the wire when absent to save airtime.
 *
 * @typedef {object} PortInfo
 * @property {string} id Port name.
 * @property {string} type Port datatype.
 * @property {boolean} [addressable] Whether the port is an addressable array port.
 * @property {string} [description] Longer textual description of the port.
 * @property {boolean} [required] Whether the port must be connected.
 * @property {boolean} [control] Control-port identification (inports only, noflo-ui WD #40).
 * @property {PortSchemaRef} [schema] Schema artifact reference (work document #37 §3.1):
 *   refines the coarse datatype, never replaces it. Participates in the
 *   canonical signature and therefore in `sig_hash`.
 * @property {import("./schema-guards.js").Guard} [guard] In-band validation guard (work
 *   document #37 §3.1): the closed-vocabulary projection of the schema's
 *   cheaply-checkable assertions, checkable by a runtime with comparisons
 *   alone. Diagnostic-only: violations are never structurally rejected.
 *   The field set is kept in lockstep with the publish-time manifest's
 *   harvest (`@noflo/manifest` `harvestPorts`). The 1.x `values` and
 *   `default` inport options are retired from the core (work document
 *   #37 §3.4): inline schemas supersede `values` on the wire, and port
 *   defaults became graph IIPs or control-port configuration.
 */

/**
 * A component definition as answered by `0x24 CMD_COMP_DETAIL_RES`: the
 * declared component kind plus the full signature, shareable before any
 * implementation exists (stubs are valid state). Component-level
 * `description` and `icon` ride the detail (external review, update #35:
 * UIs render nodes with icons; decided before the signature freeze so the
 * canonical bytes settle once). The optional `metadata` field references
 * the component's config catalog — the object-level schema of the metadata
 * map `getComponent(metadata)` reads (work document #37 §3.2); node
 * inspectors render exactly the declared keys, and undefined keys stay
 * un-rejected (`additionalProperties` stays open).
 *
 * @typedef {object} ComponentDetail
 * @property {string} type One of {@link COMPONENT_TYPE}.
 * @property {PortInfo[]} in Inports.
 * @property {PortInfo[]} out Outports.
 * @property {string} [description] What the component does.
 * @property {string} [icon] Icon name, in the vocabulary 1.x runtimes and
 *   noflo-ui render (FontAwesome names).
 * @property {PortSchemaRef} [metadata] Reference to the component's config
 *   catalog, same id+digest form as port schema references.
 */

/**
 * A manifest entry for one component: the `sig_hash` of its canonical
 * signature plus the declared component kind (work document #4 updates #9
 * and #11). On the wire the entry is the positional tuple
 * `[sig_hash, kind]`; the kind is the shared vocabulary of
 * {@link COMPONENT_TYPE} — declared data, never inferred.
 *
 * @typedef {object} ManifestEntry
 * @property {string} sigHash SHA-256 hex digest of the canonical signature.
 * @property {string} type One of {@link COMPONENT_TYPE}.
 */

/**
 * Registry manifest entries: component name → {@link ManifestEntry}.
 *
 * @typedef {Record<string, ManifestEntry>} ManifestEntries
 */

/**
 * Component definitions keyed by library-namespaced name.
 *
 * @typedef {Record<string, ComponentDetail>} ComponentDetails
 */

/**
 * Schema bodies keyed by hex digest (JS shape): each value is the inline
 * MsgPack document, an RNS resource hash string for bodies over the inline
 * cap, or null for "not held" (work document #37 §6). On the wire the map
 * is a flat positional list of `[raw_digest, entry]` tuples — MsgPack map
 * keys cannot carry raw bytes losslessly.
 *
 * @typedef {Record<string, Record<string, any>|string|null>} SchemaBodies
 */

/**
 * Encode a `0x20 CMD_COMP_SYNC_REQ`: `[0x20, local_registry_hash]`.
 *
 * @param {string} localRegistryHash Hash of the client's known registry state.
 * @returns {Uint8Array}
 */
export function encodeCompSyncReq(localRegistryHash) {
  assertHash(localRegistryHash, CMD_COMP_SYNC_REQ, "local_registry_hash");
  return MsgPack.encode([CMD_COMP_SYNC_REQ, localRegistryHash]);
}

/**
 * Decode a `0x20 CMD_COMP_SYNC_REQ`.
 *
 * @param {Uint8Array} bytes
 * @returns {{ cmd: number, localRegistryHash: string }}
 */
export function decodeCompSyncReq(bytes) {
  const frame = MsgPack.decode(bytes);
  expectFrame(frame, CMD_COMP_SYNC_REQ, 2);
  assertHash(frame[1], CMD_COMP_SYNC_REQ, "local_registry_hash");
  return { cmd: CMD_COMP_SYNC_REQ, localRegistryHash: frame[1] };
}

/**
 * Encode a `0x22 CMD_COMP_MANIFEST`:
 * `[0x22, new_registry_hash, { "math/Add": ["sig_hash_1", "elementary"], ... }]`.
 * Entries are valid with a signature and no source; each entry travels as
 * the positional `[sig_hash, kind]` tuple so the declared component kind
 * reaches clients without a details round-trip (work document #4 updates
 * #9 and #11).
 *
 * @param {string} newRegistryHash
 * @param {ManifestEntries} entries Component name → {@link ManifestEntry}.
 * @returns {Uint8Array}
 */
export function encodeCompManifest(newRegistryHash, entries) {
  assertHash(newRegistryHash, CMD_COMP_MANIFEST, "new_registry_hash");
  assertEntries(entries);
  /** @type {Record<string, [string, string]>} */
  const wire = {};
  for (const [name, entry] of Object.entries(entries)) {
    wire[name] = [entry.sigHash, entry.type];
  }
  return MsgPack.encode([CMD_COMP_MANIFEST, newRegistryHash, wire]);
}

/**
 * Decode a `0x22 CMD_COMP_MANIFEST`.
 *
 * @param {Uint8Array} bytes
 * @returns {{ cmd: number, newRegistryHash: string, entries: ManifestEntries }}
 */
export function decodeCompManifest(bytes) {
  const frame = MsgPack.decode(bytes);
  expectFrame(frame, CMD_COMP_MANIFEST, 3);
  assertHash(frame[1], CMD_COMP_MANIFEST, "new_registry_hash");
  assertWireEntries(frame[2]);
  /** @type {ManifestEntries} */
  const entries = {};
  for (const [name, [sigHash, type]] of Object.entries(frame[2])) {
    entries[name] = { sigHash, type };
  }
  return {
    cmd: CMD_COMP_MANIFEST,
    newRegistryHash: frame[1],
    entries,
  };
}

/**
 * Encode a `0x21 CMD_COMP_UP_TO_DATE`: `[0x21]` — the client's registry
 * hash matches the runtime's; no manifest follows.
 *
 * @returns {Uint8Array}
 */
export function encodeCompUpToDate() {
  return MsgPack.encode([CMD_COMP_UP_TO_DATE]);
}

/**
 * Decode a `0x21 CMD_COMP_UP_TO_DATE`.
 *
 * @param {Uint8Array} bytes
 * @returns {{ cmd: number }}
 */
export function decodeCompUpToDate(bytes) {
  const frame = MsgPack.decode(bytes);
  expectFrame(frame, CMD_COMP_UP_TO_DATE, 1);
  return { cmd: CMD_COMP_UP_TO_DATE };
}

/**
 * Encode a `0x23 CMD_COMP_DETAIL_REQ`: `[0x23, names]` — the client requests
 * only the definitions it does not already know.
 *
 * @param {string[]} names Library-namespaced component names.
 * @returns {Uint8Array}
 */
export function encodeCompDetailReq(names) {
  assertNames(names);
  return MsgPack.encode([CMD_COMP_DETAIL_REQ, names]);
}

/**
 * Decode a `0x23 CMD_COMP_DETAIL_REQ`.
 *
 * @param {Uint8Array} bytes
 * @returns {{ cmd: number, names: string[] }}
 */
export function decodeCompDetailReq(bytes) {
  const frame = MsgPack.decode(bytes);
  expectFrame(frame, CMD_COMP_DETAIL_REQ, 2);
  assertNames(frame[1]);
  return { cmd: CMD_COMP_DETAIL_REQ, names: [...frame[1]] };
}

/**
 * Encode a `0x24 CMD_COMP_DETAIL_RES`: `[0x24, components]`. Succeeds for
 * stubs — the signature is shareable before implementation exists.
 *
 * @param {ComponentDetails} components
 * @returns {Uint8Array}
 */
export function encodeCompDetailRes(components) {
  assertDetails(components);
  const wire = toWireDetails(components);
  return MsgPack.encode([CMD_COMP_DETAIL_RES, wire]);
}

/**
 * Decode a `0x24 CMD_COMP_DETAIL_RES`.
 *
 * @param {Uint8Array} bytes
 * @returns {{ cmd: number, components: ComponentDetails }}
 */
export function decodeCompDetailRes(bytes) {
  const frame = MsgPack.decode(bytes);
  expectFrame(frame, CMD_COMP_DETAIL_RES, 2);
  assertWireDetails(frame[1]);
  return { cmd: CMD_COMP_DETAIL_RES, components: fromWireDetails(frame[1]) };
}

/**
 * A source reference: the token of an upload the runtime already holds
 * (work document #57). Wire form is the single-key MsgPack map
 * `{"rns": token}` — a source is always a string, so the map form is
 * unambiguous on the wire and extensible to further reference schemes.
 *
 * @typedef {object} SourceRef
 * @property {string} rns Hex token of the uploaded bytes.
 */

/**
 * The `0x25`/`0x26` source payload: a full source string, or an upload
 * reference for sources over the peer link MDU.
 *
 * @typedef {string|SourceRef} SourceOrRef
 */

/**
 * Encode a `0x25 CMD_COMP_WRITE`:
 * `[0x25, component_name, source]` — an atomic full-source update. Sources
 * over the peer link MDU travel the upload path; the frame carries the
 * `{"rns": token}` reference form instead of the raw string.
 *
 * @param {string} componentName Library-namespaced component name.
 * @param {SourceOrRef} source Full source string or upload reference.
 * @returns {Uint8Array}
 */
export function encodeCompWrite(componentName, source) {
  assertName(componentName, CMD_COMP_WRITE, "component_name");
  return MsgPack.encode([
    CMD_COMP_WRITE,
    componentName,
    assertSourceOrRef(source, CMD_COMP_WRITE),
  ]);
}

/**
 * Decode a `0x25 CMD_COMP_WRITE`.
 *
 * @param {Uint8Array} bytes
 * @returns {{ cmd: number, componentName: string, source?: string, rnsToken?: string }}
 */
export function decodeCompWrite(bytes) {
  const frame = MsgPack.decode(bytes);
  expectFrame(frame, CMD_COMP_WRITE, 3);
  assertName(frame[1], CMD_COMP_WRITE, "component_name");
  const payload = decodeSourceOrRef(frame[2], CMD_COMP_WRITE);
  return {
    cmd: CMD_COMP_WRITE,
    componentName: frame[1],
    ...(payload.source !== undefined ? { source: payload.source } : {}),
    ...(payload.rnsToken !== undefined ? { rnsToken: payload.rnsToken } : {}),
  };
}

/**
 * Encode a `0x27 CMD_COMP_INSTALL_REQ`: `[0x27, package_uri]` — dynamic ES
 * module injection via HTTP, npm, or RNS. With the ecosystem catalog (work
 * document #26) the URI resolves through the catalog's provenance fields.
 *
 * @param {string} packageUri
 * @returns {Uint8Array}
 */
export function encodeCompInstallReq(packageUri) {
  if (typeof packageUri !== "string" || packageUri.length === 0) {
    throw new ProtocolError(
      "package_uri must be a non-empty string",
      CMD_COMP_INSTALL_REQ,
    );
  }
  return MsgPack.encode([CMD_COMP_INSTALL_REQ, packageUri]);
}

/**
 * Decode a `0x27 CMD_COMP_INSTALL_REQ`.
 *
 * @param {Uint8Array} bytes
 * @returns {{ cmd: number, packageUri: string }}
 */
export function decodeCompInstallReq(bytes) {
  const frame = MsgPack.decode(bytes);
  expectFrame(frame, CMD_COMP_INSTALL_REQ, 2);
  if (typeof frame[1] !== "string" || frame[1].length === 0) {
    throw new ProtocolError(
      "package_uri must be a non-empty string",
      CMD_COMP_INSTALL_REQ,
    );
  }
  return { cmd: CMD_COMP_INSTALL_REQ, packageUri: frame[1] };
}

/**
 * @param {Uint8Array[]} digests
 * @param {number} opcode
 * @returns {void}
 */
function assertRawDigests(digests, opcode) {
  if (!Array.isArray(digests) || digests.length === 0) {
    throw new ProtocolError(
      "digests must be a non-empty array of raw 32-byte digests",
      opcode,
    );
  }
  for (const digest of digests) {
    if (!(digest instanceof Uint8Array) || digest.length !== 32) {
      throw new ProtocolError(
        "schema digests must be raw 32-byte digests",
        opcode,
      );
    }
  }
}

/**
 * @param {SchemaBodies} entries JS shape keyed by hex digest.
 * @param {number} opcode
 * @returns {void}
 */
function assertSchemaBodies(entries, opcode) {
  if (
    entries === null ||
    typeof entries !== "object" ||
    Array.isArray(entries)
  ) {
    throw new ProtocolError(
      "schema bodies must be a map keyed by hex digest",
      opcode,
    );
  }
  for (const [key, value] of Object.entries(entries)) {
    if (!/^[0-9a-f]{64}$/.test(key)) {
      throw new ProtocolError(
        "schema bodies must be keyed by 64-character hex digests",
        opcode,
      );
    }
    assertSchemaEntry(value, opcode);
  }
}

/**
 * @param {Array<[Uint8Array, any]>} entries Wire-form tuple list.
 * @param {number} opcode
 * @returns {void}
 */
function assertSchemaEntries(entries, opcode) {
  if (!Array.isArray(entries)) {
    throw new ProtocolError(
      "schema bodies must be a list of [digest, entry] tuples",
      opcode,
    );
  }
  for (const [digest, value] of entries) {
    if (!(digest instanceof Uint8Array) || digest.length !== 32) {
      throw new ProtocolError(
        "schema body digests must be raw 32-byte digests",
        opcode,
      );
    }
    assertSchemaEntry(value, opcode);
  }
}

/**
 * @param {any} value
 * @param {number} opcode
 * @returns {void}
 */
function assertSchemaEntry(value, opcode) {
  if (value === null) return;
  if (typeof value === "string") {
    if (value.length === 0) {
      throw new ProtocolError(
        "resource refs must be non-empty strings",
        opcode,
      );
    }
    return;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new ProtocolError(
      "schema bodies must be inline documents, resource refs, or nil",
      opcode,
    );
  }
  if (MsgPack.encode(value).length > SCHEMA_INLINE_LIMIT) {
    throw new ProtocolError(
      `inline schema bodies must stay within the ${SCHEMA_INLINE_LIMIT}-byte cap; use the resource form`,
      opcode,
    );
  }
}

/**
 * Serialize a component signature canonically: sorted-key JSON over the
 * kind and the full port field set. This is the byte-stable substrate the
 * `sig_hash` is computed over; it must stay aligned with the canonical
 * serialization owned by noflo-ui #43 — a change here is protocol-visible.
 *
 * @param {ComponentDetail} signature
 * @returns {string}
 */
export function canonicalSignature(signature) {
  assertDetail(signature, null);
  /** @type {Record<string, any>} */
  const json = {
    type: signature.type,
    in: signature.in.map(portJson),
    out: signature.out.map(portJson),
  };
  // Component-level description and icon ride the canonical form (external
  // review, update #35: decided before the signature freeze so the bytes
  // settle once).
  if (signature.description !== undefined) {
    json.description = signature.description;
  }
  if (signature.icon !== undefined) json.icon = signature.icon;
  if (signature.metadata !== undefined) json.metadata = signature.metadata;
  return stableStringify(json);
}

/**
 * Encode a `0x26 CMD_COMP_SOURCE` request: `[0x26, component_name]` —
 * read a component's source from the runtime (work document #4 update #35,
 * the read counterpart of `0x25`). Requires `COMPONENT_READ`.
 *
 * @param {string} componentName
 * @returns {Uint8Array}
 */
export function encodeCompSourceReq(componentName) {
  assertName(componentName, CMD_COMP_SOURCE, "component_name");
  return MsgPack.encode([CMD_COMP_SOURCE, componentName]);
}

/**
 * Decode a `0x26 CMD_COMP_SOURCE` request.
 *
 * @param {Uint8Array} bytes
 * @returns {{ cmd: number, componentName: string }}
 */
export function decodeCompSourceReq(bytes) {
  const frame = MsgPack.decode(bytes);
  expectFrame(frame, CMD_COMP_SOURCE, 2);
  assertName(frame[1], CMD_COMP_SOURCE, "component_name");
  return { cmd: CMD_COMP_SOURCE, componentName: frame[1] };
}

/**
 * Encode a `0x26 CMD_COMP_SOURCE` response:
 * `[0x26, component_name, source]`. A nil source means the runtime holds
 * no source for the component (native or hardware components). Sources
 * over the peer link MDU ride the upload path: the response carries the
 * `{"rns": token}` reference form instead of the raw string.
 *
 * @param {string} componentName Library-namespaced component name.
 * @param {SourceOrRef|null} source Full source string, upload reference, or nil.
 * @returns {Uint8Array}
 */
export function encodeCompSourceRes(componentName, source) {
  assertName(componentName, CMD_COMP_SOURCE, "component_name");
  if (source === null) {
    return MsgPack.encode([CMD_COMP_SOURCE, componentName, null]);
  }
  return MsgPack.encode([
    CMD_COMP_SOURCE,
    componentName,
    assertSourceOrRef(source, CMD_COMP_SOURCE),
  ]);
}

/**
 * Decode a `0x26 CMD_COMP_SOURCE` response.
 *
 * @param {Uint8Array} bytes
 * @returns {{ cmd: number, componentName: string, source?: string|null, rnsToken?: string }}
 */
export function decodeCompSourceRes(bytes) {
  const frame = MsgPack.decode(bytes);
  expectFrame(frame, CMD_COMP_SOURCE, 3);
  assertName(frame[1], CMD_COMP_SOURCE, "component_name");
  if (frame[2] === null) {
    return { cmd: CMD_COMP_SOURCE, componentName: frame[1], source: null };
  }
  const payload = decodeSourceOrRef(frame[2], CMD_COMP_SOURCE);
  return {
    cmd: CMD_COMP_SOURCE,
    componentName: frame[1],
    ...(payload.source !== undefined ? { source: payload.source } : {}),
    ...(payload.rnsToken !== undefined ? { rnsToken: payload.rnsToken } : {}),
  };
}

/**
 * Whether a `0x2a` payload is the `{"rns": token}` upload-reference form
 * (work document #57): a single-key map whose only key is `rns`, with a
 * non-empty token — never a legitimate schema body, which has schema
 * vocabulary keys.
 *
 * @param {any} value
 * @returns {boolean}
 */
function isUploadRef(value) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === 1 &&
    typeof value.rns === "string" &&
    value.rns.length > 0
  );
}

/**
 * Validate a source-or-reference payload on encode: a non-empty string,
 * or a single-key `{"rns": token}` map with a non-empty token.
 *
 * @param {SourceOrRef} source
 * @param {number} opcode
 * @returns {SourceOrRef} The value as-is when valid.
 * @throws {ProtocolError}
 */
function assertSourceOrRef(source, opcode) {
  if (typeof source === "string") {
    if (source.length === 0) {
      throw new ProtocolError("source must be a non-empty string", opcode);
    }
    return source;
  }
  if (
    source &&
    typeof source === "object" &&
    typeof source.rns === "string" &&
    source.rns.length > 0 &&
    Object.keys(source).length === 1
  ) {
    return source;
  }
  throw new ProtocolError(
    "source must be a non-empty string or an {rns: token} upload reference",
    opcode,
  );
}

/**
 * Interpret a `0x25`/`0x26` wire payload: a string is source, the
 * `{"rns": token}` map form is an upload reference.
 *
 * @param {any} payload
 * @param {number} opcode
 * @returns {{ source?: string, rnsToken?: string }}
 * @throws {ProtocolError}
 */
function decodeSourceOrRef(payload, opcode) {
  if (typeof payload === "string") {
    if (payload.length === 0) {
      throw new ProtocolError("source must be a non-empty string", opcode);
    }
    return { source: payload };
  }
  if (
    payload &&
    typeof payload === "object" &&
    typeof payload.rns === "string" &&
    payload.rns.length > 0 &&
    Object.keys(payload).length === 1
  ) {
    return { rnsToken: payload.rns };
  }
  throw new ProtocolError(
    "source must be a non-empty string or an {rns: token} upload reference",
    opcode,
  );
}
/**
 * Compute the `sig_hash` of a component signature: SHA-256 (hex) over
 * {@link canonicalSignature}. Async because WebCrypto is; available on
 * every runtime the protocol targets.
 *
 * @param {ComponentDetail} signature
 * @returns {Promise<string>}
 */
export async function sigHash(signature) {
  const bytes = new TextEncoder().encode(canonicalSignature(signature));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Serialize manifest entries canonically: sorted-key JSON over
 * `name → [sig_hash, kind]`. The byte-stable substrate the `registry_hash`
 * is computed over, shared by runtimes and clients — the same cross-repo
 * rules as the canonical signature serialization apply: a change here is
 * protocol-visible.
 *
 * @param {ManifestEntries} entries
 * @returns {string}
 */
export function canonicalManifest(entries) {
  assertEntries(entries);
  /** @type {Record<string, [string, string]>} */
  const json = {};
  for (const name of Object.keys(entries).sort()) {
    json[name] = [entries[name].sigHash, entries[name].type];
  }
  return stableStringify(json);
}

/**
 * Compute the `registry_hash` of a registry manifest: SHA-256 (hex) over
 * {@link canonicalManifest}. This is the value carried in `0x20`
 * `local_registry_hash` and `0x22` `new_registry_hash`; a client computes
 * it over the manifest it last applied, and the runtime compares. Async
 * because WebCrypto is.
 *
 * @param {ManifestEntries} entries
 * @returns {Promise<string>}
 */
export async function registryHash(entries) {
  const bytes = new TextEncoder().encode(canonicalManifest(entries));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Render a port as a plain JSON object with sorted keys, dropping absent
 * optional fields so the canonical form is minimal and stable.
 *
 * @param {PortInfo} port
 * @returns {Record<string, any>}
 */
function portJson(port) {
  /** @type {Record<string, any>} */
  const json = { id: port.id, type: port.type };
  if (port.addressable !== undefined) json.addressable = port.addressable;
  if (port.description !== undefined) json.description = port.description;
  if (port.required !== undefined) json.required = port.required;
  if (port.control !== undefined) json.control = port.control;
  // The schema reference and guard ride the canonical form in their
  // JSON-able (hex) shape: sig_hash changes when a referenced schema
  // digest changes, which is the Two-Step Cache re-fetch trigger (work
  // document #37 §3.1)
  if (port.schema !== undefined) json.schema = port.schema;
  if (port.guard !== undefined) json.guard = port.guard;
  return json;
}

/**
 * Deterministic JSON: object keys sorted, arrays in order, no whitespace.
 * Only JSON-safe values reach it (signatures are strings, booleans, and
 * numbers).
 *
 * @param {any} value
 * @returns {string}
 */
function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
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

/**
 * @param {string} hash
 * @param {number} opcode
 * @param {string} field
 * @returns {void}
 */
function assertHash(hash, opcode, field) {
  if (typeof hash !== "string" || hash.length === 0) {
    throw new ProtocolError(`${field} must be a non-empty string`, opcode);
  }
}

/**
 * @param {string} name
 * @param {number} opcode
 * @param {string} field
 * @returns {void}
 */
function assertName(name, opcode, field) {
  if (typeof name !== "string" || name.length === 0) {
    throw new ProtocolError(`${field} must be a non-empty string`, opcode);
  }
}

/**
 * @param {string[]} names
 * @returns {void}
 */
function assertNames(names) {
  if (!Array.isArray(names)) {
    throw new ProtocolError(
      "component names must be an array",
      CMD_COMP_DETAIL_REQ,
    );
  }
  for (const name of names) {
    assertName(name, CMD_COMP_DETAIL_REQ, "component name");
  }
}

/**
 * @param {ManifestEntries} entries
 * @returns {void}
 */
function assertEntries(entries) {
  if (
    entries === null ||
    typeof entries !== "object" ||
    Array.isArray(entries)
  ) {
    throw new ProtocolError(
      "manifest entries must be a map of component name to manifest entry",
      CMD_COMP_MANIFEST,
    );
  }
  for (const [name, entry] of Object.entries(entries)) {
    assertName(name, CMD_COMP_MANIFEST, "component name");
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new ProtocolError(
        `manifest entry for ${name} must be a map with sigHash and type`,
        CMD_COMP_MANIFEST,
      );
    }
    assertHash(entry.sigHash, CMD_COMP_MANIFEST, "sig_hash");
    if (!Object.values(COMPONENT_TYPE).includes(entry.type)) {
      throw new ProtocolError(
        `manifest entry for ${name} must declare a component kind from the shared vocabulary`,
        CMD_COMP_MANIFEST,
      );
    }
  }
}

/**
 * @param {Record<string, any>} entries Raw wire entries: name → [sig_hash, kind].
 * @returns {void}
 */
function assertWireEntries(entries) {
  if (
    entries === null ||
    typeof entries !== "object" ||
    Array.isArray(entries)
  ) {
    throw new ProtocolError(
      "manifest entries must be a map of component name to [sig_hash, kind] tuple",
      CMD_COMP_MANIFEST,
    );
  }
  for (const [name, tuple] of Object.entries(entries)) {
    assertName(name, CMD_COMP_MANIFEST, "component name");
    if (
      !Array.isArray(tuple) ||
      tuple.length !== 2 ||
      typeof tuple[0] !== "string" ||
      tuple[0].length === 0 ||
      !Object.values(COMPONENT_TYPE).includes(tuple[1])
    ) {
      throw new ProtocolError(
        `manifest entry for ${name} must be a [sig_hash, kind] tuple carrying a declared component kind`,
        CMD_COMP_MANIFEST,
      );
    }
  }
}

/**
 * @param {ComponentDetails} components
 * @returns {void}
 */
function assertDetails(components, wireForm = false) {
  if (
    components === null ||
    typeof components !== "object" ||
    Array.isArray(components)
  ) {
    throw new ProtocolError(
      "component details must be a map of component name to definition",
      CMD_COMP_DETAIL_RES,
    );
  }
  for (const [name, detail] of Object.entries(components)) {
    assertName(name, CMD_COMP_DETAIL_RES, "component name");
    assertDetail(detail, name, wireForm);
  }
}

/**
 * @param {Record<string, any>} components Wire-form component details.
 * @returns {void}
 */
function assertWireDetails(components) {
  assertDetails(components, true);
}

/**
 * @param {ComponentDetail} detail
 * @param {string|null} name Component name for error context, when known.
 * @returns {void}
 */
function assertDetail(detail, name, wireForm = false) {
  const where = name === null ? "component detail" : `component ${name}`;
  if (detail === null || typeof detail !== "object" || Array.isArray(detail)) {
    throw new ProtocolError(`${where} must be a map`, CMD_COMP_DETAIL_RES);
  }
  if (!Object.values(COMPONENT_TYPE).includes(detail.type)) {
    throw new ProtocolError(
      `${where} must declare a component kind from the shared vocabulary`,
      CMD_COMP_DETAIL_RES,
    );
  }
  for (const side of ["in", "out"]) {
    if (!Array.isArray(detail[side])) {
      throw new ProtocolError(
        `${where} must declare its ${side}ports as an array`,
        CMD_COMP_DETAIL_RES,
      );
    }
    for (const port of detail[side]) {
      assertPort(port, where, side, wireForm);
    }
  }
  assertPortSchemaRef(
    detail.metadata,
    where,
    "component",
    "metadata",
    wireForm,
  );
}

/**
 * @param {PortInfo} port
 * @param {string} where
 * @param {string} side
 * @returns {void}
 */
function assertPort(port, where, side, wireForm = false) {
  if (port === null || typeof port !== "object" || Array.isArray(port)) {
    throw new ProtocolError(
      `${where} ${side}port must be a map`,
      CMD_COMP_DETAIL_RES,
    );
  }
  if (typeof port.id !== "string" || port.id.length === 0) {
    throw new ProtocolError(
      `${where} ${side}port must carry a non-empty id`,
      CMD_COMP_DETAIL_RES,
    );
  }
  if (typeof port.type !== "string" || port.type.length === 0) {
    throw new ProtocolError(
      `${where} ${side}port ${port.id} must carry a datatype`,
      CMD_COMP_DETAIL_RES,
    );
  }
  for (const flag of ["addressable", "required", "control"]) {
    if (port[flag] !== undefined && typeof port[flag] !== "boolean") {
      throw new ProtocolError(
        `${where} ${side}port ${port.id} ${flag} must be a boolean`,
        CMD_COMP_DETAIL_RES,
      );
    }
  }
  assertPortSchemaRef(port.schema, where, side, port.id, wireForm);
  if (port.guard !== undefined) {
    try {
      validateGuard(port.guard);
    } catch (error) {
      throw new ProtocolError(
        `${where} ${side}port ${port.id} guard must stay within the closed vocabulary: ${error instanceof Error ? error.message : String(error)}`,
        CMD_COMP_DETAIL_RES,
      );
    }
  }
}

/**
 * Validate a port schema reference in its JS (hex) form.
 *
 * @param {PortSchemaRef|undefined} ref
 * @param {string} where
 * @param {string} side
 * @param {string} portId
 * @returns {void}
 */
function assertPortSchemaRef(ref, where, side, portId, wireForm = false) {
  if (ref === undefined) return;
  if (ref === null || typeof ref !== "object" || Array.isArray(ref)) {
    throw new ProtocolError(
      `${where} ${side}port ${portId} schema must be a map with id and digest`,
      CMD_COMP_DETAIL_RES,
    );
  }
  for (const key of Object.keys(ref)) {
    if (key !== "id" && key !== "digest") {
      throw new ProtocolError(
        `${where} ${side}port ${portId} schema carries the unknown field '${key}'`,
        CMD_COMP_DETAIL_RES,
      );
    }
  }
  if (ref.id !== undefined) {
    if (typeof ref.id !== "string" || !isValidSchemaId(ref.id)) {
      throw new ProtocolError(
        `${where} ${side}port ${portId} schema id must be a bare ns/name id`,
        CMD_COMP_DETAIL_RES,
      );
    }
  }
  if (ref.digest !== undefined) {
    const digest = /** @type {any} */ (ref.digest);
    const digestOk = wireForm
      ? digest instanceof Uint8Array && digest.length === 32
      : typeof digest === "string" && /^[0-9a-f]{64}$/.test(digest);
    if (!digestOk) {
      throw new ProtocolError(
        wireForm
          ? `${where} ${side}port ${portId} schema digest must be a raw 32-byte digest on the wire`
          : `${where} ${side}port ${portId} schema digest must be a 64-character hex string`,
        CMD_COMP_DETAIL_RES,
      );
    }
  }
  if (ref.id === undefined && ref.digest === undefined) {
    throw new ProtocolError(
      `${where} ${side}port ${portId} schema must carry an id or a digest`,
      CMD_COMP_DETAIL_RES,
    );
  }
}

/**
 * Convert JS-side component details to wire form: schema digests become
 * raw 32-byte MsgPack bins (the wire carries raw digests, work document
 * #37 §1). The input is not mutated.
 *
 * @param {ComponentDetails} components
 * @returns {Record<string, any>}
 */
function toWireDetails(components) {
  /** @type {Record<string, any>} */
  const wire = {};
  for (const [name, detail] of Object.entries(components)) {
    wire[name] = {
      ...detail,
      in: detail.in.map(portToWire),
      out: detail.out.map(portToWire),
      ...(detail.metadata?.digest !== undefined
        ? {
            metadata: {
              ...detail.metadata,
              digest: fromHex(detail.metadata.digest),
            },
          }
        : {}),
    };
  }
  return wire;
}

/**
 * Convert wire-form component details back to the JS (hex) shape.
 *
 * @param {Record<string, any>} wire
 * @returns {ComponentDetails}
 */
function fromWireDetails(wire) {
  /** @type {Record<string, any>} */
  const components = {};
  for (const [name, detail] of Object.entries(wire)) {
    const meta = detail.metadata;
    components[name] = {
      ...detail,
      in: detail.in.map(portFromWire),
      out: detail.out.map(portFromWire),
      ...(meta !== undefined &&
      meta !== null &&
      typeof meta === "object" &&
      meta.digest instanceof Uint8Array
        ? { metadata: { ...meta, digest: toHex(meta.digest) } }
        : {}),
    };
  }
  return /** @type {ComponentDetails} */ (components);
}

/**
 * @param {PortInfo} port
 * @returns {Record<string, any>}
 */
function portToWire(port) {
  if (port.schema?.digest === undefined) return { ...port };
  return {
    ...port,
    schema: {
      ...port.schema,
      digest: fromHex(/** @type {string} */ (port.schema.digest)),
    },
  };
}

/**
 * @param {Record<string, any>} port
 * @returns {Record<string, any>}
 */
function portFromWire(port) {
  const ref = port.schema;
  if (
    ref === undefined ||
    ref === null ||
    typeof ref !== "object" ||
    !(ref.digest instanceof Uint8Array)
  ) {
    return { ...port };
  }
  return {
    ...port,
    schema: { ...ref, digest: toHex(ref.digest) },
  };
}

/**
 * Encode a `0x28 CMD_SCHEMA_REQ`:
 * `[0x28, [raw_digest…], bundle]` — request bodies by raw 32-byte digest,
 * optionally bundled with their transitive `$ref` closures.
 *
 * @param {Uint8Array[]} digests Raw 32-byte schema digests.
 * @param {boolean} [bundle] Request closure-bundled responses (default on).
 * @returns {Uint8Array}
 */
export function encodeSchemaReq(digests, bundle = true) {
  assertRawDigests(digests, CMD_SCHEMA_REQ);
  if (typeof bundle !== "boolean") {
    throw new ProtocolError("bundle must be a boolean", CMD_SCHEMA_REQ);
  }
  return MsgPack.encode([CMD_SCHEMA_REQ, digests, bundle]);
}

/**
 * Decode a `0x28 CMD_SCHEMA_REQ`.
 *
 * @param {Uint8Array} bytes
 * @returns {{ cmd: number, digests: Uint8Array[], bundle: boolean }}
 */
export function decodeSchemaReq(bytes) {
  const frame = MsgPack.decode(bytes);
  expectFrame(frame, CMD_SCHEMA_REQ, 3);
  assertRawDigests(frame[1], CMD_SCHEMA_REQ);
  if (typeof frame[2] !== "boolean") {
    throw new ProtocolError("bundle must be a boolean", CMD_SCHEMA_REQ);
  }
  return { cmd: CMD_SCHEMA_REQ, digests: frame[1], bundle: frame[2] };
}

/**
 * Encode a `0x29 CMD_SCHEMA_RES`:
 * `[0x29, { <raw_digest>: body | resource_hash | nil }]`. Each entry is the
 * inline MsgPack document, an RNS resource hash string for bodies over the
 * inline cap, or null for "not held" — a runtime without a schema table
 * answers all-nil rather than staying silent. JS structures key by hex
 * digest; the wire map keys by raw 32-byte digest bins, ordered for a
 * deterministic encoding.
 *
 * @param {SchemaBodies} entries Bodies keyed by hex digest.
 * @returns {Uint8Array}
 */
export function encodeSchemaRes(entries) {
  assertSchemaBodies(entries, CMD_SCHEMA_RES);
  const wire = Object.keys(entries)
    .sort()
    .map((key) => [fromHex(key), entries[key]]);
  return MsgPack.encode([CMD_SCHEMA_RES, wire]);
}

/**
 * Decode a `0x29 CMD_SCHEMA_RES`. The hex-keyed map is the JS shape; raw
 * digest keys travel on the wire.
 *
 * @param {Uint8Array} bytes
 * @returns {{ cmd: number, bodies: SchemaBodies }}
 */
export function decodeSchemaRes(bytes) {
  const frame = MsgPack.decode(bytes);
  expectFrame(frame, CMD_SCHEMA_RES, 2);
  assertSchemaEntries(frame[1], CMD_SCHEMA_RES);
  /** @type {SchemaBodies} */
  const bodies = {};
  for (const [digest, value] of frame[1]) {
    bodies[toHex(digest)] = value;
  }
  return { cmd: CMD_SCHEMA_RES, bodies };
}

/**
 * Encode a `0x2a CMD_SCHEMA_WRITE`:
 * `[0x2a, raw_digest, body_or_ref]` — write a body, inline or as an RNS
 * resource hash. The digest rides every write so the runtime verifies the
 * inline body against it and resource-backed entries are verifiable at
 * fetch.
 *
 * @param {string} digest SHA-256 hex digest of the body.
 * @param {Record<string, any>|string} bodyOrRef Inline body or RNS resource hash.
 * @returns {Uint8Array}
 */
export function encodeSchemaWrite(digest, bodyOrRef) {
  if (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest)) {
    throw new ProtocolError(
      "digest must be a 64-character hex string",
      CMD_SCHEMA_WRITE,
    );
  }
  if (typeof bodyOrRef === "string") {
    if (bodyOrRef.length === 0) {
      throw new ProtocolError(
        "resource ref must be a non-empty string",
        CMD_SCHEMA_WRITE,
      );
    }
  } else if (isUploadRef(bodyOrRef)) {
    // Over-MDU bodies travel the upload path; the write carries the
    // {"rns": token} reference form (work document #57).
  } else if (
    bodyOrRef === null ||
    typeof bodyOrRef !== "object" ||
    Array.isArray(bodyOrRef)
  ) {
    throw new ProtocolError(
      "body must be an inline document or a resource ref string",
      CMD_SCHEMA_WRITE,
    );
  } else if (MsgPack.encode(bodyOrRef).length > SCHEMA_INLINE_LIMIT) {
    throw new ProtocolError(
      `inline schema bodies must stay within the ${SCHEMA_INLINE_LIMIT}-byte cap; use the resource form`,
      CMD_SCHEMA_WRITE,
    );
  }
  return MsgPack.encode([CMD_SCHEMA_WRITE, fromHex(digest), bodyOrRef]);
}

/**
 * Decode a `0x2a CMD_SCHEMA_WRITE`.
 *
 * @param {Uint8Array} bytes
 * @returns {{ cmd: number, digest: string, body: Record<string, any>|null, ref?: string, uploadToken?: string }}
 */
export function decodeSchemaWrite(bytes) {
  const frame = MsgPack.decode(bytes);
  expectFrame(frame, CMD_SCHEMA_WRITE, 3);
  const digestBytes = frame[1];
  if (!(digestBytes instanceof Uint8Array) || digestBytes.length !== 32) {
    throw new ProtocolError(
      "digest must be a raw 32-byte digest",
      CMD_SCHEMA_WRITE,
    );
  }
  const value = frame[2];
  if (typeof value === "string") {
    if (value.length === 0) {
      throw new ProtocolError(
        "resource ref must be a non-empty string",
        CMD_SCHEMA_WRITE,
      );
    }
    return {
      cmd: CMD_SCHEMA_WRITE,
      digest: toHex(digestBytes),
      body: null,
      ref: value,
    };
  }
  if (isUploadRef(value)) {
    return {
      cmd: CMD_SCHEMA_WRITE,
      digest: toHex(digestBytes),
      body: null,
      uploadToken: value.rns,
    };
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ProtocolError(
      "body must be an inline document or a resource ref string",
      CMD_SCHEMA_WRITE,
    );
  }
  if (MsgPack.encode(value).length > SCHEMA_INLINE_LIMIT) {
    throw new ProtocolError(
      `inline schema bodies must stay within the ${SCHEMA_INLINE_LIMIT}-byte cap; use the resource form`,
      CMD_SCHEMA_WRITE,
    );
  }
  return {
    cmd: CMD_SCHEMA_WRITE,
    digest: toHex(digestBytes),
    body: value,
    ref: null,
  };
}
