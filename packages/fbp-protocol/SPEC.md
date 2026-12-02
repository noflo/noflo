# FBP Protocol 2.0 — Specification

SPDX-License-Identifier: CC0-1.0

To the extent possible under law, the copyright holders of this specification
have waived all copyright and related or neighboring rights to this document
under the Creative Commons CC0 1.0 Universal public domain dedication. This
specification is a public reference: anyone may implement, copy, modify,
publish, use, and distribute it freely, for any purpose, without conditions
or attribution requirements. The reference *implementation* in this package
is licensed separately under the EUPL-1.2 (see `LICENSE`).

Status: draft, tracked as work document #4 on the noflo project board
(`rns://` rngit repository of the noflo/noflo monorepo). The wire format is
not yet frozen; items explicitly marked **open** must be decided before
freeze. Changes to this document that affect byte layouts are protocol-visible
and must land together with their implementation and AsyncAPI counterparts.

## 1. Core architecture & philosophy

FBP Protocol 2.0 is a decentralized, asynchronous runtime protocol designed
for peer-to-peer visual programming environments (like NoFlo and MicroFlo)
operating over the Reticulum Network Stack (RNS). It rejects the assumption
of high-bandwidth, always-on cloud infrastructure. Built on permacomputing
principles, it treats networking as a local, sovereign fabric governed by
hostile physical constraints (low bandwidth, intermittent power, and high
latency).

Core design principles:

- **Protocol defines shape; physics dictates policy.** Wire formats
  (MessagePack) and state synchronization are strictly standardized.
  Execution frequency, chunk limits, and transmission intervals are never
  hardcoded — they are left entirely to the runtime's local physical context
  (solar availability, battery state, link bandwidth).
- **Zero-trust identity.** Cryptographic verification is delegated entirely
  to Reticulum's built-in `link.identify()`, eliminating application-layer
  handshakes and protecting user identities from passive mesh surveillance.
- **Logless synchronization.** Supports both fully persistent server runtimes
  and SRAM-constrained microcontrollers via a unified Micro-Epoch sync model.
- **Byte-frugal framing.** All messages use flat, positional MessagePack
  (MsgPack) arrays. Keyed dictionaries (JSON-RPC style) are banned to
  preserve radio airtime.

Frame interpretation rules — how any receiver handles what it does not
know. The protocol evolves additively without version bumps, so meeting
an unrecognized code is ordinary, not exceptional, and subset runtimes
make it the common case:

- A command frame whose opcode the receiver does not recognize MUST be
  answered with `0x17` carrying `REASON.UNKNOWN_COMMAND` (or
  `REASON.MALFORMED` when the frame is not structurally decodable). The
  link MUST NOT be torn down, and the frame MUST NOT be speculatively
  decoded beyond the msgpack value boundary.
- A command known to the protocol generation but outside the receiver's
  registered surface — including a runtime→client opcode sent by a
  client — MUST be answered with `0x17` carrying `REASON.UNSUPPORTED`.
- A flowtrace event whose `event_type` the receiver does not recognize
  MUST be skipped by walking the payload's msgpack value boundary
  structurally, without interpretation. Every event payload is exactly
  one self-delimiting msgpack value, so skipping is mandatory and cheap.
- Unknown op types in `0x14` and unknown entity kinds: skip on receive
  (convergence integrity outranks interpretation); reject with `0x17`
  when the receiver is authoritative for the state.

## 2. Protocol versioning

The protocol generation is a single unsigned integer, `PROTOCOL_VERSION = 2`,
advertised in two places:

- **Announce app_data** (see §3): a client scanning announces learns
  compatibility before spending link-establishment airtime and Proof-of-Work
  on an incompatible runtime.
- **`0x02 CMD_AUTH_RESPONSE`** (see §4): the in-link truth for stale or
  cached announces.

The version integer is a protocol generation, bumped only on breaking wire
changes. Additive evolution (new event enums, new commands) does not bump it.
A runtime serves exactly its current generation; clients link only if their
own supported envelope contains the announced version. A `[min, max]`
supported-range alternative was considered and rejected: it buys smoother
rolling upgrades at the cost of extra bytes and dual-generation serving logic
in every runtime, including SRAM-constrained microcontrollers.

The protocol ships with a maintained AsyncAPI document from the first frozen
release: one channel per command code with explicit direction, payloads
described as fixed-arity positional arrays mirroring the MsgPack wire format,
per-channel capability-mask requirements, and a transport section describing
the RNS bootstrap (announce app_data schema and the `0x02` handshake), since
AsyncAPI has no native RNS binding. No wire-format change lands without its
AsyncAPI counterpart in the same change set. The document lives at
`asyncapi.json` next to the implementation, carries the same CC0-1.0
dedication as this specification, and is machine-verified against the codecs:
its test suite decodes every wire example through the real encoders and
decoders, re-encodes byte-for-byte, and checks one-to-one parity between the
channel table and the command constants.

## 3. Transport: announce app_data

Runtimes announce under a stable RNS destination aspect. The announce
app_data carries the version advertisement and connection coordinates as
flat positional MsgPack (the earlier `fbp-conn-[Base64Encoded_JSON]`
bootstrap string was rejected as contrary to the byte-frugality rule: keyed
JSON, Base64 and hex overhead):

```
app_data = msgpack([ protocol_version, destination_hash_raw16, node_name ])
```

- `protocol_version` (uint) comes first, so a scanner can reject an
  incompatible announce after decoding a single fixint.
- `destination_hash_raw16` is the raw 16-byte destination hash (no hex
  string, no JSON quoting).
- `node_name` is a MsgPack string. The whole payload stays far under the
  128-byte announce app_data limit.

The array is exactly three elements — receivers MUST reject any other
length, and the shape MUST NOT be extended: feature advertisement travels
in the `0x02` handshake's `runtime_metadata` (§4), not the announce.

