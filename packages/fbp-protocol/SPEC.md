# FBP Protocol 2.0 Specification

SPDX-License-Identifier: CC0-1.0

To the extent possible under law, the copyright holders of this specification have waived all copyright and related or neighboring rights to this document. The waiver uses the Creative Commons CC0 1.0 Universal public domain dedication. This specification is a public reference. Anyone may implement, copy, modify, publish, use, and distribute it freely, for any purpose, without conditions or attribution requirements. The reference *implementation* in this package is licensed separately under the EUPL-1.2 (see `LICENSE`).

Status: draft, tracked as work document #4 on the noflo project board (`rns://` rngit repository of the `noflo/noflo` monorepo). The wire format is not yet frozen. Items explicitly marked **open** must be decided before freeze. Changes to this document that affect byte layouts are protocol-visible. They must land together with their implementation and AsyncAPI counterparts.

## 1. Core architecture & philosophy

FBP Protocol 2.0 is a decentralized, asynchronous runtime protocol. It serves peer-to-peer visual programming environments such as NoFlo and MicroFlo. The environments operate over the Reticulum Network Stack (RNS). The protocol rejects the assumption of high-bandwidth, always-on cloud infrastructure. It follows permacomputing principles. It treats networking as a local, sovereign fabric. Hostile physical constraints govern the fabric: low bandwidth, intermittent power, and high latency.

Core design principles:

- **Protocol defines shape. Physics dictates policy.** Wire formats (MessagePack) and state synchronization are strictly standardized. Execution frequency, chunk limits, and transmission intervals are never hardcoded. The runtime sets them from its local physical context (solar availability, battery state, link bandwidth).

- **Zero-trust identity.** Reticulum's built-in `link.identify()` performs all cryptographic verification. This removes application-layer handshakes and protects user identities from passive mesh surveillance.

- **Logless synchronization.** The protocol supports persistent server runtimes and SRAM-constrained microcontrollers through one unified Micro-Epoch sync model.

- **Byte-frugal framing.** All messages use flat, positional MessagePack (MsgPack) arrays. The protocol bans keyed dictionaries (JSON-RPC style) to preserve radio airtime.

Frame interpretation rules. Any receiver handles unknown content as follows. The protocol evolves additively without version bumps. Meeting an unrecognized code is ordinary, not exceptional. Subset runtimes make it the common case:

- The receiver MUST answer a command frame with an unknown opcode with `0x17` carrying `REASON.UNKNOWN_COMMAND` (or `REASON.MALFORMED` when the frame is not structurally decodable). The receiver MUST NOT tear down the link. It MUST NOT speculatively decode the frame beyond the msgpack value boundary.

- A command may belong to the protocol generation but sit outside the receiver's registered surface. This includes a runtime→client opcode sent by a client. The receiver MUST answer it with `0x17` carrying `REASON.UNSUPPORTED`.

- The receiver MUST skip a flowtrace event with an unknown `event_type`. The receiver walks the payload's msgpack value boundary structurally, without interpretation. Every event payload is exactly one self-delimiting msgpack value. Skipping is mandatory and cheap.

- For unknown op types in `0x14` and unknown entity kinds, the receiver skips on receive (convergence integrity outranks interpretation). It rejects with `0x17` when it is authoritative for the state.

## 2. Protocol versioning

The protocol generation is a single unsigned integer, `PROTOCOL_VERSION = 2`, advertised in two places:

- **Announce app_data** (see §3): a client scanning announces learns compatibility before spending link-establishment airtime and Proof-of-Work on an incompatible runtime.

- **`0x02 CMD_AUTH_RESPONSE`** (see §4): the in-link truth for stale or cached announces.

The version integer is a protocol generation. Only breaking wire changes bump it. Additive evolution (new event enums, new commands) does not bump it. A runtime serves exactly its current generation. Clients link only if their own supported envelope contains the announced version. A `[min, max]` supported-range alternative was considered and rejected. It buys smoother rolling upgrades at the cost of extra bytes and dual-generation serving logic in every runtime, including SRAM-constrained microcontrollers.

The protocol ships with a maintained AsyncAPI document from the first frozen release. The document gives one channel per command code with explicit direction. It describes payloads as fixed-arity positional arrays mirroring the MsgPack wire format. It states per-channel capability-mask requirements. A transport section describes the RNS bootstrap (announce app_data schema and the `0x02` handshake), since AsyncAPI has no native RNS binding. No wire-format change lands without its AsyncAPI counterpart in the same change set. The document lives at `asyncapi.json` next to the implementation. It carries the same CC0-1.0 dedication as this specification. It is machine-verified against the codecs. Its test suite decodes every wire example through the real encoders and decoders. The suite re-encodes the examples byte-for-byte. It checks one-to-one parity between the channel table and the command constants.

## 3. Transport: announce app_data

Runtimes announce under a stable RNS destination aspect. The announce app_data carries the version advertisement and connection coordinates as flat positional MsgPack. The earlier `fbp-conn-[Base64Encoded_JSON]` bootstrap string was rejected as contrary to the byte-frugality rule (keyed JSON, Base64 and hex overhead):

```
app_data = msgpack([ protocol_version, destination_hash_raw16, node_name ])
```

- `protocol_version` (uint) comes first, so a scanner can reject an incompatible announce after decoding a single fixint.

- `destination_hash_raw16` is the raw 16-byte destination hash (no hex string, no JSON quoting).

- `node_name` is a MsgPack string. The whole payload stays far under the 128-byte announce app_data limit.

The array is exactly three elements. Receivers MUST reject any other length. The shape MUST NOT be extended. Feature advertisement travels in the `0x02` handshake's `runtime_metadata` (§4), not the announce.

The destination aspect is the discovery filter in RNS. The app_data is opaque binary. The aspect name is NOT versioned. Versioning it (for example as `fbp.conn.v2`, which was rejected) would force re-announcing under a new name on every major bump and would fragment discovery. The aspect itself is pinned as **`fbp.runtime`** (`ANNOUNCE_ASPECT` in the reference implementation). The name honors the protocol rather than any single runtime: NoFlo, MicroFlo, and other FBP runtimes share one discovery namespace.

## 4. Transport & identity (0x00 to 0x0F)

