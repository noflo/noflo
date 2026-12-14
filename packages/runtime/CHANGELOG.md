# Changelog

## [Unreleased]

## [2.0.0-alpha.17] - 2026-12-14
### Fixed
- **Plane isolation for `TOMBSTONE` and `UI_METADATA` ops** (work document #59 finding 1): `GraphProtocol.applyOp` bound `graph = target ?? this.graph` but the tombstone and metadata branches hardcoded `this.graph`, so a client `0x14` op addressed to an ephemeral plane deleted nodes/edges/IIPs/exports/groups of — or wrote metadata onto — the live main graph and rebroadcast the corrupted mutation. The target graph is now passed through `#tombstone(graph, entityId)` and `#applyMetadata(graph, entityId, payload)`, and the `INSERT_IIP` guard lookup reads the target graph too
- **Carried sends are capability-gated** (work document #59 finding 2): `RuntimeServer.sendCarried` checked no capability when a frame fit the peer MDU (or no carriage was wired) — the gate only existed on the carriage fetch side, so a peer whose grant was revoked mid-link kept receiving carried frames on the fits-the-MDU path. The context's granted mask is now checked at the entry of `sendCarried`; an uncovered frame is suppressed with a `notpermitted` event
- **Telemetry subscriptions are keyed per link context** (work document #59 finding 3): the store was one flat `Map` keyed by the client-chosen `sub_id` alone, so any second peer subscribing with an existing id (including the shipped client default `noflo-client-telemetry`) silently replaced the victim's subscription — the victim was cut off, the attacker received the stream, and the victim's armed flush timer leaked. Subscriptions now live in a per-context map (`TelemetryProtocol#byContext`), a re-subscription replaces within its own context and cancels the replaced timer, and `dropContext` adapts
- **Telemetry delivery stops on capability revocation** (work document #59 finding 2): a subscription held by a peer whose `TELEMETRY_READ` grant was revoked mid-link kept receiving flowtrace chunks indefinitely — `#flush` never re-checked the grant and `refreshAuthorizations` never evicted subscriptions. The server now announces `capabilitychange` (`{ context, mask }`) from `authorize`/`refreshAuthorizations`, the telemetry protocol evicts a context's subscriptions when the mask loses `TELEMETRY_READ`, and `#flush` re-checks `grantedFor` as the safety net, evicting dead subscriptions on sight
- **Client-stream drivers are released when their link closes** (work document #59 finding 6): `ExecutionProtocol` kept a driver socket per plane-and-port until `0x4a CMD_STREAM_EOT`, so a peer that opened a stream and disconnected left the boundary connected forever — the network could never end, later `0x47` packets from other peers flowed into the dead stream, and the port stayed reserved. Drivers now record their owning link context and `ExecutionProtocol#dropContext(context)` disconnects them; the `bindReticulum` link-close wiring calls it
- **Uploads are capped per item at the frame intake size** (work document #59 finding 7): the per-link upload budget kept one oversized item without limit, and consuming frames `MsgPack.decode`d the bytes with no size check — bypassing the 1 MiB `maxFrameSize` that bounds inline intake. A push larger than `maxFrameSize` is now suppressed at upload time, and `bindReticulum` forwards `maxUploadBytes` so applications can tune the per-link budget
- **Broadcast fan-outs deny fully-revoked contexts by default** (work document #59 finding 8): `RuntimeServer.canReceive` treated every outbound opcode without an entry in the outbound capability map as deliverable to any link, including those with a granted mask of zero — a future broadcast added without a map entry would have leaked operation streams to denied peers. Opcodes without a declared requirement are now deliverable only to contexts that hold a grant at all

## [2.0.0-alpha.16] - 2026-12-02
### Added
- **Oversized-frame carriage** (work document #57): `RuntimeServer` gains the carriage seam — `sendCarried(bytes, context, capability)` sends a frame inline when it fits the peer link MDU and otherwise serves the bytes content-addressed and sends the small `0x33` carrier; `ReticulumBinding` wires the seam and generalizes `serveResource(bytes, { capability })` beyond the `0x12` baseline (fetch-gated per command family instead of hard-coded `GRAPH_READ`). Over-MDU manifests, detail replies, plane listings, process listings, and source reads now ride the carriage on constrained links
- The upload path (`noflo/upload`): over-MDU client payloads (`0x25` sources, `0x2a` schema bodies, `0x47` packet payloads) ride the Reticulum request body, buffer content-addressed per link (bounded, single-use), and the referencing frame carries the `{"rns": token}` form; `RuntimeServer#resolveUpload` resolves tokens at consumption with the per-command capability gate unchanged. Link close drops the link's buffered uploads
- Telemetry flushes split into MDU-sized `0x32` chunks (chronological, per-chunk base timestamps) — previously one flush could emit a chunk of up to 4096 buffered events, dozens of packets over the floor
- Schema `0x29` bundling sizes by the peer MDU (requested digests always answer; bundled closure entries join only while the frame fits) and serves over-MDU bodies as resource-form entries

## [2.0.0-alpha.15] - 2026-11-30
### Fixed
- Exported outports with no attached edge are now observed at the graph boundary: `NetworkHost` attaches a boundary socket to each unattached outport export when it builds a network, so a boundary emission surfaces as a `0x01 DATA` flowtrace event with a nil target (the SPEC §7 envelope case) instead of vanishing by the engine's unattached-send contract. Ports that already feed an internal edge keep their engine semantics untouched — their packets were already observable through the edge, and a second socket would engage the fan-out contract. This is what makes case outputs observable by telemetry subscribers, the remote fbp-spec runner's output path (work document #56), and it matches the 1.x runtimes' consumer-attached semantics
### Removed
- `SchemaTable.loadPackage(pkgDir)`: the filesystem half of schema package loading moved to `@noflo/nodejs` as `loadSchemaPackage(table, pkgDir)`, leaving the runtime core's sources free of Node builtins so `@noflo/runtime` loads in browsers as plain ESM under the no-build contract (work document #18) — persistence was already runtime policy, and reading package directories is the host's business. Hosts read manifests and bodies themselves and hand each body to the new isomorphic `SchemaTable.addPackageSchema(id, digest, body)`, which keeps the digest-pin verification (a mismatch fails loudly) and files the entry into the package-loaded section, outside the project-write budget. `@noflo/runtime` is now guarded by `check:browser` like the other browser-reachable packages

## [2.0.0-alpha.14] - 2026-11-24
### Changed
- The `@reticulum/*` dependencies were bumped to reticulum-js 0.10.0 (`core`, `lxmf`, `node`) and `@reticulum/dacar` 1.7.0, adopting RNS 1.6.1 parity: announce and path-request stamps are emitted by default, and link MTU discovery upgrades links above 500 bytes over interfaces that can carry larger frames. Test transports opt out of stamp emission (a value-25.0 announce stamp mines for ~90 s per process); production keeps the protocol defaults
### Fixed
- Telemetry subscription buffers are bounded (`TelemetryProtocol({ maxBufferedEvents })`, default 4096): a subscriber holding a long flush interval could previously accumulate unbounded memory on a busy network. Events past the budget are dropped and the drop is reported at the next flush as a synthetic `0x04 ERROR` flowtrace event
- The runtime core bounds inbound frame intake: `RuntimeServer({ maxFrameSize })` (default 1 MiB) refuses oversized frames with `0x17 REASON.MALFORMED` without decoding. The Reticulum path was already bounded by the link MTU; this closes the transport-neutral case where an embedder feeds `handleFrame` from a larger transport
- The project-authored schema store (`0x2a CMD_SCHEMA_WRITE`) has an entry budget (1024, configurable via `SchemaTable({ maxProjectEntries })`): the grow-only store previously accepted unbounded entries from a COMPONENT_WRITE peer. Writes past the budget answer `0x17 REASON.LINK_SATURATED`, digest mismatches answer `0x17 REASON.PAYLOAD_UNSUPPORTED` — a rejected write is now answered on the wire instead of surfacing only as an `error` event
- `main` joins `sg/` as a reserved plane id: the main plane is addressed by nil, and a client-minted ephemeral named `main` would collide with it in the subgraph id chain (`sg/main/…`) and the execution protocol's per-plane stream keys. Minting ops and syncs for it answer `0x17 REASON.UNSUPPORTED`
- `0x47 CMD_PACKET_SEND` without an open client stream is now a transient boundary send (`Network#sendBoundaryPacket`): the packet rides a temporary socket and reaches its target, but no longer inserts an IIP into the graph. The previous path made every injected packet graph state — broadcast to all clients as an `INSERT_IIP` op, dirtying the epoch, and growing the graph without bound on runtimes used as remote subgraphs
- The dispatch requirement map is now the allowlist: a command code with no capability entry is denied with a `notpermitted` event instead of dispatching unchecked
- Ephemeral plane epochs are derived with SHA-256 over the canonical serialization, the same content addressing as the main plane: the previous 31-bit string hash could collide two different plane states onto one epoch id, and the runtime would answer `0x11 UP_TO_DATE` to a diverged client
- `RuntimeServer.refreshAuthorizations()`: re-resolves every authorized context's capability mask through the authorization plane and re-sends the `0x02` auth response. A per-context mask is a cache of the policy's decision — a DACAR revocation now bites established links when the application refreshes its plane, instead of only the next link. `noflo-nodejs` calls it after a `SIGHUP` Dacar reload
- Materializing an ephemeral plane is a write-side effect and now requires `GRAPH_EDIT` on the requesting context: a `0x10 CMD_CRDT_SYNC_REQ` naming a fresh plane id from a context holding only the command's `GRAPH_READ` is refused with `0x17 REASON.PERMISSION_DENIED`, instead of allocating an unbounded plane per minted id from a read-only peer. Handshakes on planes that already exist stay read-only. `getPlane` no longer materializes as a side effect of a lookup

## [2.0.0-alpha.13] - 2026-10-19

## [2.0.0-alpha.12] - 2026-10-19
### Added
- The `RuntimeCatalog.writeSource` hook contract documents the `0x25` signature-declaration payload convention (work document #19): the payload may be the on-disk sidecar shape noflo-ui materializes, classified by the catalog — docs only, no code change

## [2.0.0-alpha.11] - 2026-10-18

## [2.0.0-alpha.10] - 2026-10-17

## [2.0.0-alpha.9] - 2026-10-17
### Added
- Client-driven streams (work documents #40, #45): `0x49 CMD_STREAM_OPEN` attaches a persistent driver socket to an exported inport, `0x47 CMD_PACKET_SEND` flows through the open driver with back pressure respected, and `0x4A CMD_STREAM_EOT` disconnects it — the boundary reaches end of transmission and the network ends drain-style. Without an open stream, `0x47` keeps its self-contained single-packet IIP semantics. Rejections: duplicate open, stray EOT, unknown port, non-running plane. The stream lifecycle records as `0x0b CONNECTION_OPEN` / `0x0c CONNECTION_CLOSE` telemetry events (nil source — the sender is outside the graph)

## [2.0.0-alpha.8] - 2026-10-17

## [2.0.0-alpha.7] - 2026-10-16

## [2.0.0-alpha.6] - 2026-10-16
### Added
- The `0x44 CMD_PROCESS_LIST_REQ` handler — the §8 process listing of the main graph's current epoch. Component kinds are declared data from the registry catalog (a node whose component the catalog does not know lists as `stub`, the unimplemented marker), and the execution state is network-scoped (enabled while the network runs) until per-process disable (`0x43`) is more than an engine gap. Placeholder nodes — no component, no process — are skipped, so one of them can never take the listing into wire silence

## [2.0.0-alpha.5] - 2026-10-16

## [2.0.0-alpha.4] - 2026-10-16
### Changed
- **The static permissions store is removed** — capability resolution always goes through the `capabilityPolicy` (DACAR is the native implementation), which is now required at construction. The advertised capability surface is enforced as the ceiling of every grant (granted ∩ advertised)
- `ReticulumBinding` loses `authorizeUnidentified`: an unidentified peer has no identity for the plane to evaluate
- The graph protocol is plane-aware: ops and syncs carry a plane_id; unknown non-main planes are materialized as ephemeral graph planes on first op; the main plane is nil
- The `0x02` auth response carries runtime metadata and the advertised capability ceiling alongside the granted mask
### Added
- `0x47 CMD_PACKET_SEND` handler: resolves the plane's exported inport and injects the packet via `network.addInitial`
- `0x48 CMD_GET_STATUS` handler: answers epoch, run state, uptime, and the advertised ceiling
- `0x16 CMD_PLANE_LIST` handler: answers the plane tree — main, ephemera, and subgraph planes registered at network build with deterministic `sg/…` ids, reconciled per build (work document #4 update #42: the plane tree follows the component's presence in the built graph)
- `0x17 CMD_OP_REJECTED` emission: structurally-rejected ops and permission denials surface to the client explicitly (silence never carries semantics)
- `TelemetryProtocol.observeHost()`: wire an ephemeral plane host's events into the telemetry stream, with the plane id carrying through to the emitted `0x32` chunks (events are grouped per source plane on flush, so an ephemeral plane's START/STOP/DATA are attributed to the plane, not the main plane)
- Subgraph planes: `GraphProtocol.registerSubgraphPlanes()` walks a built network and registers every subgraph instance anchored to its node id, with the parent chain mirroring the walk; `subgraphPlane()` resolves by anchor for telemetry's effective-plane attribution — events sourced inside a nested subgraph are attributed to the subgraph's plane, and the engine's internal subgraph path never travels the wire (update #42)
- Live `0x01 DATA` telemetry carries the §7 envelope `[src, tgt, value]` with refs from the event's socket — the same envelope the tracefile produces; bracket events keep their plain label payloads — the wire `0x02`/`0x03`
  event-type vocabulary renames to `BEGIN_BRACKET`/`END_BRACKET`, the
  brackets/streams they always were (update #42)
- `GraphProtocol.getPlane()`: public accessor for the execution protocol's multi-plane support
- The e2e fbp-spec interaction test: mint an ephemeral plane, build a fixture via CRDT ops, start via `0x40`, inject via `0x47`, observe via `0x32`, query `0x48`, tear down via `0x15` — with assertions for telemetry plane attribution and the `0x15` ack; plus a subgraph integration test pinning registration, `0x16` anchors, subgraph-attributed DATA chunks, and the `0x15` refusal
- Round-trip spec pinning the NoFlo core `Flowtrace` recorder's JSON state to the binary trace-file encoding (`assembleTraceFileFromRecorder`), and the duplicated event-vocabulary constants to equality between `@noflo/noflo` and `@noflo/fbp-protocol` (work document #23 update #2)
### Fixed
- `0x47 CMD_PACKET_SEND` answers `0x17 CMD_OP_REJECTED` with a reason on every rejection path (no running network, no plane model, no exported inport) instead of wire silence
- `0x26 CMD_COMP_SOURCE` answers with a nil source when the runtime holds no `readSource` hook, matching SPEC's "nil source when the runtime holds none" instead of staying silent
- `0x15 CMD_PLANE_DROP` acknowledges the requesting context (echo to requester only); a failed ephemeral-plane start records FAILED/ERROR telemetry attributed to the plane
- `0x15 CMD_PLANE_DROP` refuses subgraph planes with `0x17` and cascades to subgraph descendants when an ephemeral plane drops; client-minted ephemeral ids using the reserved `sg/` prefix are rejected with `0x17` on sync and ops (update #42)
- Rejections carry `REASON` codes (work document #4 update #43, from the MicroFlo constrained-runtime port): `0x47` paths answer `INVALID_STATE`/`UNKNOWN_TARGET`, reserved-id and subgraph-plane refusals answer `UNSUPPORTED`, and engine-unsupported commands (pause/step/breakpoints on engines without them) now answer `0x17 UNSUPPORTED` to the requesting context instead of wire silence — the telemetry ERROR event stays for other subscribers; dropping the main plane (nil plane id) is refused rather than acknowledged

## [2.0.0-alpha.3] - 2026-10-10
### Added
- Initial package scaffold for `@noflo/runtime` (work document #28): the isomorphic FBP Protocol 2.0 runtime for NoFlo over Reticulum, superseding the `noflo-runtime-base`/`noflo-runtime-websocket` lineage with a Reticulum-only, protocol-2.0-only design
- `RuntimeServer.grantedFor()` and `RuntimeServer.canReceive()` accessors with an outbound capability map, letting transports filter broadcast fan-outs per context (work document #30)
- `ReticulumBinding` options `authorizeUnidentified` and `maxResources`, forwarded through `bindReticulum` (work document #30)
- `TelemetryProtocol` options `flushCeilingMs` (default 5 minutes) and `maxSubscriptionsPerContext` (default 32), with a `subscriptionlimit` event on exhaustion (work document #30)
- `GraphProtocol` option `maxKnownClocks` (default 1024) bounding the attacker-populated client clock map (work document #30)
- `assembleRuntime` options `permissions`, `capabilityPolicy`, and `limitationCode`, forwarded to the server core (work document #30)
- `RuntimeServer.resolveCapabilities()` — the one identity-based capability resolution path, consultable by transports; `authorize` is refactored onto it (work document #30)
- Baseline resource fetches now re-check the requester's identity-based capability decision (`GRAPH_READ`) on every fetch instead of serving to any linked peer holding the token — revocations bite the next fetch, and the token is reduced to addressing and integrity (work document #30)
### Fixed
- Security audit findings (work document #30): `0x27 CMD_COMP_INSTALL_REQ` now requires `COMPONENT_WRITE` and `0x10 CMD_CRDT_SYNC_REQ` requires `GRAPH_READ` — both were previously invokable by any peer, including fully denied ones, making the package-install hook reachable without authentication and the graph baseline fetchable without `GRAPH_READ`
- The server core now fails closed: contexts the transport never authorized are denied everything instead of falling back to the permissions store's default mask, closing the attacker-controlled pre-identification window and the DACAR bypass for peers that never identify (work document #30)
- Broadcasts no longer reach peers whose granted capabilities do not cover the frame (work document #30)
- The wire `entity_id` of a CRDT insert op is authoritative over a payload-supplied override (work document #30)
- Malformed hex identity/destination hashes fail loudly instead of silently resolving to zero-filled bytes (work document #30)
- `undecodable` event details carry at most a 256-byte diagnostic prefix of hostile bytes (work document #30)