The destination aspect is the discovery filter in RNS; app_data is opaque
binary. The aspect name is NOT versioned (e.g. `fbp.conn.v2` was rejected):
versioning the aspect would force re-announcing under a new name on every
major bump and fragment discovery. The aspect itself is pinned as
**`fbp.runtime`** (`ANNOUNCE_ASPECT` in the reference implementation):
named for the protocol rather than any single runtime — NoFlo, MicroFlo,
and other FBP runtimes share one discovery namespace.

## 4. Transport & identity (0x00 – 0x0F)

Connections are established over Reticulum Links, normally discovered via
the announce app_data (§3), but links may also be established from cached or
relayed destination hashes without a recent announce. Auth is handled
entirely by the transport layer (`link.identify()`); the payload carries no
secrets.

**`0x02` CMD_AUTH_RESPONSE** — unilaterally sent by the runtime immediately
after Reticulum fires the `link_established` event with a verified identity.
The runtime maps the identity against its DACAR capability plane and filters
the result through its advertised technical surface: the granted mask is
what the peer may exercise, and the advertised mask is the ceiling —
together they tell the client whether a denial is a permission issue or an
unsupported feature.[^ext35]

- Format: `[0x02, protocol_version, granted_mask, limitation_code, runtime_metadata, advertised_mask]`
- `runtime_metadata` identifies the runtime (kind, label, version) and is
  free-form: clients MUST ignore keys they do not know. Well-known keys —
  a SHOULD-registry so constrained runtimes can advertise their profile
  without new wire surface:

  | Key           | Values                        | Meaning                                            |
  | ------------- | ----------------------------- | -------------------------------------------------- |
  | `planes`      | `"main"` or `"ephemeral"`     | the plane surface the runtime serves (§5)          |
  | `value_model` | a declared profile name       | the packet value model the engine enforces (§8)    |
  | `source`      | boolean                       | whether `0x26`/`0x25` component source read/write is served |
- Types: `[uint8, uint8, uint8, uint8, map, uint8]` — `runtime_metadata` is a free-form map identifying the runtime kind (e.g. `{ type: "noflo-nodejs", label: "...", version: "..." }`), the `runtime:runtime` equivalent from 1.x.
- The `granted_mask` is what this peer may exercise; `advertised_mask` is the runtime's full technical surface.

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

## 5. CRDT graph synchronization (0x10 – 0x1F)

Graph mutation relies on CRDT-style positional operations flowing both
directions — runtime-initiated graph changes converge to connected clients
via the op log, so the 1.x limitation of runtime→UI commands being ignored
is structurally absent.

**Plane addressing.** Every command in this block carries a `plane_id` —
an identifier for the graph instance the command targets. `nil` addresses
the runtime's main graph. Client-minted ids open **ephemeral planes**:
the runtime materializes a fresh graph model on first sync/op addressed
to the id, and the plane exists until explicitly dropped with `0x15` or
the runtime restarts. Ephemeral planes are the remote fbp-spec runner's
fixture mechanism — one plane per suite, cases run inside it, dropped
after. Subgraph instances are anchored to their node id in the parent
plane and are materialized as planes at network build:[^u42] the
runtime registers them with deterministic `sg/<parent>/<node_id>` ids
(`main` standing in for the nil parent), reconciling per build so the
plane tree follows the component's presence in the built graph. The
`sg/` prefix is runtime-reserved: client-minted ephemeral ids using it
are rejected with `0x17` — the namespaces cannot collide. Their tree
position is derivable from the parent chain in the `0x16` listing;
lifecycle commands never target subgraph planes — they follow the
parent.[^u28] A drop addressed to one is
refused with `0x17`, and dropping an ephemeral plane removes its
subgraph descendants.

Constrained runtimes MAY serve the main plane only. A runtime advertising
`planes: "main"` (§4) MUST answer `0x16` with only the main plane, and
MUST answer every command addressed to a non-main plane with `0x17`
carrying `REASON.UNSUPPORTED` (or `REASON.PERMISSION_DENIED` when the
peer lacked the capability anyway). `LIFECYCLE_CTRL` with a nil plane_id
works normally.

**`0x10` CMD_CRDT_SYNC_REQ** — client requests state sync:
`[0x10, plane_id, epoch_id, { "client_a": 15 }]` (map of client → logical clock; `plane_id` nil = main).

**`0x11` CMD_CRDT_UP_TO_DATE** — epochs match; no delta transfer needed:
`[0x11, plane_id, epoch_id]`. The reply names the plane and its epoch so
an up-to-date client learns what it is synced to.[^u26]

**`0x12` CMD_CRDT_STALE_EPOCH** — forces the client to fetch a baseline
snapshot via the Reticulum Resource API:
`[0x12, plane_id, new_epoch_id, rns_resource_hash]`. The plane id names
the plane the stale epoch belongs to. For ephemeral planes the baseline
is whatever state the plane's model holds — the client built it from ops.
The `rns_resource_hash` is a sentinel (`"ephemeral"` or `"empty"`) for
planes whose state was built from ops rather than a Resource fetch —
clients that receive a sentinel hash SHOULD skip the baseline fetch and
re-sync from their own op log instead.

**`0x14` CMD_CRDT_UPDATE** — positional graph operation:
`[0x14, plane_id, client_id, logical_clock, op_type, entity_id, payload]`.
The operation's inline payload (metadata maps included) MUST encode within
the peer link MDU — bulk values travel as packets and streams, never as
graph metadata; a client proposing an oversized op is answered `0x17`.

**`0x15` CMD_PLANE_DROP** — drop an ephemeral plane:
`[0x15, plane_id]`. Stops the plane's network if one is running and discards its state
wholesale — the fbp-spec runner's one-command fixture teardown. The
main plane is not droppable: nil is rejected. Subgraph planes follow
their component's presence in the graph and are never dropped via a
lifecycle command — a drop addressed to one is answered with `0x17`,
and dropping an ephemeral plane removes its subgraph descendants with
it. The runtime acknowledges the drop by echoing the
frame to the requesting context only — other clients learn through
telemetry, but only if the plane was ever started. Requires
`LIFECYCLE_CTRL`.