Connections are established over Reticulum Links. They are normally discovered through the announce app_data (§3). Links may also be established from cached or relayed destination hashes without a recent announce. The transport layer (`link.identify()`) handles all authentication. The payload carries no secrets.

The runtime sends **`0x02` CMD_AUTH_RESPONSE** unilaterally, immediately after Reticulum fires the `link_established` event with a verified identity. The runtime maps the identity against its DACAR capability plane. It filters the result through its advertised technical surface. The granted mask says what the peer may exercise. The advertised mask is the ceiling. Together they tell the client whether a denial is a permission issue or an unsupported feature.[^ext35]

- Format: `[0x02, protocol_version, granted_mask, limitation_code, runtime_metadata, advertised_mask]`
- `runtime_metadata` identifies the runtime (kind, label, version) and is free-form. Clients MUST ignore keys they do not know. The well-known keys below are a SHOULD-registry. Constrained runtimes can advertise their profile without new wire surface:

  | Key           | Values                        | Meaning                                            |
  | ------------- | ----------------------------- | -------------------------------------------------- |
  | `planes`      | `"main"` or `"ephemeral"`     | the plane surface the runtime serves (§5)          |
  | `value_model` | a declared profile name       | the packet value model the engine enforces (§8)    |
  | `source`      | boolean                       | whether `0x26` and `0x25` component source read and write are served |
- Types: `[uint8, uint8, uint8, uint8, map, uint8]`. `runtime_metadata` is a free-form map identifying the runtime kind (for example `{ type: "noflo-nodejs", label: "...", version: "..." }`), the `runtime:runtime` equivalent from 1.x.
- The `granted_mask` is what this peer may exercise. The `advertised_mask` is the runtime's full technical surface.

Capability mask (bitwise):

| Bit   | Capability       |
| ----- | ---------------- |
| `0x01` | `GRAPH_READ`     |
| `0x02` | `GRAPH_EDIT`     |
| `0x04` | `METADATA_SYNC`  |
| `0x08` | `TELEMETRY_READ` |
| `0x10` | `COMPONENT_READ` |
| `0x20` | `COMPONENT_WRITE` |
| `0x40` | `LIFECYCLE_CTRL` |
| `0x80` | `ADMIN`          |

Limitation codes:

| Code   | Meaning                |
| ------ | ---------------------- |
| `0x00` | Full access            |
| `0x01` | Hardware constrained   |
| `0x02` | Permission denied      |
| `0x03` | Link saturated         |
| `0x04` | Concurrency lock       |

## 5. CRDT graph synchronization (0x10 to 0x1F)

Graph mutation relies on CRDT-style positional operations flowing both directions. Runtime-initiated graph changes converge to connected clients through the op log. The 1.x limitation of ignored runtime→UI commands is therefore structurally absent.

**Plane addressing.** Every command in this block carries a `plane_id`, an identifier for the graph instance the command targets. `nil` addresses the runtime's main graph. Client-minted ids open **ephemeral planes**. The runtime materializes a fresh graph model on first sync or op addressed to the id. The plane exists until explicitly dropped with `0x15`, or until the runtime restarts. Ephemeral planes are the remote fbp-spec runner's fixture mechanism: one plane per suite, cases run inside it, dropped after. Subgraph instances are anchored to their node id in the parent plane. They are materialized as planes at network build.[^u42] The runtime registers them with deterministic `sg/<parent>/<node_id>` ids (`main` standing in for the nil parent). It reconciles per build, so the plane tree follows the component's presence in the built graph. The `sg/` prefix is runtime-reserved. Client-minted ephemeral ids using it are rejected with `0x17`, so the namespaces cannot collide. Their tree position is derivable from the parent chain in the `0x16` listing. Lifecycle commands never target subgraph planes. They follow the parent.[^u28] A drop addressed to one is refused with `0x17`. Dropping an ephemeral plane removes its subgraph descendants.

Constrained runtimes MAY serve the main plane only. A runtime advertising `planes: "main"` (§4) MUST answer `0x16` with only the main plane. It MUST answer every command addressed to a non-main plane with `0x17` carrying `REASON.UNSUPPORTED`. The code is `REASON.PERMISSION_DENIED` when the peer lacked the capability anyway. `LIFECYCLE_CTRL` with a nil plane_id works normally.

**`0x10` CMD_CRDT_SYNC_REQ**: client requests state sync: `[0x10, plane_id, epoch_id, { "client_a": 15 }]` (map of client → logical clock, `plane_id` nil = main).

**`0x11` CMD_CRDT_UP_TO_DATE**: the epochs match, so no delta transfer is needed: `[0x11, plane_id, epoch_id]`. The reply names the plane and its epoch. An up-to-date client learns what it is synced to.[^u26]

**`0x12` CMD_CRDT_STALE_EPOCH**: forces the client to fetch a baseline snapshot through the Reticulum Resource API: `[0x12, plane_id, new_epoch_id, rns_resource_hash]`. The plane id names the plane the stale epoch belongs to. For ephemeral planes the baseline is whatever state the plane's model holds, because the client built it from ops. The `rns_resource_hash` is a sentinel (`"ephemeral"` or `"empty"`) for planes whose state was built from ops rather than a Resource fetch. Clients that receive a sentinel hash SHOULD skip the baseline fetch and re-sync from their own op log instead.

**`0x14` CMD_CRDT_UPDATE**: positional graph operation: `[0x14, plane_id, client_id, logical_clock, op_type, entity_id, payload]`. The operation's inline payload (metadata maps included) MUST encode within the peer link MDU. Bulk values travel as packets and streams, never as graph metadata. A client proposing an oversized op is answered `0x17`.