**`0x16` CMD_PLANE_LIST** — list the runtime's graph planes:
request `[0x16]`; the runtime answers on the same opcode with
`[0x16, [[plane_id, kind, parent_plane, node_id, component_name, name], ...]]`.
Every running graph instance is a plane — the main graph, each subgraph
instance anchored to its node id, and client-minted ephemera. The
component name resolves the plane to its catalog definition. A listing
over the peer link MDU rides the `0x33` carriage (§7). Requires
`GRAPH_READ` — the carriage fetch is gated by the same capability.

**`0x17` CMD_OP_REJECTED** — the runtime's explicit "no":
`[0x17, rejected_cmd, plane_id, detail]`. Permission denials per plane,
Dacar-evaluation refusals, and structurally-rejected graph operations
alike. For rejected `0x14` operations the detail carries
`{ client_id, logical_clock, entity_id, reason }` (reason free-form) so
the client can revert the op in its mirror and the changeset model
holds. For every other refused command the detail carries
`{ reason: <code>, message? }` — `reason` is a code from the registry
below, `message` optional human text. Sent runtime → client whenever an
operation is refused — silence never carries semantics (the `0x21`
rationale, generalized). Always deliverable.

Reason codes — why a command could not be served. Values mirror the
`0x02` limitation codes where the semantics overlap; the registry is
additive (new codes do not bump the protocol version), and clients MUST
Treat unknown codes as `0x00 UNSPECIFIED`:

| Code   | Reason                 | Meaning                                                             |
| ------ | ---------------------- | ------------------------------------------------------------------- |
| `0x00` | `UNSPECIFIED`          | fallback — discouraged                                              |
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

Op types (`op_type`) — the mapped projection of the changeset reference
model is total: every structural entity kind of the graph model has an
insert op, removals share the tombstone, and modify projects to
tombstone + insert:

| Code   | Operation                                          | Payload                                                |
| ------ | -------------------------------------------------- | ------------------------------------------------------ |
| `0x01` | Insert node                                         | `{ component, metadata? }`                              |
| `0x02` | Insert edge                                         | `{ from, to, metadata? }` — port refs `{ node, port, index? }` |
| `0x03` | Insert IIP                                          | `{ to, data, metadata? }` (data is value-model-checked, §8) |
| `0x04` | Tombstone                                           | nil — kind resolved from the entity's registration      |
| `0x05` | UI metadata (dropped by constrained nodes)          | the metadata map; nil `entity_id` = graph-level         |
| `0x06` | Insert export                                       | `{ direction, public, internal, metadata? }`            |
| `0x07` | Insert group                                        | `{ name, nodes, metadata? }`                            |