**`0x15` CMD_PLANE_DROP**: drop an ephemeral plane: `[0x15, plane_id]`. The command stops the plane's network if one is running. It discards the plane's state wholesale (the fbp-spec runner's one-command fixture teardown). The main plane is not droppable: nil is rejected. Subgraph planes follow their component's presence in the graph. They are never dropped through a lifecycle command. A drop addressed to one is answered with `0x17`. Dropping an ephemeral plane removes its subgraph descendants with it. The runtime acknowledges the drop by echoing the frame to the requesting context only. Other clients learn through telemetry, but only if the plane was ever started. Requires `LIFECYCLE_CTRL`.

**`0x16` CMD_PLANE_LIST**: list the runtime's graph planes. Request: `[0x16]`. The runtime answers on the same opcode with `[0x16, [[plane_id, kind, parent_plane, node_id, component_name, name], ...]]`. Every running graph instance is a plane: the main graph, each subgraph instance anchored to its node id, and client-minted ephemera. The component name resolves the plane to its catalog definition. A listing over the peer link MDU rides the `0x33` carriage (§7). Requires `GRAPH_READ`. The carriage fetch is gated by the same capability.

**`0x17` CMD_OP_REJECTED**: the runtime's explicit "no": `[0x17, rejected_cmd, plane_id, detail]`. The frame covers permission denials per plane, Dacar-evaluation refusals, and structurally-rejected graph operations alike. For rejected `0x14` operations the detail carries `{ client_id, logical_clock, entity_id, reason }` (reason free-form). The client can then revert the op in its mirror, and the changeset model holds. For every other refused command the detail carries `{ reason: <code>, message? }`. Here `reason` is a code from the registry below, and `message` is optional human text. The runtime sends the frame to the client whenever it refuses an operation. Silence never carries semantics (the `0x21` rationale, generalized). The frame is always deliverable.

Reason codes. They say why a command could not be served. Values mirror the `0x02` limitation codes where the semantics overlap. The registry is additive: new codes do not bump the protocol version. Clients MUST treat unknown codes as `0x00 UNSPECIFIED`:

| Code   | Reason                 | Meaning                                                             |
| ------ | ---------------------- | ------------------------------------------------------------------- |
| `0x00` | `UNSPECIFIED`          | fallback, discouraged                                              |
| `0x01` | `HARDWARE_CONSTRAINED` | the hardware cannot serve this                                       |
| `0x02` | `PERMISSION_DENIED`    | the capability grant does not cover this                             |
| `0x03` | `LINK_SATURATED`       | link or runtime saturated                                            |
| `0x04` | `CONCURRENCY_LOCK`     | another operation holds the runtime busy                             |
| `0x05` | `UNSUPPORTED`          | known to the protocol generation but outside this runtime's declared surface |
| `0x06` | `UNKNOWN_COMMAND`      | opcode not recognized by this runtime                                |
| `0x07` | `MALFORMED`            | frame failed structural decode                                       |
| `0x08` | `PAYLOAD_UNSUPPORTED`  | payload value outside the runtime's declared value model             |
| `0x09` | `STUB`                 | the targeted component is a declared stub                            |
| `0x0a` | `INVALID_STATE`        | valid command, runtime state cannot execute it                        |
| `0x0b` | `UNKNOWN_TARGET`       | a referenced object does not exist                                   |

Op types (`op_type`). The mapped projection of the changeset reference model is total. Every structural entity kind of the graph model has an insert op. Removals share the tombstone. Modify projects to tombstone + insert:

| Code   | Operation                                          | Payload                                                |
| ------ | -------------------------------------------------- | ------------------------------------------------------ |
| `0x01` | Insert node                                         | `{ component, metadata? }`                              |
| `0x02` | Insert edge                                         | `{ from, to, metadata? }`, port refs `{ node, port, index? }` |
| `0x03` | Insert IIP                                          | `{ to, data, metadata? }` (data is value-model-checked, §8) |
| `0x04` | Tombstone                                           | nil, kind resolved from the entity's registration      |
| `0x05` | UI metadata (dropped by constrained nodes)          | the metadata map, nil `entity_id` = graph-level         |
| `0x06` | Insert export                                       | `{ direction, public, internal, metadata? }`            |
| `0x07` | Insert group                                        | `{ name, nodes, metadata? }`                            |

The payload is the entity definition without its id. `entity_id` carries it. The op taxonomy is an explicitly-mapped projection of the changeset reference model owned by the noflo-ui materialization work (board `rns://3ea5aad068a337670f5bb8073226adb4/public/noflo-ui`, WD #43). The taxonomy covers node, edge, IIP, group, and export add, remove, and modify ops. Per-op change classes are `structural`, `semantic`, and `positional`. Modify is encoded as tombstone + insert at the wire level. That is a wire-level encoding detail, never the semantic unit. Consumers reason in changeset ops. Node renames likewise project at the changeset→protocol boundary. The wire carries tombstone + insert of the renamed entity and its rewritten references, not a rename op. The mapping table is part of the AsyncAPI release gate. Positional and UI metadata is droppable by constrained nodes. This corresponds to the changeset engine's `positional` class, which auto-resolves and never blocks merges.

Edge-level high-water marks travel as edge metadata inside the `0x14` payload (the `highWaterMark` field of the native graph model's edge metadata). Inserts therefore carry them, and a change projects to tombstone + insert per the mapping above. Modify stays a wire-level encoding detail, never the semantic unit.[^u8] The runtime-global high-water mark is runtime configuration, not graph state. It is set with `0x46 CMD_HWM_SET` (§8).

## 6. Component registry & code management (0x20 to 0x2F)

Component registries use a **Two-Step Cache** model to avoid saturating links with redundant port signatures. The manifest step carries only `sig_hash` values per component. Clients request details only for unknown hashes. Source code updates strictly use atomic, full-file overwrites. This maintains deterministic runtime hashing and avoids CRDT text resolution at the engine level. (The CRDT-plane transport of source edits stays span-based in noflo-ui. The projection between the two planes happens at the changeset→protocol boundary.)

**`0x20` CMD_COMP_SYNC_REQ**: client requests registry sync: `[0x20, local_registry_hash]`.

**`0x21` CMD_COMP_UP_TO_DATE**: the client's `local_registry_hash` matches the runtime's, so no manifest follows: `[0x21]`. This mirrors the graph block's `0x11`. The runtime always answers a `0x20` request, and silence never carries semantics. The request-response pairing therefore stays unambiguous even on an otherwise-quiet link.

**`0x22` CMD_COMP_MANIFEST**: registry manifest: `[0x22, new_registry_hash, { "math/Add": ["sig_hash_1", "elementary"], ... }]`. Each entry is the positional `[sig_hash, kind]` tuple. The manifest carries the declared component kind (see below). It is valid with a signature and no source. Top-down design (#593) means a declared signature-without-implementation is valid state, not an error. Clients never infer kind from absence of source. An entry whose kind is not in the shared vocabulary is a malformed frame. A manifest over the peer link MDU rides the `0x33` carriage (§7). The client fetches the full frame bytes and decodes them unchanged.

**`0x23` CMD_COMP_DETAIL_REQ**: the client requests only unknown definitions: `[0x23, ["math/Add"]]`. The client batches unknown names to the peer MDU. One request goes per batch, and one `0x24` reply comes per request. The request and its reply both stay within one packet regardless of catalog size.

**`0x24` CMD_COMP_DETAIL_RES**: component definitions: `[0x24, { "math/Add": { "type": "elementary", "in": [...], "out": [...] } }]`. The command succeeds for stubs, answering from the signature. Each component object carries its declared kind in `type` and its ports as MsgPack maps. A port map carries the full publish-time manifest port field set (WD #25): `id` (the manifest's `name`), `type` (datatype), plus the optional `addressable`, `description`, `required`, and `control` (inports only). Absent optional fields are omitted from the map to save airtime. A wire signature, a manifest signature, and a sidecar signature are the same data. The `type` field carries the component kind declared in the manifest. Clients never infer kind from absence of source.

Ports may additionally carry the schema layer (work document #37 §3.1). One part is an optional `schema` reference, a map with the compact `ns/name` `id` (compatibility vocabulary) and optionally the raw 32-byte SHA-256 digest (integrity pin). The other part is an optional `guard`. The guard is the closed-vocabulary in-band projection of the schema's cheaply-checkable assertions. It covers `type` from the six-primitive vocabulary, bounded scalar `enum` at ≤64 entries, inclusive `min`/`max`, and `required` key lists. The guard is checkable with comparisons alone. A runtime never loads a schema body to apply it. Violations are diagnostic-only: convergence integrity outranks schema enforcement. Both fields participate in the canonical signature and therefore in `sig_hash`. A changed schema digest re-fetches details through the ordinary Two-Step Cache. The component object itself may carry an optional `metadata` reference to its config catalog in the same id and digest form (work document #37 §3.2). This is the object-level schema of what `getComponent(metadata)` reads. Phase-1 runtimes advertise references but cannot serve bodies (`0x28` and `0x29` land in phase 2). Remote clients degrade to the `std` mappings until then. No compatibility semantics beyond the `datatype` floor exist yet.

**`0x25` CMD_COMP_WRITE**: atomic full-source update: `[0x25, component_name, source_string_or_{"rns": token}]`. Sources over the peer link MDU travel the upload path (§7). The frame then carries the `{"rns": token}` reference form instead of the raw string. A source write to a previously stub-only entry implements it while the signature stays unchanged. Source and signature are orthogonal.

**`0x26` CMD_COMP_SOURCE**: read a component's source from the runtime. Request: `[0x26, component_name]`. The runtime answers on the same opcode with `[0x26, component_name, source]`. The source is nil when the runtime holds none (native or hardware components). Sources over the peer link MDU ride the upload path in reverse. The runtime uploads the bytes content-addressed, and the reply carries the `{"rns": token}` reference form (§7), fetch-gated by `COMPONENT_READ`. This is the read counterpart of `0x25`, serving embedded-device source pull and project sync-back.[^ext35] Requires `COMPONENT_READ`.

**`0x27` CMD_COMP_INSTALL_REQ**: dynamic ES module injection over HTTP, npm, or RNS: `[0x27, package_uri]`. Third-party libraries MUST be compatible with EUPL-1.2. With the ecosystem component catalog (WD #26), the `package_uri` resolves through the catalog's npm, JSR, version, and hash provenance fields. A runtime-installed library therefore records the same package, version, and hash that the catalog and the client's project state carry.

**`0x28` CMD_SCHEMA_REQ**: schema body retrieval (work document #37 §6): `[0x28, [raw_digest…], bundle]`. The client requests unknown schema and catalog bodies by raw 32-byte SHA-256 digest. Only digests are used, never ids or URLs. A boolean requests closure-bundled responses (default on). Each requested digest then returns not only its own body but the bodies of its transitive `$ref` closure. This saves one mesh round trip per hop. The client batches digests to the peer MDU, one request per batch. Requires `COMPONENT_READ`.

**`0x29` CMD_SCHEMA_RES**: schema bodies: `[0x29, [[raw_digest, body | resource_hash | nil], …]]`. Each entry is one of three forms. It is the inline MsgPack document. It is an RNS resource digest for bodies over the inline cap. It is nil for "not held" when the runtime cannot serve. The inline cap is the peer link MDU when smaller than the protocol-stated `SCHEMA_INLINE_LIMIT` (4096 MsgPack wire bytes). Over the effective cap the resource form is mandatory. A runtime serving a body over the peer MDU uploads it content-addressed and answers the digest with the resource form, fetch-gated by `COMPONENT_READ` (§7). Nil is protocol-legitimate absence. A runtime without any schema table answers **all-nil rather than staying silent**, because silence never carries semantics. Bundling is capped responder-side at the protocol-stated maximum and sized by the peer MDU. The bundle grows only while the encoded reply fits one packet. Over cap, the responder returns what fits, and the client iterates. Digest verification is mandatory client-side. Every returned body is verified against the digest that requested it (bundled entries against their `$id` digest, resource-fetched bodies the same way). A mismatch is discarded and treated as absent. Closure completeness is client-checked. A fetched root is usable only when every `$ref` digest in its body, and transitively in the bundle, is present locally. Missing entries are requested before use, never assumed. With the schema layer's `schema` and `metadata` references on `0x24` details, the digest the client sees is what it requests. This is the ordinary Two-Step Cache, flowing live.

**`0x2a` CMD_SCHEMA_WRITE**: live schema authoring (work document #37 §6). The frame `[0x2a, raw_digest, body_or_ref]` writes a schema or catalog body into the runtime's table, inline or as an RNS resource hash (the same forms as `0x29`), under `COMPONENT_WRITE`. The digest rides every write. The runtime verifies an inline body against it (decode → RFC 8785 canonicalize → SHA-256, which also pins the `$id`). A resource-backed entry is verifiable when fetched. The write is content-addressed and idempotent. Two clients writing different schemas concurrently both succeed, because a CAS store is grow-only. There is nothing to merge at the body level. The only place conflict can live is the reference, which converges through signature sync. Write ordering is bodies-first. An editor saving a schema change writes the new body before re-pinning references through signature sync. Other clients therefore never observe a dangling reference. Writing a body with dangling `$ref`s is accepted (a CAS store cannot know). The closure-completeness check catches it at first use. No reply: writes are confirmed by the client's own verification on first use, the same fire-and-forget shape as `0x25`. Runtime table hygiene (reachability-based garbage collection, storage quotas) is runtime policy, not protocol.

**Tier A validation semantics.** Runtimes never load schema bodies on the data path and never run validator code. Port signatures carry the in-band `guard` (§3.1 of work document #37): the closed-vocabulary projection of the schema's cheaply-checkable assertions, checkable with comparisons alone. Packets entering over the wire (IIP inserts and `0x47` packet sends) MAY be checked against the target port's guard. Violations are diagnostic-only. They are recorded through telemetry (`0x04 ERROR` flowtrace events or LXMF `[errors]`, per local policy). They are never structurally rejected: convergence integrity outranks schema enforcement. A Node-class runtime MAY additionally opt into full validation as local policy. Nothing in the protocol assumes it, and clients never assume the runtime checked. Editors and publish pipelines run full validation (Tier B). Validator dependencies live only there.

**Component kind vocabulary.** One enum covers every surface: publish-time manifests (WD #25), loader sidecar declarations, `0x20` and `0x22` manifest entries, `0x24` details, and process listings:

- `elementary`: a code module implements the component
- `subgraph`: a graph file wired as a component
- `stub`: a declared signature with no implementation

`sig_hash` values (and `registry_hash`) are hashes of canonical bytes. The canonical *signature* serialization is sorted-key JSON over the component's kind and full port field set (absent optional port fields omitted), UTF-8 encoded. The `sig_hash` is its SHA-256 hex digest. The canonical *manifest* serialization is sorted-key JSON over `name → [sig_hash, kind]`, UTF-8 encoded. The `registry_hash` is its SHA-256 hex digest. Runtimes (for `0x22`) and clients (for `0x20`) compute it over the manifest they currently hold. The canonical serialization substrate is shared with the noflo-ui materialization work. WD #43 owns byte-stable canonical serialization, and round-trip byte-identity is a hard test requirement there. A serialization change breaking byte-stability is protocol-visible.

Stub-raised errors are classified, not string-matched. An engine-raised failure from a declared stub streams as `0x09 STUB_ERROR` (below). A command refused because its target is a stub carries the `0x09 STUB` reason code (the §5 `0x17` reason registry).[^u9]

## 7. Live streaming telemetry (0x30 to 0x3F)

Visual programming causes event storms (thousands of packets per second) that crash radio links. FBP 2.0 solves this with **streaming flowtraces**. The runtime buffers execution events into chunked, delta-encoded arrays: a unified black-box flight recorder. The 1.x explicit start, stop, reset, and dump commands are gone. Publish-subscribe subscriptions with client-requested flush intervals replace them. "Dump" is the streamable trace file format (§10).

**Frame carriage (0x33, protocol-wide).** One RNS link packet carries at most the link MDU: 431 bytes at the 500-byte protocol MTU floor. LoRa-class paths never negotiate larger. Every frame family MUST be correct at that floor. A negotiated larger MTU is an optimization, never a requirement. Every frame declares its carriage strategy:

1. **Inline by construction**: the frame is small regardless of state (control frames, acks, rejections). Encoders SHOULD assert the peer MDU. An accidental oversized inline frame then fails at construction, not at `link.send()` rejection.

2. **Client-batched**: request frames whose size scales with client state (`0x23` detail requests, `0x28` schema requests) are sent in batches, each within the peer MDU. One reply comes per batch.

3. **Resource-carried**: a runtime reply whose encoded size exceeds the peer MDU is served as a content-addressed Reticulum Resource (the `0x12` baseline precedent) and answered with `0x33 CMD_FRAME_REF` (`[0x33, rns_resource_token]`). The client fetches the bytes with `link.request(token)`. It consumes them at the carrier's arrival position, preserving request-response pairing and ordering. This applies to `0x22` manifests, `0x24` detail replies, `0x26` source replies, `0x16` plane listings, and `0x45` process listings. The token is addressing and integrity, not authorization. Every fetch re-consults the requester's capability decision, gated per the referenced command family.

4. **Upload-referenced**: client payloads that exceed the peer MDU (`0x25` sources, `0x2a` schema bodies, `0x47` packet payloads) travel a registered upload path. The bytes ride the Reticulum request body (auto-carried as a Resource). The runtime buffers them content-addressed per link (bounded, single-use). The referencing frame carries the `{"rns": token}` form instead of the raw payload. Upload is inert until a frame consumes it. The per-command capability gate applies at consumption.

5. **Chunk-split**: telemetry flushes emit `0x32` chunks within the peer MDU, splitting chronologically with per-chunk base timestamps. A single event whose own chunk would still overflow rides the `0x33` carriage.

Inline-vs-reference discrimination on `0x25`, `0x26`, `0x2a`, and `0x47` is the wire type itself. A string (or raw payload) is inline. The single-key map `{"rns": token}` is an upload reference. This is extensible to further schemes without ambiguity, because legitimate payloads never decode as that map.

**`0x30` CMD_PUBSUB_SUB**: subscribe: `[0x30, sub_id, target_type, target_id, requested_flush_interval_ms]`. The flush interval is a request. The runtime's actual flush cadence is its physical-policy decision.

**`0x32` CMD_FLOWTRACE_CHUNK**: buffered execution trace: `[0x32, sub_id, plane_id, base_timestamp_ms, [trace_events_array]]`. The plane_id attributes the whole chunk to the graph instance it was recorded on (nil for the main plane). Attribution uses compact ids, never names (the frugal-path rule).[^u32] Each flush emits as many chunks as the peer MDU requires, split chronologically. Each chunk's deltas are relative to its own `base_timestamp_ms`.

Each item in `trace_events_array` is a tuple `[time_delta_ms, event_type, payload]`. `time_delta_ms` is a `uint32` offset from the chunk's `base_timestamp_ms`.

**Clock provenance.** Timestamp fields in this protocol carry the *recording runtime's* clock. These fields are `0x32`'s `base_timestamp_ms` with its per-event deltas, the LXMF drop `timestamp` (§9), and the tracefile snapshot `timestamp_ms` (§10). The clock provenance is runtime policy. A mesh-isolated microcontroller has no RTC and no NTP. Monotonic-derived counters (for example a hybrid logical clock) are conforming. Consumers MUST NOT assume cross-runtime UTC alignment. Timestamps from different runtimes are comparable only per runtime. `uptime_ms` in `0x48` (§8) is monotonic by definition.

**DATA event payload envelope.** For `0x01 DATA` events, the payload is the positional tuple `[src, tgt, value]`. Each ref is `[node_id, port, index?]` or nil. An IIP has no source, and an unconnected outport has no target. `node_id` is the graph model's entity id within the attributed plane. It is the exact identifier the `0x14` ops use, so consumers join events against the frame-1 topology without name resolution. The envelope is the payload on every producer path, live telemetry and tracefile alike.[^u42] Bracket events keep their plain label payloads. At the protocol level `0x02` and `0x03` are the bracket and stream boundary markers. They are produced from the engine's `openBracket` and `closeBracket` IPs. The flowtrace-lineage `begingroup` and `endgroup` naming lives only in the recorder's JSON input format.[^w23] Nested subgraph instances are their own planes (see updates #33 and #42):[^u33u42] events sourced inside one are attributed to the subgraph's plane. The runtime resolves the engine's internal subgraph path through the plane registry. That path never travels the wire. The chunk's plane_id anchors the tree position through the `0x16` parent chain, so no subgraph path arrays travel per event.

**Connection framing.** `EVENT_TYPE` gains `0x0b CONNECTION_OPEN` and `0x0c CONNECTION_CLOSE`, the framing 1.x UIs animate edge activity with. Payload: `[src_node, src_port, tgt_node, tgt_port]`. For boundary streams the source is nil: `[nil, nil, tgt_node, tgt_port]`. A boundary stream has a sender outside the graph (client-driven or IIP). The events fire only for boundary connections. Internal edges connect once at wire time, and their lifecycle is not stream state. Each item's `time_delta_ms` is a `uint32` offset from the chunk's `base_timestamp_ms`.

**Process activation.** `EVENT_TYPE` gains `0x0d ACTIVATION_BEGIN` and `0x0e ACTIVATION_END` (work document #43). These events give the process-activation lifecycle that a hung network's trace must show: the last activation that never deactivated is the hung process. Payload: the positional tuple `[node_id, load]`. For `BEGIN`, the load is the node's load *after* the increment. For `END`, the load is the node's load *after* the decrement, with `0` marking the node going idle. Per node the payload walk is the previous value ± 1. Consumers therefore reconstruct the open-activation spans and their concurrency (multiple simultaneous activations on one node) from the stream alone.

**Stranded framing.** `EVENT_TYPE` gains `0x0f STRANDED` (work document #40 update #13). The event reports bracket framing buffered on an input port whose senders have all terminally disconnected. The residue can never pair with arriving data, so the moment the port's last sender disconnects is when it becomes reportable. The residue is reported, not consumed. A component may legitimately decline a closeBracket now and consume it after its other input arrives. Payload: the flat tuple `[tgt_node, tgt_port, scope|null, open_count, close_count]`. The sender side is not identified because the sender is gone.

Unified event types:

| Code   | Event         | Payload                                   |
| ------ | ------------- | ----------------------------------------- |
| `0x01` | `DATA`        | `[src, tgt, value]` envelope               |
| `0x02` | `BEGIN_BRACKET` | bracket label (stream opens)             |
| `0x03` | `END_BRACKET` | bracket label (stream closes)              |
| `0x04` | `ERROR`       | exception string                           |
| `0x05` | `CONSOLE`     | `[stream_id, log_string]`                  |
| `0x06` | `LIFECYCLE`   | transition code (uint8)                    |
| `0x07` | `VISUAL_STATE`| `[format_type, binary_pixels]`             |
| `0x08` | `BREAKPOINT_HIT` | `[breakpoint_id, node_id, port]`        |
| `0x09` | `STUB_ERROR`  | exception string                           |

Lifecycle transition codes (`0x06 LIFECYCLE` payloads):

| Code   | Transition        |
| ------ | ----------------- |
| `0x01` | Start              |
| `0x02` | Stop               |
| `0x03` | Safe-mode entered  |
| `0x04` | Failed transition  |
| `0x05` | Paused             |
| `0x06` | Resumed            |

A `FAILED` code encodes a *failed* transition. A rejected `start()` leaves the runtime an honest message to send.[^u1] UIs render the transition as errored from the code itself, without parsing exception strings. The detail travels in an accompanying `0x04 ERROR` flowtrace event, frugalized per local policy.

`0x05 PAUSED` and `0x06 RESUMED` announce run-state changes of the execution control block (§8), client-requested run control and breakpoint hits alike. Every telemetry subscriber therefore learns the state change, not only the client that caused it. `0x08 BREAKPOINT_HIT` events carry the breakpoint cause as the positional `[breakpoint_id, node_id, port]` tuple. The packet itself travels as its own `0x01 DATA` event.

A `STUB_ERROR` event is the canonical classification for errors raised by stub components (the `StubNotImplementedError` of the StubComponent contract, WD #19). The payload is the exception string, exactly as in `ERROR`. The event type itself marks the error as *unimplemented* rather than a genuine component failure, with no string-parsing convention.[^u9] Runtimes MAY additionally record it in the LXMF `[errors]` snapshot field (§9).

Visual-state format types:

| Code   | Format                          |
| ------ | ------------------------------- |
| `0x01` | FontAwesome                     |
| `0x02` | P4 Netpbm 84x84 monochrome      |
| `0x03` | P6 Netpbm 18x18 RGB             |

**Edge capacity observation.** `0x0a EDGE_CAPACITY` events sample the backpressure state. There is one event per edge per flush, with payload `[edge_id, in_flight, desired_size]`. `in_flight` is the number of admitted in-flight packets. `desired_size` is the live remaining capacity (`desiredSize()`), nil when the edge is unbounded. Sampling rides the subscription's flush cadence (the runtime's physical-policy decision). The sample's delta places it at flush time. Backpressure is normal operation, not a fault. The event lives on the data channel, never an error channel.[^u9] The consumer is the noflo-ui high-water-mark visual vocabulary (route color and age).

## 8. Execution control & debugging (0x40 to 0x4F)

The debugging surface replaces the pause and step support 1.x never had (`noflo/noflo-ui` #243 and #245). It adds the per-process execution control that #317 asked for. The control commands require the `LIFECYCLE_CTRL` capability. The read-only process listing requires `GRAPH_READ`. Run-state changes are announced on the telemetry stream as `0x06 LIFECYCLE` events (`0x05 PAUSED`, `0x06 RESUMED`). Breakpoint hits carry their cause as `0x08 BREAKPOINT_HIT` flowtrace events. There are no dedicated ack frames, consistent with the rest of the protocol. Pausing stops the processing of queued events. In-flight packets complete, and further packets keep buffering under the runtime's backpressure policy. Buffering depth is physics, not protocol.

**`0x40` CMD_RUN_CTRL**: run control: `[0x40, action, plane_id?]`. The optional plane_id starts or stops an ephemeral plane's network. The program tree stays main-only, and ephemera are not part of it.[^u28] nil addresses the main plane.

| Code   | Action                                                  |
| ------ | ------------------------------------------------------- |
| `0x01` | Pause: stop processing queued events                   |
| `0x02` | Resume                                                  |
| `0x03` | Step: process exactly one queued event, remain paused  |
| `0x04` | Start: build and start the network                     |
| `0x05` | Stop: stop the running network                         |

Stepping while paused processes one queued event and leaves the runtime paused. The step's own flowtrace events show what ran. Start and stop are the lifecycle control the `LIFECYCLE_CTRL` capability names. A start that the runtime rejects (component startup failure, graph error) surfaces as a `0x04 FAILED` lifecycle event. The detail travels in an accompanying `0x04 ERROR` event,[^u1] not as silence.

**`0x41` CMD_BREAKPOINT_SET**: set a data breakpoint: `[0x41, breakpoint_id, node_id, port]`. The runtime pauses when a packet arrives at the node. The pause applies at any triggering inport when `port` is nil, otherwise the named one. The runtime emits `PAUSED` plus a `0x08 BREAKPOINT_HIT` event. Breakpoint ids are client-chosen (non-empty string or non-negative integer) and scoped to the link. The packet itself travels as its own `0x01 DATA` event.

**`0x42` CMD_BREAKPOINT_CLEAR**: clear breakpoints: `[0x42, breakpoint_id]`. A nil id clears every breakpoint.

**`0x43` CMD_PROCESS_CTRL**: per-process execution control (#317): `[0x43, node_id, action]`.

| Code   | Action                                                                    |
| ------ | ------------------------------------------------------------------------- |
| `0x01` | Disable: the node stops activating, queued packets are kept, not dropped |
| `0x02` | Enable                                                                    |

Disabled state is runtime-side execution state, not graph state. It does not travel the CRDT op log. It is deliberately not `0x05` UI metadata, which constrained nodes drop. Clients observe disabled nodes through the process listing below.

**`0x44` CMD_PROCESS_LIST_REQ**: request the live process listing: `[0x44]`.

**`0x45` CMD_PROCESS_LIST**: the authoritative live view: `[0x45, epoch_id, { "node-1": ["math/Add", "elementary", 0x01], ... }]`. Each entry is the positional `[component, kind, state]` tuple. The component is what the node resolves to. The kind is the component's declared kind in the shared vocabulary of §6. Clients therefore never infer stub-ness by joining component names against their own registries.[^u9] The state is the node's execution state. A listing over the peer link MDU rides the `0x33` carriage (§7).

| Code   | State     |
| ------ | --------- |
| `0x01` | Enabled   |
| `0x02` | Disabled  |

The `epoch_id` is the graph epoch the listing reflects. It correlates with the CRDT sync handshake (§5). The listing requires `GRAPH_READ`, not `LIFECYCLE_CTRL`. It is introspection, and the state it reports is exactly what `0x43` controls.

**`0x46` CMD_HWM_SET**: set the runtime-global high-water mark: `[0x46, high_water_mark]`. The value is a non-negative integer (`0` synchronous, `n` up to `n` admitted in-flight packets) or nil (unbounded). It is the global default in the backpressure hierarchy. Edge metadata overrides it, and port defaults sit between. The change takes effect on the live network. There is no ack frame. Clients observe the effective per-edge outcome through `0x0a EDGE_CAPACITY` samples (§7), which reflect the hierarchy's resolution. This is runtime configuration, not graph state: it does not travel the CRDT op log.

**`0x47` CMD_PACKET_SEND**: send one packet into a running network's inport: `[0x47, plane_id, port, payload]`. The plane addresses the graph instance (nil = main). The port is an inport name: an exported port of the main plane, or an inport of an ephemeral plane's fixture. A payload over the peer link MDU travels the upload path, with the frame carrying the `{"rns": token}` reference form (§7). One command serves interactive packet injection, the remote fbp-spec runner's sequenced case inputs, and the runtime-as-remote-component pattern.[^u36] Requires `LIFECYCLE_CTRL`.

Payload fidelity. Engines declare a value model, and clients MUST respect it. A packet value, IIP `data` value, or flowtrace `DATA` value outside the runtime's declared value model (§4 `runtime_metadata` `value_model`) MUST NOT crash the runtime or corrupt network state. A command context (`0x47`) MUST be answered with `0x17` carrying `REASON.PAYLOAD_UNSUPPORTED`. A structurally-invalid IIP insert MUST be rejected the same way. Runtime-generated values are in-model by construction, so telemetry needs no gate. Example profile: a MicroFlo-class engine's value model is `bang, boolean, int, string, buffer, bracket`, with no floats, objects, or arrays. Bounded string and buffer slots are runtime policy, not value-model differences.

**`0x48` CMD_GET_STATUS**: query the current run state. Request: `[0x48]`. The runtime answers on the same opcode with `[0x48, epoch_id, run_state, uptime_ms, advertised_mask]`. The reply gives the main plane's epoch, the run state (`0x00` STOPPED, `0x01` RUNNING, `0x02` PAUSED, `0x03` FAILED), and the network's uptime in milliseconds. It also gives the runtime's full advertised capability surface. This is the `getstatus` equivalent: late subscribers and monitors ask instead of inferring from lifecycle events they never saw. Requires `GRAPH_READ`.

**`0x49` CMD_STREAM_OPEN**: open a persistent client-driven stream into a running network's inport: `[0x49, plane_id, port]`. The plane addresses the graph instance (nil = main). The port is an exported inport name. Without a stream, `0x47` delivers each packet as a self-contained single-packet stream (an IIP: connect, deliver, end of transmission). An open stream instead attaches a driver socket to the resolved inport. The port stays connected across many `0x47` packets, back pressure is respected, and the network's end predicate sees an open external sender. A `0x49` on a port that already has an open stream is rejected with `0x17` carrying `REASON.INVALID_STATE`. Requires `LIFECYCLE_CTRL`.

**`0x4A` CMD_STREAM_EOT**: signal end of transmission on a client-driven stream: `[0x4A, plane_id, port]`. The stream opened with `0x49` is closed by its sender. The runtime disconnects the port's driver socket, the boundary reaches end of transmission, and the network's drain-based closing cascade runs. In-flight outputs deliver before the network ends. The boundary owns end of transmission. This command is how a remote sender exercises it (work documents #40, #45). The stream lifecycle is observable as `0x0b CONNECTION_OPEN` and `0x0c CONNECTION_CLOSE` events (§7). A `0x4A` on a port without an open stream is rejected with `0x17` carrying `REASON.INVALID_STATE`. Requires `LIFECYCLE_CTRL`.

## 9. Offline LXMF store & forward

For asynchronous monitoring, runtimes dispatch state to the mesh through LXMF (`app_name: fbp.telemetry`). To respect Proof-of-Work limits on microcontrollers, LXMF drops MUST be event-driven (for example fault conditions) or scheduled opportunistically during peak solar-generation hours with randomized jitter. The payload is a flat array:

```
[ timestamp, uptime, is_safe_mode, [ battery, solar, ram, cpu ],
  [ visual_format, visual_bitmap ], [ errors ] ]
```

## 10. Streamable trace serialization (file format)

Flowtraces record to disk as fully self-contained, append-only recordings. UI Web Workers can then play them back seamlessly, with no external replay tool:

1. **Frame 1 (topology snapshot)**: must be the first frame:
    `[0xF0, format_ver, timestamp_ms, runtime_metadata, complete_graph_definition]`
2. **Frames 2 to N (execution stream)**: raw `0x32` CMD_FLOWTRACE_CHUNK byte arrays appended sequentially as they flush from the engine.

## 11. Out-of-band observability

For broader infrastructure monitoring, runtimes (like a Node.js daemon) SHOULD expose a separate endpoint that emits standard Influx line protocol metrics. Tools like RNMon can scrape this over isolated Reticulum links. Host-level infrastructure data stays entirely separate from the FBP canvas telemetry.

## 12. Deliberate omissions

The following 1.x capabilities are deliberately absent from this protocol, with the design reasons:

* **Multi-graph per destination**: the plane model (§5) replaces 1.x's `graph_id`-on-everything. There is one plane per graph instance, addressed by the additive `plane_id` fields. Multiple graphs per *process* are supported through multiple runtime destinations sharing one Reticulum identity.

* **Remote-subgraph packets** (1.x `runtime:packet` on subgraph exported ports): planned as a follow-on to `0x47 CMD_PACKET_SEND` (§8). The pattern is runtime-as-remote-component, where packets flow through exported ports. The plane-addressed injection and the telemetry envelope are the prerequisites.

* **`network:persist`**: superseded by CRDT convergence. The plane's state is the authority, and persistence is a host-side application concern over the converged state (the changeset-era autoSave work). There is nothing for a wire command to flash that convergence does not already make local.

* **Port schema URIs**: superseded by the schema artifact design (work document #37 §3.5). Datatype and schema handling is end-to-end JSON Schema 2020-12, addressed as `ns/name` ids pinned by SHA-256 digests over RFC 8785 canonicalization. URL-based resolution and MIME-type schemas are dead. Phase 1 ships the identity substrate, the port `schema` and `guard` fields, the manifest schemas table with its publish gate, and the pinned meta-schemas. The flat `values` and `default` port options are **not** carried on the wire. They stay publish-time manifest data, superseded on the wire by inline schemas (work document #37 §3.4, whose option retirement proper ships with phase 2).[^w37]

* **`network:error.stack`**: the `0x04 ERROR` payload is the exception string (frugalized per local policy). Stack traces are not carried.

* **`previewurl` output type**: visual output preview is UI territory, not wire protocol.

## Notes

The normative content of this specification is self-contained above. These notes point into the design history on the noflo project board for readers who want the rationale and discussion behind a rule. Nothing normative lives in them.

[^ext35]: External review round, work document #4 update #35. The `allCapabilities` and `capabilities` distinction. The `0x26` source read.

[^u1]: Work document #4, update #1. Lifecycle transition codes and the `FAILED` encoding with its accompanying `0x04 ERROR` detail event.

[^u8]: Work document #4, update #8. Modify projects to tombstone + insert at the wire level. Modify is never the semantic unit.

[^u9]: Work document #4, update #9. Stub-error classification (`0x09 STUB_ERROR`), edge-capacity telemetry, the process-list declared kinds, and the high-water-mark edge field.

[^u26]: Work document #4, update #26. The `0x11` reply names the plane and epoch so up-to-date clients learn what they are synced to.

[^u28]: Work document #4, update #28. The plane lifecycle matrix: the program tree stays main-only, ephemera are not part of it, and subgraph planes follow their component's presence in the graph.

[^u32]: Work document #4, update #32. Plane attribution and the frugal rule: compact ids per event, never names.

[^u33u42]: Work document #4, updates #33 and #42. One identifier per graph instance (subgraph planes in the plane tree), and the runtime-side subgraph plane registration with effective-plane telemetry attribution.

[^u36]: Work document #4, update #36. The runtime-as-remote-component pattern behind `0x47`.

[^u42]: Work document #4, update #42. Subgraph planes at the runtime. Effective-plane telemetry attribution. The DATA envelope on every producer path. Bracket-event vocabulary naming.

[^w23]: Work document #23. The flowtrace recorder JSON format (1.x lineage). Its `begingroup` and `endgroup` event names are input vocabulary to the tracefile projection, not wire names.

[^w37]: Work document #37 §3.4. The end-to-end schema design (JSON Schemas: ports, metadata, and forms) that supersedes the flat `values` and `default` port options.