The payload is the entity definition without its id — `entity_id` carries
it. The op taxonomy is an explicitly-mapped projection of the changeset
reference model owned by the noflo-ui materialization work (board
`rns://3ea5aad068a337670f5bb8073226adb4/public/noflo-ui`, WD #43): node,
edge, IIP, group and export add/remove/modify ops with per-op change
classes `structural`/`semantic`/`positional`. Modify is encoded as
tombstone + insert at the wire level — a wire-level encoding detail, never
the semantic unit; consumers reason in changeset ops. Node renames
likewise project at the changeset→protocol boundary: the wire carries
tombstone + insert of the renamed entity and its rewritten references, not
a rename op. The mapping table is part of the AsyncAPI release gate.
Positional/UI metadata is droppable by constrained nodes, corresponding to
the changeset engine's `positional` class that auto-resolves and never
blocks merges.

Edge-level high-water marks travel as edge metadata inside the `0x14`
payload (the `highWaterMark` field of the native graph model's edge
metadata), so inserts carry them and a change projects to tombstone +
insert per the mapping above — modify stays a wire-level encoding detail,
never the semantic unit.[^u8] The runtime-global high-water
mark is runtime configuration, not graph state, and is set with `0x46
CMD_HWM_SET` (§8).

## 6. Component registry & code management (0x20 – 0x2F)

Component registries use a **Two-Step Cache** model to avoid saturating
links with redundant port signatures: the manifest step carries only
`sig_hash` values per component; clients request details only for unknown
hashes. Source code updates strictly use atomic, full-file overwrites to
maintain deterministic runtime hashing, avoiding CRDT text resolution at the
engine level. (The CRDT-plane transport of source edits stays span-based in
noflo-ui; the projection between the two planes happens at the
changeset→protocol boundary.)

**`0x20` CMD_COMP_SYNC_REQ** — client requests registry sync:
`[0x20, local_registry_hash]`.

**`0x21` CMD_COMP_UP_TO_DATE** — the client's `local_registry_hash` matches
the runtime's; no manifest follows: `[0x21]`. Mirrors the graph block's
`0x11`: the runtime always answers a `0x20` request, with silence never
carrying semantics, so the request/response pairing stays unambiguous even
on an otherwise-quiet link.

**`0x22` CMD_COMP_MANIFEST** — registry manifest:
`[0x22, new_registry_hash, { "math/Add": ["sig_hash_1", "elementary"], ... }]`.
Each entry is the positional `[sig_hash, kind]` tuple: the manifest carries
the declared component kind (see below) and is valid with a signature and no
source — top-down design (#593) means a declared
signature-without-implementation is valid state, not an error. Clients never
infer kind from absence of source; an entry whose kind is not in the shared
vocabulary is a malformed frame. A manifest over the peer link MDU rides the
`0x33` carriage (§7): the client fetches the full frame bytes and decodes
them unchanged.

**`0x23` CMD_COMP_DETAIL_REQ** — client requests only unknown definitions:
`[0x23, ["math/Add"]]`. The client batches unknown names to the peer MDU —
one request per batch, one `0x24` reply per request — so the request and its
reply both stay within one packet regardless of catalog size.

**`0x24` CMD_COMP_DETAIL_RES** — component definitions:
`[0x24, { "math/Add": { "type": "elementary", "in": [...], "out": [...] } }]`.
Succeeds for stubs, answering from the signature. Each component object
carries its declared kind in `type` and its ports as MsgPack maps. A port map
carries the full publish-time manifest port field set (WD #25): `id` (the
manifest's `name`), `type` (datatype), plus the optional `addressable`,
`description`, `required`, and `control` (inports only) — absent optional
fields are omitted from the map to save airtime. A wire signature, a manifest
signature, and a sidecar signature are the same data. The `type` field
carries the component kind declared in the manifest; clients never infer
kind from absence of source.

Ports may additionally carry the schema layer (work document #37 §3.1):
an optional `schema` reference — a map with the compact `ns/name` `id`
(compatibility vocabulary) and/or the raw 32-byte SHA-256 digest
(integrity pin) — and an optional `guard`, the closed-vocabulary in-band
projection of the schema's cheaply-checkable assertions (`type` from the
six-primitive vocabulary, bounded scalar `enum` at ≤64 entries, inclusive
`min`/`max`, `required` key lists). The guard is checkable with
comparisons alone: a runtime never loads a schema body to apply it, and
violations are diagnostic-only — convergence integrity outranks schema
enforcement. Both fields participate in the canonical signature and
therefore in `sig_hash`: a changed schema digest re-fetches details
through the ordinary Two-Step Cache. The component object itself may
carry an optional `metadata` reference to its config catalog in the same
id+digest form (work document #37 §3.2) — the object-level schema of
what `getComponent(metadata)` reads. Phase-1 runtimes advertise
references but cannot serve bodies (`0x28`/`0x29` land in phase 2);
remote clients degrade to the `std` mappings until then, and no
compatibility semantics beyond the `datatype` floor exist yet.

**`0x25` CMD_COMP_WRITE** — atomic full-source update:
`[0x25, component_name, source_string_or_{"rns": token}]`. Sources over the
peer link MDU travel the upload path (§7); the frame carries the
`{"rns": token}` reference form instead of the raw string. A source write to a
previously stub-only entry implements it while the
signature stays unchanged — source and signature are orthogonal.

**`0x26` CMD_COMP_SOURCE** — read a component's source from the runtime:
request `[0x26, component_name]`; the runtime answers on the same opcode with
`[0x26, component_name, source]` — nil source when the runtime holds none
(native or hardware components). Sources over the peer link MDU ride the
upload path in reverse: the runtime uploads the bytes content-addressed and
the reply carries the `{"rns": token}` reference form (§7), fetch-gated by
`COMPONENT_READ`. The read counterpart of `0x25`, serving
embedded-device source pull and project sync-back.[^ext35] Requires `COMPONENT_READ`.

**`0x27` CMD_COMP_INSTALL_REQ** — dynamic ES module injection via HTTP, npm,
or RNS: `[0x27, package_uri]`. Third-party libraries MUST be compatible with
EUPL-1.2. With the ecosystem component catalog (WD #26), the `package_uri`
resolves through the catalog's npm/JSR/version/hash provenance fields, so a
runtime-installed library records the same package/version/hash the catalog
and the client's project state carry.

**`0x28` CMD_SCHEMA_REQ** — schema body retrieval (work document #37 §6):
`[0x28, [raw_digest…], bundle]`. The client requests unknown schema and
catalog bodies by raw 32-byte SHA-256 digest — digests only, never ids or
URLs — with a boolean requesting closure-bundled responses (default on):
each requested digest returns not only its own body but the bodies of its
transitive `$ref` closure, saving one mesh round trip per hop. The client
batches digests to the peer MDU, one request per batch. Requires
`COMPONENT_READ`.

**`0x29` CMD_SCHEMA_RES** — schema bodies:
`[0x29, [[raw_digest, body | resource_hash | nil], …]]`. Each entry is the
inline MsgPack document, an RNS resource digest for bodies over the inline
cap — the cap is the peer link MDU when smaller than the protocol-stated
`SCHEMA_INLINE_LIMIT` (4096 MsgPack wire bytes): over the effective cap the
resource form is mandatory, and a runtime serving a body over the peer MDU
uploads it content-addressed and answers the digest with the resource form,
fetch-gated by `COMPONENT_READ` (§7) — or nil for "not held" when it cannot
serve. Nil is protocol-legitimate absence,
and a runtime without any schema table answers **all-nil rather than
staying silent** — silence never carries semantics. Bundling is capped
responder-side at the protocol-stated maximum and sized by the peer MDU:
the bundle grows only while the encoded reply fits one packet; over cap,
the responder returns what fits and the client iterates. Digest verification is
mandatory client-side: every returned body is verified against the digest
that requested it (bundled entries against their `$id` digest, resource-fetched
bodies the same way); a
mismatch is discarded and treated as absent. Closure completeness is
client-checked — a fetched root is usable only when every `$ref` digest
in its body, and transitively in the bundle, is present locally; missing
entries are requested before use, never assumed. With the schema layer's
`schema`/`metadata` references on `0x24` details, the digest the client
sees is what it requests — the ordinary Two-Step Cache, flowing live.

**`0x2a` CMD_SCHEMA_WRITE** — live schema authoring (work document #37
§6): `[0x2a, raw_digest, body_or_ref]` writes a schema or catalog body
into the runtime's table, inline or as an RNS resource hash (the same
forms as `0x29`), under `COMPONENT_WRITE`. The digest rides every write:
the runtime verifies an inline body against it (decode → RFC 8785
canonicalize → SHA-256, which also pins the `$id`), and a resource-backed
entry is verifiable when fetched. The write is content-addressed and
idempotent — two clients writing different schemas concurrently both
succeed, because a CAS store is grow-only; there is nothing to merge at
the body level, and the only place conflict can live is the reference,
which converges through signature sync. Write ordering is bodies-first:
an editor saving a schema change writes the new body before re-pinning
references via signature sync, so other clients never observe a dangling
reference. Writing a body with dangling `$ref`s is accepted (a CAS store
cannot know); the closure-completeness check catches it at first use. No
reply: writes are confirmed by the client's own verification on first
use, the same fire-and-forget shape as `0x25`. Runtime table hygiene —
reachability-based garbage collection, storage quotas — is runtime
policy, not protocol.

**Tier A validation semantics.** Runtimes never load schema bodies on the
data path and never run validator code. Port signatures carry the
in-band `guard` (§3.1 of work document #37): the closed-vocabulary
projection of the schema's cheaply-checkable assertions, checkable with
comparisons alone. Packets entering over the wire — IIP inserts and
`0x47` packet sends — MAY be checked against the target port's guard;
violations are diagnostic-only, recorded via telemetry (`0x04 ERROR`
flowtrace events or LXMF `[errors]`, per local policy), and never
structurally rejected: convergence integrity outranks schema
enforcement. A Node-class runtime MAY additionally opt into full
validation as local policy; nothing in the protocol assumes it, and
clients never assume the runtime checked. Editors and publish pipelines
run full validation (Tier B) — validator dependencies live only there.

**Component kind vocabulary.** One enum on every surface — publish-time
manifests (WD #25), loader sidecar declarations, `0x20`/`0x22` manifest
entries, `0x24` details, and process listings:

- `elementary` — a code module implements the component
- `subgraph` — a graph file wired as a component
- `stub` — a declared signature with no implementation

`sig_hash` values (and `registry_hash`) are hashes of canonical bytes.
The canonical *signature* serialization is sorted-key JSON over the
component's kind and full port field set (absent optional port fields
omitted), UTF-8 encoded; the `sig_hash` is its SHA-256 hex digest. The
canonical *manifest* serialization is sorted-key JSON over
`name → [sig_hash, kind]`, UTF-8 encoded; the `registry_hash` is its
SHA-256 hex digest, computed by runtimes (for `0x22`) and clients (for
`0x20`) over the manifest they currently hold. The canonical serialization
substrate is shared with the noflo-ui materialization
work (WD #43 owns byte-stable canonical serialization; round-trip
byte-identity is a hard test requirement there). A serialization change
breaking byte-stability is protocol-visible.

Stub-raised errors are classified, not string-matched: an engine-raised
failure from a declared stub streams as `0x09 STUB_ERROR` (below), and a
command refused because its target is a stub carries the `0x09 STUB`
reason code (§5's `0x17` reason registry).[^u9]

## 7. Live streaming telemetry (0x30 – 0x3F)

Visual programming causes event storms (thousands of packets per second)
that crash radio links. FBP 2.0 solves this using **streaming flowtraces**:
buffering execution events into chunked, delta-encoded arrays — a unified
black-box flight recorder. Explicit start/stop/reset/dump commands of 1.x
are replaced by pub/sub subscriptions with client-requested flush intervals;
"dump" is the streamable trace file format (§10).

**Frame carriage (0x33, protocol-wide).** One RNS link packet carries at
most the link MDU — 431 bytes at the 500-byte protocol MTU floor, and
LoRa-class paths never negotiate larger, so every frame family MUST be
correct at that floor; a negotiated larger MTU is an optimization, never a
requirement. Every frame declares its carriage strategy:

1. **Inline by construction** — the frame is small regardless of state
   (control frames, acks, rejections). Encoders SHOULD assert the peer MDU
   so an accidental oversized inline frame fails at construction, not at
   `link.send()` rejection.
2. **Client-batched** — request frames whose size scales with client state
   (`0x23` detail requests, `0x28` schema requests) are sent in batches,
   each within the peer MDU; one reply per batch.
3. **Resource-carried** — a runtime reply whose encoded size exceeds the
   peer MDU is served as a content-addressed Reticulum Resource (the `0x12`
   baseline precedent) and answered with `0x33 CMD_FRAME_REF`
   (`[0x33, rns_resource_token]`); the client fetches the bytes with
   `link.request(token)` and consumes them at the carrier's arrival
   position, preserving request/response pairing and ordering. Applies to
   `0x22` manifests, `0x24` detail replies, `0x26` source replies, `0x16`
   plane listings, and `0x45` process listings. The token is addressing and
   integrity, not authorization: every fetch re-consults the requester's
   capability decision, gated per the referenced command family.
4. **Upload-referenced** — client payloads that exceed the peer MDU
   (`0x25` sources, `0x2a` schema bodies, `0x47` packet payloads) travel a
   registered upload path: the bytes ride the Reticulum request body
   (auto-carried as a Resource), the runtime buffers them content-addressed
   per link (bounded, single-use), and the referencing frame carries the
   `{"rns": token}` form instead of the raw payload. Upload is inert until
   a frame consumes it; the per-command capability gate applies at
   consumption.
5. **Chunk-split** — telemetry flushes emit `0x32` chunks within the peer
   MDU, splitting chronologically with per-chunk base timestamps; a
   single event whose own chunk would still overflow rides the `0x33`
   carriage.

Inline-vs-reference discrimination on `0x25`/`0x26`/`0x2a`/`0x47` is the
wire type itself: a string (or raw payload) is inline, the single-key map
`{"rns": token}` is an upload reference — extensible to further schemes
without ambiguity, since legitimate payloads never decode as that map.

**`0x30` CMD_PUBSUB_SUB** — subscribe:
`[0x30, sub_id, target_type, target_id, requested_flush_interval_ms]`. The
flush interval is a request; the runtime's actual flush cadence is its
physical-policy decision.

**`0x32` CMD_FLOWTRACE_CHUNK** — buffered execution trace:
`[0x32, sub_id, plane_id, base_timestamp_ms, [trace_events_array]]` — the
plane_id attributes the whole chunk to the graph instance it was recorded
on; nil for the main plane. Attribution uses compact ids, never
names — the frugal-path rule.[^u32] Each flush emits as many chunks as the
peer MDU requires, split chronologically; each chunk's deltas are relative
to its own `base_timestamp_ms`.

Each item in `trace_events_array` is a tuple
`[time_delta_ms, event_type, payload]`, where `time_delta_ms` is a `uint32`

**Clock provenance.** Timestamp fields in this protocol — `0x32`'s
`base_timestamp_ms` with its per-event deltas, the LXMF drop `timestamp`
(§9), and the tracefile snapshot `timestamp_ms` (§10) — carry the
*recording runtime's* clock, and its provenance is runtime policy. A
mesh-isolated microcontroller has no RTC and no NTP; monotonic-derived
counters (for example a hybrid logical clock) are conforming. Consumers
MUST NOT assume cross-runtime UTC alignment: timestamps from different
runtimes are comparable only per runtime. `uptime_ms` in `0x48` (§8) is
monotonic by definition.

**DATA event payload envelope.** For `0x01 DATA` events, the payload is
the positional tuple `[src, tgt, value]` — where each ref is
`[node_id, port, index?]` or nil (an IIP has no source; an unconnected
outport has no target). `node_id` is the graph model's entity id within
the attributed plane — the exact identifier the `0x14` ops use, so
consumers join events against the frame-1 topology without name
resolution. The envelope is the payload on every producer path — live
telemetry and tracefile alike.[^u42] Bracket events keep their
plain label payloads — at the protocol level `0x02`/`0x03` are the
bracket/stream boundary markers, produced from the engine's
`openBracket`/`closeBracket` IPs (the flowtrace-lineage
`begingroup`/`endgroup` naming lives only in the recorder's JSON input
format).[^w23] Nested subgraph instances are their own planes
(see updates #33/#42):[^u33u42] events sourced inside one are attributed to the
subgraph's plane — the runtime resolves the engine's internal subgraph
path through the plane registry, and that path never travels the wire.
The chunk's plane_id anchors the tree position through the `0x16`
parent chain, so no subgraph path arrays travel per event.

**Connection framing.** `EVENT_TYPE` gains `0x0b CONNECTION_OPEN` and
`0x0c CONNECTION_CLOSE` — the framing 1.x UIs animate edge activity with. Payload: `[src_node, src_port, tgt_node, tgt_port]`. For boundary streams — a sender outside the graph, client-driven or IIP — the source is nil: `[nil, nil, tgt_node, tgt_port]`. The events fire only for boundary connections; internal edges connect once at wire time and their lifecycle is not stream state.
Each item's `time_delta_ms` is a `uint32` offset from the chunk's
`base_timestamp_ms`.

**Process activation.** `EVENT_TYPE` gains `0x0d ACTIVATION_BEGIN` and `0x0e ACTIVATION_END` (work document #43) — the process-activation lifecycle a hung network's trace must show: the last activation that never deactivated is the hung process. Payload: the positional tuple `[node_id, load]` — for `BEGIN`, the node's load *after* the increment; for `END`, the load *after* the decrement, `0` marking the node going idle. Per node the payload walk is the previous value ± 1, so consumers reconstruct the open-activation spans and their concurrency (multiple simultaneous activations on one node) from the stream alone.

**Stranded framing.** `EVENT_TYPE` gains `0x0f STRANDED` (work document #40 update #13) — bracket framing buffered on an input port whose senders have all terminally disconnected: the residue can never pair with arriving data, so the moment the port's last sender disconnects is when it becomes reportable. The residue is reported, not consumed — a component may legitimately decline a closeBracket now and consume it after its other input arrives. Payload: the flat tuple `[tgt_node, tgt_port, scope|null, open_count, close_count]`; the sender side is not identified because the sender is gone.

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

A `FAILED` code encodes a *failed* transition — a rejected `start()` leaves
the runtime an honest message to send.[^u1] UIs render the
transition as errored from the code itself, without parsing exception
strings; the detail travels in an accompanying `0x04 ERROR` flowtrace event,
frugalized per local policy.

`0x05 PAUSED` and `0x06 RESUMED` announce run-state changes of the execution
control block (§8) — client-requested run control and breakpoint hits alike
— so every telemetry subscriber learns the state change, not only the client
that caused it. `0x08 BREAKPOINT_HIT` events carry the breakpoint cause as
the positional `[breakpoint_id, node_id, port]` tuple; the packet itself
travels as its own `0x01 DATA` event.

A `STUB_ERROR` event is the canonical classification for errors raised by
stub components — the `StubNotImplementedError` of the StubComponent
contract (WD #19): the payload is the exception string, exactly as in
`ERROR`, but the event type itself marks the error as *unimplemented*
rather than a genuine component failure, with no string-parsing convention.[^u9]
Runtimes MAY additionally record it in the LXMF
`[errors]` snapshot field (§9).

Visual-state format types:

| Code   | Format                          |
| ------ | ------------------------------- |
| `0x01` | FontAwesome                     |
| `0x02` | P4 Netpbm 84x84 monochrome      |
| `0x03` | P6 Netpbm 18x18 RGB             |

**Edge capacity observation** — `0x0a EDGE_CAPACITY` events sample the
backpressure state: one event per edge per flush, payload
`[edge_id, in_flight, desired_size]`, where `in_flight` is the number of
admitted in-flight packets and `desired_size` is the live remaining capacity
(`desiredSize()`), nil when the edge is unbounded. Sampling rides the
subscription's flush cadence — the runtime's physical-policy decision — and
the sample's delta places it at flush time. Backpressure is normal
operation, not a fault: the event lives on the data channel, never an error
channel.[^u9] The consumer is the noflo-ui high-water-mark
visual vocabulary (route color/age).

## 8. Execution control & debugging (0x40 – 0x4F)

The debugging surface replaces the pause/step support 1.x never had
(noflo/noflo-ui #243/#245) and adds the per-process execution control #317
asked for. The control commands require the `LIFECYCLE_CTRL` capability; the
read-only process listing requires `GRAPH_READ`. Run-state changes are
announced on the telemetry stream as `0x06 LIFECYCLE`
events (`0x05 PAUSED`, `0x06 RESUMED`); breakpoint hits carry their cause
as `0x08 BREAKPOINT_HIT` flowtrace events. There are no dedicated ack
frames, consistent with the rest of the protocol. Pausing stops the
processing of queued events — in-flight packets complete and further
packets keep buffering under the runtime's backpressure policy; buffering
depth is physics, not protocol.

**`0x40` CMD_RUN_CTRL** — run control: `[0x40, action, plane_id?]`. The
optional plane_id starts/stops an ephemeral plane's network — the program
tree stays main-only, ephemera are not part of it;[^u28] nil addresses the main plane.

| Code   | Action                                                  |
| ------ | ------------------------------------------------------- |
| `0x01` | Pause — stop processing queued events                   |
| `0x02` | Resume                                                  |
| `0x03` | Step — process exactly one queued event, remain paused  |
| `0x04` | Start — build and start the network                     |
| `0x05` | Stop — stop the running network                         |

Stepping while paused processes one queued event and leaves the runtime
paused; the step's own flowtrace events show what ran. Start and stop are
the lifecycle control the `LIFECYCLE_CTRL` capability names: a start that
the runtime rejects (component startup failure, graph error) surfaces as a
`0x04 FAILED` lifecycle event with the detail in an accompanying `0x04
ERROR` event,[^u1] not as silence.
**`0x41` CMD_BREAKPOINT_SET** — set a data breakpoint:
`[0x41, breakpoint_id, node_id, port]`. The runtime pauses when a packet
arrives at the node — at any triggering inport when `port` is nil,
otherwise the named one — and emits `PAUSED` plus a `0x08 BREAKPOINT_HIT`
event. Breakpoint ids are client-chosen (non-empty string or non-negative
integer) and scoped to the link. The packet itself travels as its own
`0x01 DATA` event.

**`0x42` CMD_BREAKPOINT_CLEAR** — clear breakpoints:
`[0x42, breakpoint_id]`. A nil id clears every breakpoint.

**`0x43` CMD_PROCESS_CTRL** — per-process execution control (#317):
`[0x43, node_id, action]`.

| Code   | Action                                                                    |
| ------ | ------------------------------------------------------------------------- |
| `0x01` | Disable — the node stops activating; queued packets are kept, not dropped |
| `0x02` | Enable                                                                    |

Disabled state is runtime-side execution state, not graph state: it does
not travel the CRDT op log, and it is deliberately not `0x05` UI metadata,
which constrained nodes drop. Clients observe disabled nodes through the
process listing below.

**`0x44` CMD_PROCESS_LIST_REQ** — request the live process listing: `[0x44]`.

**`0x45` CMD_PROCESS_LIST** — the authoritative live view:
`[0x45, epoch_id, { "node-1": ["math/Add", "elementary", 0x01], ... }]`.
Each entry is the positional `[component, kind, state]` tuple: the component
the node resolves to, that component's declared kind — the shared vocabulary
of §6, so clients never infer stub-ness by joining component names against
their own registries[^u9] — and the node's execution state. A listing over
the peer link MDU rides the `0x33` carriage (§7).

| Code   | State     |
| ------ | --------- |
| `0x01` | Enabled   |
| `0x02` | Disabled  |

The `epoch_id` is the graph epoch the listing reflects, correlating with the
CRDT sync handshake (§5). The listing requires `GRAPH_READ`, not
`LIFECYCLE_CTRL`: it is introspection, and the state it reports is exactly
what `0x43` controls.

**`0x46` CMD_HWM_SET** — set the runtime-global high-water mark:
`[0x46, high_water_mark]`. The value is a non-negative integer (`0`
synchronous, `n` up to `n` admitted in-flight packets) or nil (unbounded).
It is the global default in the backpressure hierarchy — edge metadata
overrides it, port defaults sit between. The change takes effect on the
live network; there is no ack frame, and clients observe the effective
per-edge outcome through `0x0a EDGE_CAPACITY` samples (§7), which reflect
the hierarchy's resolution. Runtime configuration, not graph state: it does
not travel the CRDT op log.

**`0x47` CMD_PACKET_SEND** — send one packet into a running network's
inport: `[0x47, plane_id, port, payload]`. The plane addresses the graph
instance (nil = main); the port is an inport name — an exported port of
the main plane, or an inport of an ephemeral plane's fixture. A payload
over the peer link MDU travels the upload path, the frame carrying the
`{"rns": token}` reference form (§7). One command
serves interactive packet injection, the remote fbp-spec runner's
sequenced case inputs, and the runtime-as-remote-component pattern.[^u36]
Requires `LIFECYCLE_CTRL`.

Payload fidelity — engines declare a value model, and clients MUST
respect it. A packet value, IIP `data` value, or flowtrace `DATA` value
outside the runtime's declared value model (§4 `runtime_metadata`
`value_model`) MUST NOT crash the runtime or corrupt network state: a
command context (`0x47`) MUST be answered with `0x17` carrying
`REASON.PAYLOAD_UNSUPPORTED`, and a structurally-invalid IIP insert MUST
be rejected the same way. Runtime-generated values are in-model by
construction, so telemetry needs no gate. Example profile: a
MicroFlo-class engine's value model is `bang, boolean, int, string,
buffer, bracket` — no floats, objects, or arrays. Bounded string and
buffer slots are runtime policy, not value-model differences.

**`0x48` CMD_GET_STATUS** — query the current run state: request
`[0x48]`; the runtime answers on the same opcode with
`[0x48, epoch_id, run_state, uptime_ms, advertised_mask]` — the main
plane's epoch, the run state (`0x00` STOPPED, `0x01` RUNNING, `0x02`
PAUSED, `0x03` FAILED), the network's uptime in milliseconds, and the
runtime's full advertised capability surface. The `getstatus` equivalent
— late subscribers and monitors ask instead of inferring from lifecycle
events they never saw. Requires `GRAPH_READ`.

**`0x49` CMD_STREAM_OPEN** — open a persistent client-driven stream into
a running network's inport: `[0x49, plane_id, port]`. The plane addresses
the graph instance (nil = main); the port is an exported inport name.
Where `0x47` without a stream delivers each packet as a self-contained
single-packet stream (an IIP: connect, deliver, end of transmission), an
open stream attaches a driver socket to the resolved inport: the port
stays connected across many `0x47` packets, back pressure is respected,
and the network's end predicate sees an open external sender. A `0x49`
on a port that already has an open stream is rejected with `0x17`
carrying `REASON.INVALID_STATE`. Requires `LIFECYCLE_CTRL`.

**`0x4A` CMD_STREAM_EOT** — signal end of transmission on a
client-driven stream: `[0x4A, plane_id, port]`. The stream opened with
`0x49` is closed by its sender: the runtime disconnects the port's
driver socket, the boundary reaches end of transmission, and the
network's drain-based closing cascade runs — in-flight outputs deliver
before the network ends. The boundary owns end of transmission; this
command is how a remote sender exercises it (work documents #40, #45).
The stream lifecycle is observable as `0x0b CONNECTION_OPEN` and `0x0c
CONNECTION_CLOSE` events (§7). A `0x4A` on a port without an open
stream is rejected with `0x17` carrying `REASON.INVALID_STATE`.
Requires `LIFECYCLE_CTRL`.

## 9. Offline LXMF store & forward

For asynchronous monitoring, runtimes dispatch state to the mesh via LXMF
(`app_name: fbp.telemetry`). To respect Proof-of-Work limits on
microcontrollers, LXMF drops MUST be event-driven (e.g. fault conditions) or
scheduled opportunistically during peak solar-generation hours with
randomized jitter. The payload is a flat array:

```
[ timestamp, uptime, is_safe_mode, [ battery, solar, ram, cpu ],
  [ visual_format, visual_bitmap ], [ errors ] ]
```

## 10. Streamable trace serialization (file format)

Flowtraces record to disk as fully self-contained, append-only recordings,
enabling seamless playback in UI Web Workers (no external replay tool):

1. **Frame 1 (topology snapshot)** — must be the first frame:
    `[0xF0, format_ver, timestamp_ms, runtime_metadata, complete_graph_definition]`
2. **Frames 2..N (execution stream)** — raw `0x32` CMD_FLOWTRACE_CHUNK byte
    arrays appended sequentially as they flush from the engine.

## 11. Out-of-band observability

For broader infrastructure monitoring, runtimes (like a Node.js daemon)
SHOULD expose a separate endpoint emitting standard Influx line protocol
metrics. Tools like RNMon can scrape this over isolated Reticulum links,
keeping host-level infrastructure data entirely separate from the FBP canvas
telemetry.

## 12. Deliberate omissions

The following 1.x capabilities are deliberately absent from this protocol,
with the design reasons:

* **Multi-graph per destination** — the plane model (§5) replaces 1.x's
  `graph_id`-on-everything: one plane per graph instance, addressed by the
  additive `plane_id` fields. Multiple graphs per *process* are supported
  through multiple runtime destinations sharing one Reticulum identity.
* **Remote-subgraph packets** (1.x `runtime:packet` on subgraph exported
  ports) — planned as a follow-on to `0x47 CMD_PACKET_SEND` (§8): the
  runtime-as-remote-component pattern where packets flow through exported
  ports. The plane-addressed injection and the telemetry envelope are the
  prerequisites.
* **`network:persist`** — superseded by CRDT convergence: the plane's state
  is the authority, and persistence is a host-side application concern over
  the converged state (the changeset-era autoSave work). There is nothing
  for a wire command to flash that convergence does not already make local.
* **Port schema URIs** — superseded by the schema artifact design (work
  document #37 §3.5): datatype/schema handling is end-to-end JSON Schema
  2020-12, addressed as `ns/name` ids pinned by SHA-256 digests over RFC
  8785 canonicalization; URL-based resolution and MIME-type schemas are
  dead. Phase 1 ships the identity substrate, the port `schema`/`guard`
  fields, the manifest schemas table with its publish gate, and the
  pinned meta-schemas. The flat `values`/`default` port options are
  **not** carried on the wire: they stay publish-time manifest data,
  superseded on the wire by inline schemas (work document #37 §3.4 — the
  option retirement proper ships with phase 2).[^w37]
* **`network:error.stack`** — the `0x04 ERROR` payload is the exception
  string (frugalized per local policy); stack traces are not carried.
* **`previewurl` output type** — visual output preview is UI territory,
  not wire protocol.

## Notes

The normative content of this specification is self-contained above. These
notes point into the design history on the noflo project board for readers
who want the rationale and discussion behind a rule; nothing normative
lives in them.

[^ext35]: External review round, work document #4 update #35 — the
  `allCapabilities` vs `capabilities` distinction; the `0x26` source read.

[^u1]: Work document #4, update #1 — lifecycle transition codes and the
  `FAILED` encoding with its accompanying `0x04 ERROR` detail event.

[^u8]: Work document #4, update #8 — modify projects to tombstone + insert
  at the wire level; modify is never the semantic unit.

[^u9]: Work document #4, update #9 — stub-error classification
  (`0x09 STUB_ERROR`), edge-capacity telemetry, the process-list declared
  kinds, and the high-water-mark edge field.

[^u26]: Work document #4, update #26 — the `0x11` reply names the plane and
  epoch so up-to-date clients learn what they are synced to.

[^u28]: Work document #4, update #28 — the plane lifecycle matrix: the
  program tree stays main-only; ephemera are not part of it; subgraph
  planes follow their component's presence in the graph.

[^u32]: Work document #4, update #32 — plane attribution and the frugal
  rule: compact ids per event, never names.

[^u33u42]: Work document #4, updates #33 and #42 — one identifier per
  graph instance (subgraph planes in the plane tree), and the runtime-side
  subgraph plane registration with effective-plane telemetry attribution.

[^u36]: Work document #4, update #36 — the runtime-as-remote-component
  pattern behind `0x47`.

[^u42]: Work document #4, update #42 — subgraph planes at the runtime;
  effective-plane telemetry attribution; the DATA envelope on every
  producer path; bracket-event vocabulary naming.

[^w23]: Work document #23 — the flowtrace recorder JSON format (1.x
  lineage); its `begingroup`/`endgroup` event names are input vocabulary to
  the tracefile projection, not wire names.

[^w37]: Work document #37 §3.4 — the end-to-end schema design (JSON
  Schemas: ports, metadata, and forms) that supersedes the flat
  `values`/`default` port options.
