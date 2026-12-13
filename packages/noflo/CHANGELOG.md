# Changelog
All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]
### Fixed
- **Scope-, index-, and bracket-context keyed state uses `Map`s** (work document #59 finding 5): the keyed buffer structures on `InPort` (`scopedBuffer`, `indexedBuffer`, `indexedScopedBuffer`, `indexedIipBuffer`) and `Component`'s bracket contexts were plain objects keyed with packet-carried data, so a scope or index such as `__proto__`, `constructor`, or `toString` resolved through `Object.prototype` — no buffer was created, the packet was lost with a `TypeError`, and for embedders without a `process-error` listener the throw took the host down. Scopes are now primitive-keyed (integer scopes no longer collide with their string form)
- Component catalog lookups (`ComponentLoader.load`, `getSource`; `NodeModulesRegistry.get`, `getSource`) consult own properties only, so an unregistered name like `toString` reports unavailable instead of resolving to an inherited `Object.prototype` member; a registered component named `toString` still loads
### Changed
- `bang` is an inport-only datatype (proposed work document #50): it marks an inport whose IPs cause an activation and are eaten regardless of their contents — a statement about the consuming side, not the payload — so outports now reject the declaration at port construction. The two spec generators that declared `bang` outports declare `boolean` instead (they emit `true` ticks). Inport behavior is unchanged

## [2.0.0-alpha.16] - 2026-12-02

## [2.0.0-alpha.15] - 2026-11-30

## [2.0.0-alpha.14] - 2026-11-24
### Added
- `Network#sendBoundaryPacket({ to, data, metadata? })`: one transient boundary packet into a process inport — attach, send, sender-side disconnect — without changing the graph: no IIP in the graph, nothing in the restart replay queue, no connection left behind. The injection lever for runtimes receiving single packets from the wire, where thousands of invocations must leave no residue

### Added

- Port-contract enforcement (work document #50): the engine applies the projected guards at three admission surfaces — build-time edge subsumption (the source guard's guarantees must cover the target's demands), outport send against the port's own guard, and IIP admission against the target port's guard. Enforcement is policy, resolved hierarchically (edge metadata → `noflo.contract` node metadata → port declaration → network default): `off` (default), `diagnostic` (record, never drop), `strict` (build rejections at graph-construction surfaces, `done(err)` escalation at send). The comparison-only guard vocabulary (`type`, `enum`, `min`/`max`, `required`) mirrors the wire's diagnostic tier; no validator dependency enters the core. `checkAdmission` on outports covers both the direct `send` and the Process API `sendIP` paths.

### Fixed

- `schemas/port-behavior.json` regains its `$id` (`noflo/port-behavior`): the artifact had lost it, leaving the package's manifest regeneration failing loudly on the schemas gate. The `noflo.contract` key joins the catalog; the manifest's schemas-table digest is updated. Note: the `noflo` namespace governance (the catalog lives in `@noflo/noflo`, the namespace is reserved to `@noflo/fbp-protocol`) needs a maintainer decision — recorded on work document #50.

## [2.0.0-alpha.13] - 2026-10-19
### Fixed
- Ordered components no longer re-send accumulated output when a process function re-activates its context (work document #49): in ordered mode every activation pushes its context's result object into the output queue, and a drain that completes its activation per item (`sendDone` in a loop) re-activated the same context on its continuation — re-pushing the same result whose port arrays still held every already-sent IP, so each ordered flush re-sent the accumulated history (three logical sends emitted six-to-nine packets in a prefix-growing pattern). `processOutputQueue` now empties a result's port arrays as it sends them — the queue holds unsent work only, by construction, making the re-push harmless regardless of how many times a context re-activates
- Flowtrace data events record send-time payload state: the recorder snapshots `network:data` payloads at record time (`structuredClone`, falling back to the reference for payloads cloning cannot handle) instead of holding the live reference, which the export would serialize as the payload's FINAL state for every event that carried it — a shared mutable object's history read as N copies of its end state, and state-dependent races (the noflo-jekyll content race) were invisible in traces for exactly this reason. The JSON export shape and the binary `0x32` wire encoding are unchanged; only the payload values recorded differ (send-time copies, prototypes flattened as the export already flattened them). The recorder itself remains opt-in, so the copy cost lands only on traced sessions
- The one-firing rule now covers forwarding inports (work document #48): a forwarding inport's arrival — a framing-terminated control port's corpus, or a bracket-forwarding port's data — fired the direct path only, one activation for the arriving IP's own scope, while the ready-scope walk that re-fires every other scope holding pending work was skipped. Work whose gate the arrival completes (a corpus completing a held document's `hasStream` gate) stranded behind its scope until the shutdown silently discarded it — the intermittent silent message drop the noflo-jekyll testbed reproduced end-to-end at ~10% per build, localized by per-adapter trace attribution to the liquid Template's includes gate. The fix runs the ready-scope walk for the remaining scopes after the direct firing, deduplicating the arriving scope; the forwarding machinery's bracket ownership is unchanged. This completes the one-firing rule's coverage: every arrival on every port re-fires every scope holding pending work

## [2.0.0-alpha.12] - 2026-10-19
### Added
- `StubComponent`, the canonical signature-only placeholder component the registry contract hands back for top-down design (work document #19, noflo/noflo#593): declared ports render and validate graphs, output ports are never sourced, bracket forwarding is off, control inports are inert gate ports, and brackets are absorbed — consumed, never emitted. A data packet on a triggering inport raises the dedicated `StubNotImplementedError` (carrying `componentName`, wire-classifiable as the FBP protocol's `0x09 STUB_ERROR`) through `output.error` — sent to a connected `error` outport when the signature declares one, escalated to the network's `process-error` otherwise. The opt-in `onPacket: "drop"` policy consumes and discards instead, for structural dry-runs, performance tests, and demos. Policy `throw` with zero triggering inports is rejected at construction. `StubComponent.fromSignature` maps both signature entry paths losslessly onto port options: the full manifest field set (`name`, `datatype`, `addressable`, `description`, `required`, `control` — inports only) and the narrower on-disk sidecar shape noflo-ui materializes (`type` as the datatype name, missing flags defaulting to absent/false, missing datatypes to `all`). The base `Component` gains an `isStub()` self-description (always false; the stub class overrides), so UIs, runtimes, and flowtraces label "not yet implemented" from authoritative runtime information
### Fixed
- The closedown-vs-pump delivery race (work document #48): when every input reached end of transmission while the last consuming activation was still open, the closedown predicate ran synchronously inside `deactivate` — buffered data at EOT is "stranded by definition" and does not block closing (#45) — and set `closedDown` before the drain-pump offer that same deactivation had scheduled could fire; the pump's guard then declined on `closedDown`, and held documents that had become resolvable before EOT were silently discarded by the shutdown. No error, no residue — the intermittent silent message drop the noflo-jekyll testbed reproduced end-to-end at ~10% per build. The fix defers the closedown evaluation while a pump offer is pending (and only when the inport buffers actually hold packets — empty buffers do not defer, preserving the closedown-per-burst-cycle granularity the revived-closedown contract pins), and the offer re-evaluates the closedown after its pass: an offer that consumed leaves open activations whose deactivations re-evaluate, an offer that declined declares the residue stranded with #45's diagnostics
### Changed
- The drain pump: an activation that consumed input leaves the buffers holding more deliverable work — the next pairing waits for a wakeup that no arrival may provide (the strand class the noflo-jekyll burst investigation verified: one pair consumed per arrival-wakeup, the rest stranded behind the late-arriving standing config). When a consuming activation deactivates, one scheduled offer re-fires the process for every scope still holding deliverable input — the completion of a consumption is a state change, and the firing model's completeness guarantee (work document #47: every state change that could satisfy a precondition causes an evaluation) now covers it. Scheduled, so a multi-pair drain chains through macrotasks without stack depth; each offer either consumes (progress) or declines (the buffers unchanged, no further offer) — the pump terminates with the buffers. The two wrapped-adapter tests that hung on the fanout clone-drop shape since their writing are un-skipped and passing (work document #36)
### Added
- The component loader constructs bare-class component definitions: the factory-function branch previously called the definition without `new`, so a bare class registered directly rejected with the engine's class-invocation error (phrased differently per engine); the loader detects the class shape and constructs it, while registered factory functions keep the plain-call contract (work document #36)

## [2.0.0-alpha.11] - 2026-10-18
### Added
- Per-instance port behavior via node metadata (work document #44): the core-owned `noflo.*` keys — `noflo.control: string[]` (the instance's complete gate-inport set, replacing the declaration), `noflo.scoped: object` (port-name → boolean, buffer structures re-prepared on flip), and `noflo.forwardBrackets: object` (per-inport rule replacement, including the framing-termination empty rule) — applied by the network after instantiation and before wiring. Overrides are per-instance, validated loudly (unknown `noflo.*` keys, nonexistent ports, and mistyped values are build errors named with the node id), and the zero-regression posture holds: a node without `noflo.*` metadata is untouched. Three rejections ship with the slice: subgraph nodes are excluded (the relay semantics for exported ports are not defined — place the override on the inner graph's node), `noflo.scoped` is inports-only (the outport-side flip interacts with the ordered-output and forwarding machinery and needs its own design pass), and addressable inports cannot be promoted to gates (the control-triggered walk does not scan addressable buffers — a promoted addressable port would strand its arrivals). The keys' governing contract ships as the `noflo/port-behavior` schema artifact — `schemas/port-behavior.json`, pinned by digest in the package's new `noflo.json` manifest's schemas table and loaded into a runtime's schema table at startup — so protocol clients fetch the vocabulary through the Two-Step Cache (`0x29`, with mandatory client-side digest verification and closure completeness) without any project-authored writes; the runtime helper validates the subset a running network can check, and the opt-in commitment stays a publish-time contract (work documents #37/#25). Packaging note: the tarball now ships `noflo.json` and `schemas/`
### Changed
- Port names are case-significant (work document #15): the 1.x lowercase-only port-name constraint is retired and author casing is preserved end to end — `out` and `OUT` are distinct ports, and a case-mismatched graph reference fails loudly at network build instead of silently resolving. Legacy FBP JSON documents carrying `caseSensitive: false` (the 1.x interchange default) import with port names normalized to lowercase
- The `HasValidationCallback` typedef documents the framing-aware validator form: the callback gains the optional `brackets` parameter — the bracket payload stack at the walk position, passed by `hasStream`'s framing-aware walks (a data IP inside one open bracket sees a stack of one; a bare data IP an empty stack) — while plain `has`/`hasData` walks stay stateless per-IP checks and leave it undefined. The runtime already passed the stack; the typedef now declares it, so components can decide their firing pattern from a stream's framing through the public API ("fire when the framed token stream has completed and holds N packets") without reaching into `InPort.getBuffer` internals

### Fixed
- The IIP-buffer check in plain `has()` could be poisoned by a partially open regular stream: the validator traveled as a bare callback, so the bracket-walk state built during the regular-buffer walk carried into the IIP-buffer walk — an IIP-fed standing value beside an unfinished stream read as being inside brackets. The validator now travels as a factory through the whole `has()` chain (`ProcessInput.has`, `hasStream`, and `InPort.has`), and every buffer walk gets fresh framing state; `hasStream`'s non-control path calls `InPort.has` directly with its factory (work document #47; the follow-up ledger's per-walk item, now closed for the control and non-control paths alike)

## [2.0.0-alpha.10] - 2026-10-17
### Changed
- One firing rule for all ports: an arrival on any port re-fires the process once per scope that holds unprocessed input on any non-control port — control buffers are standing state — with the arriving IP — stamped to the firing scope — as the activation's context. The firing predicate is any buffered IP in the scope (data and brackets both); control ports keep their buffering semantics (non-consuming reads, the standing stream) and lose their firing role — their buffers are standing state, never pending work; forwarding inports are exempt (the forwarding machinery owns their brackets). Control-port arrivals no longer fire a scopeless activation that could not see scoped buffers — standing configuration arriving after scoped messages now re-fires the waiting processes instead of stranding them (the shape that stranded burst messages behind late-arriving configuration in wrapped-adapter pipelines; found by the noflo-jekyll burst investigation, work documents #35/#36). The 1.x `triggering` port option is removed from the typed and documented option set (work document #47, delivering the semantics trustmaster articulated in the noflo/noflo#607 discussion); a source still declaring it passes it through as an unknown key and it does nothing. The determinism contract — identical results under every arrival-order permutation — is pinned by `spec/FiringModel.js`

### Fixed
- The stream-completeness check on control ports: `hasStream`'s bracket-aware walk was destroyed by the control-port `has()` wrapper (bracket IPs were filtered out of the validator, so the stream-framing tracking never saw them), making a control stream's completeness gate report true for any partially open stream — a collector gating on a standing control stream fired early, baking incomplete results downstream (the shape behind the noflo-jekyll footer-include race). `hasStream` now takes the framing-aware check on control ports: the buffered stream's framing decides completeness, and the closeBracket completing a stream with data inside is the completion moment. Plain `has()` keeps the data-presence semantics — buffered brackets alone do not satisfy it (work document #47; caught by the firing matrix)

## [2.0.0-alpha.9] - 2026-10-17
### Added
- Per-run initial re-delivery and cycle-graph delivery counts pinned by spec (`spec/InitialRedelivery.js`): a cycle's packet delivers exactly once per arrival per run (the IIP and its echo — two arrivals, no duplication), an explicit restart re-posts the graph's IIPs (per-run semantics, the work document #45 gate 3 design decision), and component instance state persists across restarts. Instrumented investigation of the PR #1092 review's cycle-graph observations found no genuine duplication or fan-out miss against current master (work document #46)

## [2.0.0-alpha.8] - 2026-10-17
### Changed
- Drain-based network closing (work document #45): the quiet-window timer is replaced by boundary-owned end-of-transmission. A network ends when every boundary input is at end of transmission and the network is quiescent — no open activations, no packet in flight on any edge. Internal edges and cycles need no closedown: a quiescent network with all sources finished is absorbing (no future event can occur inside it). Networks with live boundary drivers — long-running graphs, remote subgraphs, generators — never end from internal quiet; the boundary owns end-of-transmission
- Sending no longer disconnects: `InternalSocket.post` auto-connects but never auto-disconnects — per-burst disconnect framing is superseded by in-band brackets, and `disconnect()` is sender-terminal end-of-transmission (the 0.x intent). Components that ended a transmission by disconnecting must call `disconnect()` explicitly, or rely on drain-based closing
- The activation contract is load-bearing: a void `process()` resolution means "the process already sent" — deferred sends must hold the activation open (resolve the promise with the value; the bridge sends in-activation). An out-of-activation send races drain-based closing and re-opens a closed-down downstream that can never trust end of transmission again. Self-driven generators hold their activation across emissions (as the migrated generator components already do), so they are never closed down mid-generation
- `OutPort.sendIP()` drops the `autoConnect` parameter: sending auto-connects; disconnecting is the sender's explicit decision
### Added
- The activation-contract leak warning: a synchronous process function return that opened the context (a read) but consumed nothing and sent nothing can never complete — the activation leaks, the component's load never reaches zero, and the network never ends. The engine now logs a debug-level warning naming the component at the leak point. Peek into buffered contents with `has()`/`hasData()`/`hasStream()` validators before reading instead; the legal deferred-completion patterns (consume data or send before the synchronous return) are unaffected (found by the noflo-jekyll PR #1092 follow-up: a control-port read followed by a render gate leaked the activation and stalled the inner-network closedown cascade)
- Declarable framing termination: an explicitly-declared empty forwarding rule — `c.forwardBrackets = { msg: [] }` — terminates bracket framing on that port. Brackets are consumed at arrival: they never fire the process, never buffer, and no output context is mirrored, so per-packet readers of bracketed streams no longer strand the trailing closeBracket. The built-in default's silent adaptation is unchanged (work document #40 update #13)
- Stranded-framing diagnostics: when an input port's last attached socket terminally disconnects, any bracket framing still buffered on the port — in any scope or index — is reported as a per-port diagnostic: a debug-level log naming the component, and a `0x0f STRANDED` event on the network event bus and in Flowtrace (`EVENT_TYPE.STRANDED`, payload `[node, port, scope|null, open, close]`). The residue is reported at the moment it became inevitable, not at the shutdown buffer dump; it is never auto-consumed (work document #40 update #13)
- The activation-contract guard: a data send on a deactivated process context — the process resolved without sending, and the deferred send fires later — is surfaced loudly as a process error naming the component, instead of silently racing drain-based closing and re-opening an ended network (found by the noflo-jekyll review of PR #1092). Error escalations are exempt; the compliant form — returning the promise so the activation holds until the send completes — is unchanged
- `Network#addDriver(initializer, options)`: attach a persistent external driver socket to a process inport (work documents #40, #45). Unlike the IIP path — each injection a self-contained single-packet stream — a driver stays connected: sends flow the normal edge path with back pressure respected, and the caller's `disconnect()` marks the port at end of transmission, driving the drain-based closing cascade. The embedder and runtime lever for boundary EOT
- Boundary connection lifecycle events: a network emits `connection` (payload `{ socket, open }`) when an external socket — driver-attached or IIP, no in-graph sender — connects or disconnects. Recorded in flowtraces as `0x0b CONNECTION_OPEN` / `0x0c CONNECTION_CLOSE` with the receiving side identified and the source nil
- `Network#closingDebounceMs` option: the coalescing window for the closing evaluation (default 10ms). Scheduling only — the closing predicate is evaluated at most once per window, and the end fires at the first evaluation after the state completes
- `Component#isClosedDown()` and the `closedown` lifecycle event: the cascading-closedown state (every input at EOT, no open activation, nothing buffered to deliver) with terminally disconnected outports. Subgraph wrappers close down with their inner networks
- `InPort#isEot()`: whether the input is at end of transmission (EOT) — every attached socket terminally closed by its sender. EOT is unscoped by definition: it is a fact about the sender, not about a stream or scope
- `spec/NetworkClosing.js` pinning the closing sequencing: every closedown event before the network end, a revived component's second closedown gating the end, the nested order (inner end, wrapper closedown, outer end), and feedback cycles targeting exported inports ending instead of deadlocking
### Fixed
- A feedback edge targeting an exported inport no longer deadlocks the network end: the closing predicate's boundary check counts only external sockets (driver-attached and IIP); internal edges targeting the same port are covered by quiescence
- A socket attaching to a closed-down component's outport goes terminal immediately — a late-attached edge no longer leaves its receiving port waiting for an EOT that will never fire
- Subgraph wrappers mark end of transmission with their inner networks: the shared-port EOT state reflects the deepest sender's condition, not the wrapper's completion
### Removed
- The closing check no longer runs per delivered packet on every event-loop turn: the evaluation is debounced per `closingDebounceMs`, keeping the 10k-node stress network at ~1.4s

## [2.0.0-alpha.7] - 2026-10-16
### Added
- Process activation events in the trace stream (work document #43): `Network` emits an `activation` event with `{ id, load, ended }` payload on every component activation and deactivation (the same signal end-detection already consumed internally), subgraph networks forward their inner activations with the subgraph path prepended, and the `Flowtrace` recorder records them as `ACTIVATION_BEGIN` (`0x0d`) and `ACTIVATION_END` (`0x0e`) flowtrace events with the positional `[node_id, load]` payload — load after the change, `0` marking a node going idle. Trace replay can now answer "why didn't the network finish": the last activation that never deactivated is the hung process, with `load` showing concurrent activations. The vocabulary mirrors `@noflo/fbp-protocol` per the round-trip pin

## [2.0.0-alpha.6] - 2026-10-16
### Changed
- `output.sendDone()` now always sends its argument: a `null` (or a bare value against a single-outport component) becomes a null-payload data IP, and a call without a sendable target fails loudly instead of silently finishing. Finishing without a packet is `output.done()`. The async-`process` implicit-Promise bridge follows: a void resolution (the process already sent) completes the activation without a packet, while a `null` resolution now sends the null packet
- The unused `caching` outport option (added 2014 for #151's Origami-style interactive circuits) and the `OutPort.isCaching()` method are removed: newly attached edges receive only new packets. The 1.x feature had no consumers in the monorepo or known ecosystem, and its latest-value replay contradicts enforced IP ownership — a consumed IP must not be resurrected for a late-joining edge. Components needing latest-value semantics for late subscribers should use an explicit snapshot/state component, or control ports on the receiving side
- The dead 1.x port and socket options are removed with their accessors: the `buffered` port option and `BasePort.isBuffered()` (declared since 2014, never read by any code path), and the `InternalSocket` data-delegation mechanism (`setDataDelegate`, the `dataDelegate` fallback in `send`/`post` from #219's default-value semantics — superseded by IIPs). Default values for unconnected sends belong in the sending component, not the socket
- Classical FBP IP ownership enforced on the data plane (work document #38 §3.2): `OutPort` fan-out (one outport, several attached edges) now delivers a fresh IP envelope to every attached edge instead of sharing one IP object — each envelope carries its own identity, `owner` (stamped by the receiving buffer, moved onto the consuming component via `IP.move()` on a consuming read, released on send), and admission slot. IP ownership is single at every moment; the Morrison "same bottle through two machines" critique no longer applies at the packet level
- The payload reference is sender-declared via `IP.clonable`, which now defaults to `true`: fan-out deep-copies the payload per edge with `structuredClone` (round-trips typed arrays, `Map`/`Set`, `Date`, cyclic references the 1.x JSON copy silently corrupted). Setting `clonable: false` marks a payload that must not be copied (shared canvas, function, resource handle); fan-out of such an IP throws with the port, the marking, and the remedies, unless the outport opts into reference sharing with the new `fanoutRefs` option — then each edge receives a fresh envelope carrying the same payload reference. This is the pattern `core/Split`-style pass-throughs adopt
- Bracket forwarding in the component machinery now constructs per-edge envelope clones (`IP.envelope()`) instead of deep payload copies
- Bounded backpressure is on by default (work document #38 §3.3, carrying the flip reserved in work document #1): an edge whose high-water mark is absent at every level resolves to the new bounded default `DEFAULT_HIGH_WATER_MARK` (16) instead of unbounded. An explicit `null` at any level of the hierarchy (edge metadata, port option, network option) opts out as unbounded. Bounded edges deliver one microtask after the write call (unbounded edges keep the synchronous 1.x timing), so every graph shifts delivery timing with this flip
### Fixed
- `forwardBrackets` rules declared by a component must name existing ports (GitHub issue #540): a rule referencing a non-existent inport or outport now throws at component construction instead of being silently deleted as dead config. The built-in default rule (`in` → `out`/`error`) keeps adapting silently to the ports the component actually has, so components without those ports are unaffected
- `asPromise` no longer constructs a wrapped component twice per invocation (GitHub issue #608): the instance used for port introspection is handed to the network via the new `instances` network option (pre-built component instances keyed by node id), so stateful components are constructed exactly once. The double construction silently discarded the first instance's state
- Reading a misspelled or non-existent port with `input.get()`/`getData()`/`getStream()` now throws a descriptive error naming the component, the requested port, and the available ports (GitHub issue #1041) instead of crashing with `TypeError: Cannot read properties of undefined (reading 'isAddressable')`. The `has()` family already validated; the read side now matches, and its errors name the available ports too
- The `disconnect` event no longer overtakes in-flight packets on bounded edges: `InternalSocket.disconnect()` waits until every IP written before the disconnect has been delivered through the edge, restoring the disconnect-after-data ordering the synchronous unbounded path provided implicitly — including the same-tick auto-disconnect of `post()` and `OutPort` sends, whose delivery slot is reserved synchronously by the edge
- Delivery-handler exceptions on bounded edges now escalate through the edge's registered error handler (or `Edge.lastError` without one), matching the synchronous throw the unbounded fast path propagates to the sender. Previously the rejection was swallowed into `lastError` and never surfaced
### Removed
- The `activateOnInput` component option: the field was assigned but never read by the engine — activation is driven by `input.activate()` and the firing gates, so the option did nothing
- `InPort.length()` and `InPort.ready()`: buffer introspection without a consumer; use `has()` or `ProcessInput` buffer checks instead
- `ComponentLoader.registerLoader()` and `ComponentLoader.clear()`: the 1.x plugin hook and catalog reset. Plugin modules are driven by registry implementations (`@noflo/loader-node`'s `registerLoaderPlugin`), not core; a new `ComponentLoader` instance replaces `clear()`
- The `asCallback` callback-style embedding helper: the 1.x "wrap a graph as a Node.js-style function" story had no consumers in the monorepo or the migrated ecosystem. `asPromise` remains as the promise-based embedding and testing helper for running a component or graph with an input map and awaiting the collected outputs
- `ProcessOutput.pass()`: a pre-Process-API pass-through helper that hard-wired a port named `out` and reused the received IP envelope; `sendIP`/`sendDone` express the same intent without the magic port name
- The optional `groups`, `errorPort`, and `scope` arguments of `Component.error()`: no caller anywhere used them, and `groups` is retired 0.x bracket terminology; `error(e)` sends the error IP to the component's `error` outport as before
- The 1.x-era port option `type` no longer aliases `schema`: ports declare `datatype` and the 2.x `schema` option only. A use of the retired key is ignored with a debug-level warning (it was silently being reinterpreted as a schema reference, which read like a datatype typo)
- `Network.setAsyncDelivery()`: the post-construction mutating setter had no callers. The `asyncDelivery` network option stays and is still relayed to subgraph networks when they wire up
- The `Utils.js` module (an Underscore.js-derived `debounce` with a single consumer): the network-end check is now an explicit `Network` timer, cancelled by clearing it instead of an after-the-fact abort flag

## [2.0.0-alpha.5] - 2026-10-16

## [2.0.0-alpha.4] - 2026-10-16
### Added
- Debug-mode lifecycle diagnostics (WD 11 update #4): at shutdown, a warning when an inport buffer still holds unconsumed IPs (either data no activation ever consumed, or the has/get-order footgun where a pending activation never re-invokes), and a warning when a `forwardBrackets" port still holds unattached open brackets that never attached to a send. Control ports are excluded from the unconsumed report — they buffer their latest stream non-consumingly by design, so a configured control port holding its value at shutdown is correct usage. All diagnostics are visible only with the DEBUG environment variable enabled
- A warning when a Component constructor receives an option key that case-insensitively matches a known option but differs in casing (e.g. the 1.x-era lowercase `forwardbrackets`) — unknown options are otherwise silently ignored
- `InPort.countBuffered()` exposing the buffered IP count across all buffer shapes (regular, IIP, scoped, indexed)
### Changed
- The non-addressable send error now explains the cause and remedy: the packet carries a source-connection index, clear `ip.index" before sending to a non-addressable port
- The `IPOptions" typedef accepts numeric values and documents the `index" field for addressable routing, closing the typing gap that forced `ip.index = x" instance-assignment workarounds
- Port `schema` validation now enforces the 2.x vocabulary (work document #37 §3.1, §3.5): the option accepts a `ns/name` schema artifact id or an inline JSON Schema object; URL-based and MIME-type schemas are rejected, as is any other string. A bare `type/subtype` string is syntactically a valid id — unresolvable references fail at the publish gate, not at component load
### Added
- The native `Flowtrace` trace recorder (work document #23): NoFlo ships its own recorder instead of the third-party `flowtrace` devDependency. Networks record through the same duck-typed `setFlowtrace` contract as before (`mainGraph`, `addGraph`, `addNetworkPacket`, `addNetworkStarted`, `addNetworkStopped`), so external recorder implementations keep working — the class is the shipped default, exported from the main entrypoint together with the telemetry event vocabulary (`EVENT_TYPE`, `LIFECYCLE_CODE`) it encodes. Event tuples are delta-encoded in the FBP Protocol 2.0 telemetry vocabulary (work document #4 §7), with the JSON export (`toJSON()`) rendering the streamable trace file (§10): the `0xF0` snapshot content plus the event stream, where the optional fourth tuple element carries the UI-grade metadata envelope (graph, subgraph path, source/target ports, datatype, schema) that the binary wire projection drops
- Process errors now reach the trace: `Network` records `process-error` events as `0x04 ERROR` flowtrace events (the legacy recorder never captured them)
### Removed
- The `flowtrace` devDependency — core's runtime dependencies are `@noflo/graph` alone
- The 1.x `InPort` `values` and `default` port options (work document #37 §3.4): `values` is superseded by inline enum schemas (the publish pipeline derives the in-band guard automatically — the runtime keeps a diagnostic check, but the out-of-list throw is gone and components that must enforce inputs validate in their process function), and `default` is superseded by graph IIPs, control-port configuration, or internal state initialized at start. The port-default socket machinery (`Network.addDefaults`/`sendDefaults`, the inport data delegate) is gone with them — a 1.x default was re-readable on every activation, an IIP is consumed by its first read, so components that re-read defaults migrate per the migration guide's ports section

## [2.0.0-alpha.3] - 2026-10-10
### Fixed
- Subgraph internal networks are guarded against concurrent and redundant starts: `setUp` no longer stops-and-restarts an already-running internal network when the parent network (or an explicit `component.start()`) starts the subgraph after its implicit data-triggered start — a cycle that tore down internal component state and re-delivered initials. The guaranteed contract is that a subgraph delivers its internal IIPs during the network start that activates it (the parent network's start, or an explicit `start()`), before any data is processed; data sent to a never-started bare subgraph component before `start()` still races the implicit start and is not guaranteed to see the IIPs
### Changed
- `Subgraph` is constructed with its graph and network options: `new Subgraph(graph, options)` takes the same options a `Network` takes (`componentLoader`/`registry`/`flowtrace`/`asyncDelivery`/`highWaterMark`) plus `metadata`, builds its internal network from the constructor, and exposes the completion as `subgraph.prepared`. The parameterless constructor, the `setGraph` mutation method, and the vestigial `getComponent` factory export are gone — there is no graph-less shell state anymore
- `ComponentLoader.registerLoader` plugins are Promise-based: a `noflo.loader` plugin receives the loader and returns a Promise (or nothing) that settles when its registration work is done — the 1.x `(loader, callback)` completion-callback contract is gone. A synchronous throw or a rejected Promise fails the registration. Documented in the component loading and library migration guides
- The EventTarget support layer file is renamed: `LegacyEvents`/`LegacyEventBase`/`LegacyEventMixin` are now `EventBase.js`/`EventBase`/`EventTargetMixin` — the EventEmitter compat surface was removed in work document #8 and the module only carries the internal sync-dispatch machinery
### Removed
- `BaseNetwork`: the abstract base class was a `subscribeGraph`-era relic — with `LegacyNetwork` gone and graph mirroring mandatory, `Network` is the single network class. All mechanics (sockets, process management, lifecycle) now live directly on `Network`; the public API surface is unchanged apart from the class no longer being subclassable
- **Legacy (pre-Process API) component support**: `Component.isLegacy()` and the `__openConnections` connection-counting activation path are gone — components must use the Process API. The loader no longer warns on legacy components; networks track active processes via component `load` only. Legacy components in a graph now fail instead of silently half-working
- Passing a `componentLoader` via graph metadata: the `Network` constructor no longer falls back to `graphMetadata().componentLoader` — pass it via network options or the application registry
- Dead utility surface: `Utils.isArray` (polyfill-era), `Utils.guessLanguageFromFilename` (loader-node carries its own), the unused `ErrorableCallback` typedef in `Component`, and the vestigial `_callbacks` port-key exclusion in `ProcessOutput`
- `noflo.isBrowser()`: the public environment-sniffing helper is gone along with its internal uses. Platform differences are handled by capability checks (`typeof process`, `setImmediate` availability) inside `Platform` — `deprecated()` and `makeAsync()` keep identical behavior on Node, Deno, Bun, and browsers
- The 1.x network-level `begingroup`, `endgroup`, and `data` events: networks emit the `ip` event (whose detail carries the bracket type) instead of re-emitting each IP as a separate legacy event. Port-level bracket events and the Flowtrace event vocabulary are unaffected
- The 1.x socket-level packet events: `InternalSocket` emits only `ip` for delivered packets (plus `connect`/`disconnect` connection framing) — the derived `data`/`begingroup`/`endgroup` events and the `handleSocketEvent` send-side shim (where `send()`/`beginGroup()`/`endGroup()` expressed themselves as legacy event names converted back into IPs) are gone. Sockets take pure IPs: `post(new IP(type, data))`, and ports use the `openBracket`/`closeBracket`/`data` methods. Connection framing stays on `connect`/`disconnect`
- The legacy `integer` port datatype normalization in `BasePort`: `datatype: "integer"` on a port now fails options validation with the list of valid datatypes — use `int`
- `Platform.deprecated()` and the `NOFLO_FATAL_DEPRECATED` environment variable: with every deprecation call site removed there is no warning machinery left to configure

## [2.0.0-alpha.2] - 2026-10-09
- Control ports now buffer the latest complete stream instead of only the last data IP: bracket packets are kept, a new stream (openBracket or unbracketed data IP) discards the previously buffered one, `has()` on a control port reports whether a data IP is present in the buffered stream (brackets alone do not satisfy it), `getData()` still returns the latest data IP non-consumingly, and `getStream()` works on control ports — enabling multi-value and grouped configuration streams (for example key lists) to be read from control ports
- The debug logger reads `DEBUG` before considering `localStorage`: server-side runtimes no longer touch the `localStorage` global, whose bare access triggers a Node.js 22+ ExperimentalWarning
- The devDependencies `@types/debug`, `process`, `replace`, and `util`: all four were unused leftovers — the debug module was already replaced by the native logger, and `process`/`util` were browserify-era shims made obsolete by the no-build browser contract

## [2.0.0-alpha.1] - 2026-10-08
- The npm tarball now ships the generated TypeScript declarations (they were accidentally excluded by gitignore-based packaging) and the `types` field points at the real declaration path
### Added
- The package is renamed to `@noflo/noflo` (work document #13): install with `npm install @noflo/noflo` or `jsr add @noflo/noflo`. Graph component identifiers are unaffected — component names using the unscoped `noflo/` prefix (for example `noflo/Split`) keep resolving, and the unscoped `noflo` npm package will receive a deprecation notice pointing at the scoped name
- Native-API debug logger (work document #17): `createDebug(namespace)` replaces the `debug` npm module with dependency-free code — namespace toggling via `localStorage` (browsers) or `DEBUG` (Node), wildcard and negation patterns with last-match-wins semantics, lazy per-call evaluation so patterns can change at runtime, stable per-namespace colors. Enabled namespaces log to `console.debug` (web) or `console.error` (Node, matching the `debug` module's stderr stream)
- The engine now runs the native `@noflo/graph` model as its core graph (work document #10): `noflo.createNetwork` and `Network`/`BaseNetwork` consume `GraphModel` instances directly, and the live-edit network methods (`addNode`/`removeNode`/`renameNode`/`addEdge`/`removeEdge`/`addInitial`/`removeInitial`) mirror their mutations back into the model. `GraphModel`, `importFbpJson`, and `exportFbpJson` are re-exported from NoFlo
- FBP JSON interchange is available through `noflo.importFbpJson`/`noflo.exportFbpJson`, including legacy NoFlo JSON documents (`processes`/`connections` shape) on import
- **Removed fbp-graph as the core data model**: networks are instantiated from native graph models only; the `Graph`, `graph`, `Journal`, and `journal` fbp-graph re-exports are gone
- The legacy callback parameters on the public API: Network/BaseNetwork (`load`, `addNode`, `removeNode`, `renameNode`, `connect`, `addEdge`, `removeEdge`, `addInitial`, `removeInitial`, `start`, `stop`), ComponentLoader (`listComponents`, `load`, `registerComponent`, `registerGraph`, `registerLoader`), Component (`start`, `shutdown`, `setUp`, `tearDown` hooks), and `noflo.createNetwork` are Promise-only (work document #8). The `setUp`/`tearDown` component hooks are Promise-only as well: return a Promise or throw instead of calling a callback

### Removed
- The `debug` dependency: core runtime dependencies are now `@noflo/graph` alone (the leftover `@types/debug` devDependency was dropped in the Unreleased segment above)
- **Registry-only component loading (work document #16)**: the Node.js loader (`fbp-manifest` discovery, `fbp.json` caching, TypeScript transpilation, CommonJS evaluation, `noflo.loader` plugin discovery) left core for the `@noflo/loader-node` package. Core consumes an application-supplied `ComponentRegistry` (`list`/`get`, optionally `setSource`/`getSource`, optionally EventTarget-based `change`/`invalidate`) plus manual `registerComponent` calls. Node.js applications await `createNodeModulesRegistry(baseDir)` and pass the ready registry; browsers pass a static ESM-URL registry with no build step
- `ComponentLoader(baseDir)`: the constructor is options/registry-only, readiness machinery is gone (registries are ready at handoff; the catalog is read synchronously at construction), and `baseDir` exits networks and `asCallback` — pass `componentLoader` or `registry` instead
- `loader.setSource`/`loader.getSource`/`loader.getLanguages`: source storage and language reporting are registry API only; runtimes call the registry they passed in, staying current through `change` events
- `loader.dynamicLoad` and path-string component definitions: definitions in core are platform-neutral values (factories, ESM module objects, live `GraphModel`s); discovered graph files register as pre-parsed models via the loader package
- The `Graph` loader catalog entry: the subgraph wrapper (`Subgraph`, renamed from `Graph`) is core machinery instantiated directly for graph definitions. The runtime `graph` inport on directly-instantiated subgraphs is deprecated; loader-loaded subgraphs never see it
- `fbp-manifest`, `@noflo/fbp`, and `get-function-params` dependencies: core runs on `@noflo/graph` alone
- `noflo.asComponent` and the `get-function-params` dependency: function-to-component wrapping moved to the standalone `@noflo/as-component` package (work document #16). NoFlo core does not import it back; applications `npm install @noflo/as-component` and call it directly
- `LegacyNetwork` and the `subscribeGraph` option: live graph subscription was the deprecated EventEmitter-based network variant; mutate networks via the network methods instead. Flowtrace recording now embeds FBP JSON graph definitions
- `noflo.loadFile` and `noflo.saveFile`: filesystem graph loading will move to a platform-specific package (`@noflo/nodejs`)
### Changed
- The supported Node.js version is now >= 22 (maintainer decision on the 2.0.0 engines floor), raised from the interim `>= 20` shipping on the packaging branch
- Loading `.fbp` DSL files uses the `@noflo/fbp` parser package (work document #10). Files are parsed with legacy case-insensitive semantics — that is what the existing .fbp corpus means; the `@noflo/fbp` package default remains `caseSensitive: true` per the 2.x case-sensitivity policy for new code
- Network entity arguments speak the native `@noflo/graph` shapes: nodes are `{ entity_id, component, metadata }` instead of fbp-graph's `{ id, ... }`
- `Network.removeEdge` and `Network.removeInitial` throw when the graph holds no matching edge or IIP instead of silently ignoring the removal; when multiple IIPs target the same port, the first match is removed
### Added
- `Edge` data-plane transport over Web Streams, the infrastructure for the 2.x dataflow migration: hierarchical `highWaterMark` resolution (edge metadata ∪ component default ∪ runtime global; `0` = synchronous, positive = buffered, `null`/absent = unbounded 1.x behavior), an `observe()` middleware hook for fbp-protocol/Flowtrace, bracket-substream integrity validation, and admission-based backpressure
- `getStream` on forwarding inports now returns the complete buffered stream including brackets (#545): the collection consumes the stream while mirroring the bracket-context side effects, so output forwarding keeps working
- `output.send()` (and `sendIP`/`pass` on process output) returns an admission Promise that resolves once the packet has been admitted by the receiving edge per its `highWaterMark`, enabling `await output.send()` backpressure in process functions. The Promise rejects on send errors — those also escalate through the socket error path (`process-error` with a listener, loud throw without) — and fire-and-forget callers are protected from unhandled rejections by internal handling. `OutPort` exposes the same promise per send as `lastWrite`
- Network-level `network.observe(callback)` middleware: sees every Information Packet on every edge before delivery, as `(ip, socket, next)` with socket context

### Changed
- **Removed CoffeeScript component support** (`#539`-adjacent cleanup): `.coffee` component files are no longer transpiled or loaded; components must be JavaScript or TypeScript. Clear `Unsupported component source language` errors are emitted for `.coffee` sources
- **#607**: control-triggered firing reacts to any data IP arriving on a non-triggering inport, in any scope; the control IP stays buffered (a non-consuming standing gate) and each arrival is one firing edge. Reading the control value follows normal port scoping — declare the control port `scoped: false` when an unscoped standing control IP should gate scoped data (a scoped control port fed unscoped control IPs fires but the value is unreadable). Addressable control ports do not participate in control-triggered firing yet. This is a deliberate change from 1.x, where control ports never triggered firing; it is 2.x semantics to be documented in the migration guide
- `sendDone(null)` and `sendDone(undefined)` now only mark the process done instead of emitting a `data: null` packet
- InternalSocket `post` returns the edge admission Promise; rejections are escalated through the socket error path (side-channel handled, so fire-and-forget call sites stay rejection-free)
- Reformatted all source code to Biome standards
- Repository reorganized into a monorepo layout; the NoFlo npm package is now built from `packages/noflo`
- `ComponentLoader.registerComponent`, `registerGraph`, and `registerLoader` now return Promises; providing callbacks to them is deprecated and logs a warning
- `Component` now inherits from native `EventTarget` instead of Node.js EventEmitter. The legacy EventEmitter-style API (`on`, `once`, `off`, `removeListener`, `emit`, `listeners`) is provided by a compatibility mixin with deprecation warnings; internal engine dispatches go through a typed `dispatchLifecycleEvent` helper
- Networks now also inherit from native `EventTarget` with the same compatibility mixin. Network events (`start`, `end`, `icon`, `process-error`, `ip`, …) are dispatched as `CustomEvent`s with the payload in `event.detail`; subscribing via `addEventListener` works alongside the legacy `on` API
- Port collections and ports (`Ports`, `BasePort`, `InPort`) inherit from native `EventTarget` as well. Addressable port events carry `[payload, index]` as the event `detail` — `attach`/`detach` give `[socket, index]`, and forwarded socket events (`data`, `connect`, `disconnect`, brackets) give `[payload, index]`; the modern `ip` events keep the raw IP object with its `index` property.
- Event dispatch in NoFlo is synchronous like EventEmitter: listener exceptions propagate to the dispatcher instead of becoming uncaught exceptions as with native `dispatchEvent`. This keeps the engine's error-escalation chain working
- Node.js 18 is now the minimum supported version, matching the runtime requirements of the native `EventTarget`-based event system

## [1.5.2] - 2026-06-22
### Added
- Support for loading components that are ES Modules. Note that they must directly import `noflo/src/lib/Component` instead of `noflo` to prevent circular dependencies:

```javascript
import { Component } from 'noflo/src/lib/Component.js';

export function getComponent() {
  const c = new Component();
  // Implementation
  return c;
}
```

### Fixed
- Fixed loading components in CommonJS context
- Platform detection (`noflo.isBrowser()`) now recognizes Deno and Bun as server-side runtimes instead of misclassifying them as browsers: their `process.execPath` does not contain `node`. Affects asynchronous socket timing (`setImmediate` instead of `setTimeout`) and the `Subgraph` component's readiness scheduling, and stops the test suites from skipping non-browser suites on these runtimes

### Changed
- Project's unit tests are now executed using the Node.js built-in test runner
- We are now using Biome for linting instead of ESlint

## [1.5.1] - 2026-06-20
### Changed
- NoFlo can now be imported either ES Module or CommonJS

### Added
- Basic smoketests for running from both ESM and CommonJS

## [1.5.0] - 2026-06-20
### Changed
- Improved using NoFlo directly as ES Module dependency

## [1.4.3] - 2020-12-10
### Changed
- Improved inport and outport options TypeScript definitions

## [1.4.2] - 2020-12-10
### Changed
- Made Component and Network option TypeScript definitions easier to extend when subclassing

## [1.4.1] - 2020-12-10
### Changed
- The `asPromise` function (promisified version of `noflo.asCallback`) now ships with the correct type definition

## [1.4.0] - 2020-12-10
### Changed
- Asynchronous NoFlo methods (like `createNetwork` and `network.start`) now return Promises. Callbacks are still supported as a compatibility layer.
- Component `setUp` and `tearDown` can now return a Promise instead of calling the supplied callback
- Component processing function can now return a Promise instead of calling `sendDone` or `done` (if the Promise resolves to a value, it will be sent out)
- NoFlo now ships with TypeScript type definitions
- The `src/lib` folder contains NoFlo as JavaScript Modules. `lib` is the CommonJS version
- The CommonJS version of NoFlo is now shipped as modern ES2020 instead of babelized ES5. Use Babel in your project if you need compatibility with old JS runtimes

## [1.3.0] - 2020-11-23
### Changed
- NoFlo `createNetwork` and `asCallback` now accept a `flowtrace` option to pass a [Flowtrace instance](https://github.com/flowbased/flowtrace) for retroactive debugging. Example:
- NoFlo `createNetwork` now accepts `componentLoader` and `baseDir` via options. Passing them via Graph properties is deprecated
- NoFlo `createNetwork` now defaults to the non-legacy "network drives graph" mode
- NoFlo `createNetwork` now only supports the `graph, options, callback` signature, no options given in some other order
- `noflo.Network` interface has been removed. Use `createNetwork` to instantiate networks
- CoffeeScript is no longer bundled with NoFlo. Install the CoffeeScript compiler in your project if you need to be able to load CoffeeScript components

```javascript
const { Flowtrace } = require('flowtrace');
const tracer = new Flowtrace();
noflo.createNetwork(myGraph, {
  flowtrace: tracer,
}, (err, network) => {
  // ...
  console.log(tracer.toJSON());
});
```

## [1.2.7] - 2020-11-13
### Added
- Added safeties against trying to load a falsy graph in `asCallback`
- Added safeties against trying to load unnamed components

## [1.2.6] - 2020-09-24
### Fixed
- Fixed an issue with `getSource` on Node.js

## [1.2.5] - 2020-09-24
### Fixed
- Fixed an issue with deployment automation

## [1.2.4] - 2020-09-24
### Changed
- ComponentLoader `getSource` now returns also component specs when available

## [1.2.3] - 2020-09-17
### Changed
- TypeScript components loaded on Node.js now target modern ES6

## [1.2.2] - 2020-09-17
### Added
- Added initial support for components written in TypeScript. Requires the `typescript` module to be installed

### Changed
- NoFlo ComponentLoader can now tell the supported programming languages with the `getLanguages` method
- Components written with `setSource` now return the original untranspiled source code with `getSource` also on Node.js

## [1.2.1] - 2020-09-16
### Added
- Added better error messages when trying to write to a non-existing outport in a component
- Added support for loading subgraph components even if they come from a different version of fbp-graph

## [1.2.0] - 2020-08-28
### Added
- Added support for a more standard `noflo.createNetwork(graph, options, callback)` signature, with backwards compatibility for the legacy `noflo.createNetwork(graph, callback, options)` signature
- Added optional `networkCallback` option for `noflo.asCallback` to provide access to the network instance for debugging purposes

### Changed
- Ported NoFlo from CoffeeScript to ES6

### Deprecated
- Deprecated constructing networks with `new noflo.Network`. Use `noflo.createNetwork` instead, with the following options available:

### Removed
- Removed support for `noflo.WirePattern`. WirePattern has been deprecated since 1.0, and all code using it should be migrated to the latest Process API
- Removed support for changing component icon and description statically (on class level) at run-time (i.e. `ComponentName::icon = 'new-icon'`). Component icon and description should be set in class constructor or in `getComponent` instead. Changing icon and description for a specific instance (process) is not affected and is fully supported

  - `subscribeGraph: true`: Uses `LegacyNetwork` which modifies network topology based on changes in graph. This can cause some types of errors to be silent.
  - `subscribeGraph: false`: Uses `Network`: network topology can be changed with network's methods (`addNode`, `removeEdge`, etc) and will be also written to the graph.
  For backwards compatibility reasons, `subscribeGraph` defaults to `true`. Adapt your applications to use `false` instead and start utilizing Network methods for any changes to a running graph.

## [1.1.3] - 2018-04-12
### Fixed
- Fixed issue with custom component loaders on Node.js

## [1.1.2] - 2018-03-24
### Changed
- Improved detection of when network finishes to not stop synchronous networks too early

## [1.1.1] - 2018-02-19
### Fixed
- Fixed `noflo.asComponent` handling of functions that return a `NULL`

## [1.1.0] - 2018-02-19
### Added
- Added [noflo.asComponent](https://github.com/noflo/noflo/pull/591) for easy mapping of JavaScript functions into NoFlo components. Each argument will get its own inport with the name of the argument, and output is handled based on the type of function being wrapped:

  - Regular synchronous functions: return value gets sent to `out`. Thrown errors get sent to `error`
  - Functions returning a Promise: resolved promises get sent to `out`, rejected promises to `error`
  - Functions taking a Node.js style asynchronous callback: `err` argument to callback gets sent to `error`, result gets sent to `out`

## [1.0.3] - 2017-11-24
### Added
- Added support for running arbitrary NoFlo graphs via `noflo.asCallback`. You can call this function now with either a component name, or a `noflo.Graph` instance

## [1.0.2] - 2017-11-17
### Fixed
- Fix sub-subgraph identification in network events

## [1.0.1] - 2017-11-13
### Changed
- Subgraphs re-activate themselves when receiving new packets after they've completed running
- Subgraphs now use the JavaScript implementation of Graph component also on Node.js
- NoFlo `setSource` on Node.js no longer transpiles ES6 sources using Babel. All supported Node.js versions should run ES6 without issues

## [1.0.0] - 2017-11-03
### Added
- Added _unscoped_ support for outports. Setting `scoped: false` on an outport will force all packets sent to that port to be unscoped
- Added a deprecation warning when loading legacy API components

### Changed
- The shipping NoFlo build is now using ES6 syntax, as provided by the [CoffeeScript 2.x compiler](http://coffeescript.org/). If you need to support older browsers or Node.js versions, you can transpile the code to ES5 using [Babel](https://babeljs.io/)
- The APIs deprecated in NoFlo 0.8 were removed:
- Improved errors thrown when trying to read from non-existing ports
- More information on preparing for NoFlo 1.0 can be found from [this blog post](http://bergie.iki.fi/blog/noflo-10-prep/)

  - `noflo.AsyncComponent` class -- use WirePattern or Process API instead
  - `noflo.ArrayPort` class -- use InPort/OutPort with `addressable: true` instead
  - `noflo.Port` class -- use InPort/OutPort instead
  - `noflo.helpers.MapComponent` function -- use WirePattern or Process API instead
  - `noflo.helpers.WirePattern` legacy mode -- now WirePattern always uses Process API internally
  - `noflo.helpers.WirePattern` synchronous mode -- use `async: true` and callback
  - `noflo.helpers.MultiError` function -- send errors via callback or error port
  - `noflo.InPort` process callback -- use Process API
  - `noflo.InPort` handle callback -- use Process API
  - `noflo.InPort` receive method -- use Process API getX methods
  - `noflo.InPort` contains method -- use Process API hasX methods
  - Subgraph `EXPORTS` mechanism -- disambiguate with INPORT/OUTPORT

## [0.8.6] - 2017-10-21
### Changed
- Improved error handling when trying to load a graph with misconfigured edges

### Fixed
- Fixed an issue with synchronous components causing Process API output streams to be replayed in some situations

## [0.8.5] - 2017-09-17
### Changed
- It is now possible to set individual ports to _unscoped_ mode by setting the `scoped: false` parameter. This is useful for components that mix unscoped and scoped inputs
- Ports and IP objects can now be annotated with a JSON schema for their payloads using the `schema` key. Ports with a schema annotate their IP objects automatically with the schema unless the IP object already has a specific schema
- The previous `type` key of ports is now converted to the `schema` key. The schema of a port is available via the `getSchema()` method

## [0.8.4] - 2017-07-21
### Changed
- Send newly-added IIPs even if network has finished, but not after stopping the network

## [0.8.3] - 2017-03-08
### Changed
- Don't mark the network as finished if we still have running components

## [0.8.2] - 2017-03-05
### Added
- Added [asCallback()](https://github.com/noflo/noflo/pull/538) function to embed NoFlo graphs and components into non-NoFlo applications and tests

### Changed
- Improved subgraph instantiation error handling

### Fixed
- Fixed a problem of IIPs not visible to processes when inside an IP scope

## [0.8.1] - 2017-03-02
### Fixed
- Fixed issue with Process API WirePattern emulation on deeper bracket hierarchies
- Fixed inport buffer clearing on component shutdown

## [0.8.0] - 2017-03-01
### Added
- Added deprecation warnings to several WirePattern options:
- Added `setUp` and `tearDown` methods for easier handling of custom states in components. These methods take an asynchronous callback and are recommended to be used instead of `start` and `shutdown`
- Added callbacks for component `start` and `shutdown` methods
- Added a `clear` method for inports to clear their packet buffer. Used by component `shutdown` method
- Added addressable port support to Process API
- Added callback for `Network.stop`
- Added deprecation warnings for APIs that will be removed by NoFlo 1.0. These can be made fatal by setting the `NOFLO_FATAL_DEPRECATED` environment variable. These include:
- Added IP object `scope` support to `WirePattern` to make `WirePattern` components more concurrency-friendly
- Added stream helpers for Process API input. `hasStream` checks if an input buffer contains a complete stream (matching brackets and data, or only data), `getStream` returns a complete stream of packets. These require `forwardBrackets` to be disabled for the port.

### Changed
- General availability of [Process API for NoFlo components](http://bergie.iki.fi/blog/noflo-process-api/)
- Updated headers to reflect the copyright assignment from [The Grid](https://thegrid.io) to [Flowhub UG](https://flowhub.io)
- Reimplemented `noflo.helpers.MapComponent` to use Process API internally. This helper is deprecated and components using it should be ported to Process API
- Reimplemented `noflo.helpers.WirePattern` to use Process API internally. To use the original WirePattern implementation, either pass a `legacy: true` to WirePattern function or set `NOFLO_WIREPATTERN_LEGACY` environment variable
- `postpone` and `resume`. These are still available in legacy mode but will be removed soon
- `group` collation
- `field` collation
- `async: false` option
- `component.error` method with WirePattern. Use async and error callback instead
- `component.fail` method with WirePattern. Use async and error callback instead
- `component.sendDefaults` method with WirePattern. Start your components with a NoFlo network to get defaults sent
- `noflo.helpers.MultiError`. Use error callback instead
- Outmost brackets are no longer automatically converted to `connect` and `disconnect` events. Instead, `connect` and `disconnect` are injected as needed, but only for subscribers of the legacy events
- Graph JSON schema has been moved to https://github.com/flowbased/fbp, and updated with tests.
- [babel-core](https://www.npmjs.com/package/babel-core) was removed as a dependency. Install separately for projects needing ES6 component support
- underscore.js was removed as a dependency
- `input.getData()` in Process API has been changed to fetch only packets of `data` type skipping and dropping brackets inbetween
- IP objects are strictly required to be of `noflo.IP` type
- NoFlo Graph and Journal were moved to a dedicated [fbp-graph](https://github.com/flowbased/fbp-graph) library for easier usage in other FBP projects. No changes to NoFlo interface
- NoFlo networks now emit packet events only while the network is running
- NoFlo networks can show their currently active processes with the `getActiveProcesses()` method

### Removed
- Removed WirePattern `receiveStreams` and `sendStream` options
- Removed `receiveStreams` option from `WirePattern`
- Removed support for deprecated Node.js 0.x versions

  - When sending packets to an addressable outport, the connection to send to will be selected based on the `index` attribute of the IP object
  - When reading from addressable ports, provide port name with index in format `[portname, index]`. For example: `input.getData ['in', 2]`
  - `noflo.AsyncComponent`: should be ported to Process API
  - `noflo.helpers.MapComponent`: should be ported to Process API
  - `noflo.ArrayPort`: should be ported to noflo.In/OutPort with `addressable: true`
  - `noflo.Port`: should be ported to noflo.In/OutPort
  - Calling `Network.start` or `Network.stop` without a callback
  - `noflo.InPort` `process` option: should be ported to Process API or use the `handle` option
  - `noflo.InPort` `receive` method: replaced by the `get` method
  - `noflo.InPort` `contains` method: replaced by the `has` method
  - `noflo.Graph` exports: use specific inport or outport instead
  - Additionally [component.io](https://github.com/componentjs/component) builds warn about deprecation in favor of [webpack](http://webpack.github.io/) with helpful automation available in [grunt-noflo-browser](https://www.npmjs.com/package/grunt-noflo-browser)

## [0.7.8] - 2016-06-10
### Added
- Added input buffer manipulation methods
- Added support for falsy IP object scopes
- Added support for sending values out directly with `output.send` if there is only one non-error outport

### Changed
- InternalSocket no longer re-wraps already-wrapped errors coming from downstream
- Switched NoFlo's default browser builder to webpack

## [0.7.7] - 2016-06-08
### Changed
- `input.has` now accepts a validation callback function as the last argument. All packets in buffer will be passed to this function, and `has` will return false only if something returns true for each port specified
- ComponentLoader was refactored to allow easier injection of custom loaders when dealing with bundling tools like Browserify and Webpack

### Removed
- Removed `dropEmptyBrackets` option which was conflicting with asynchronous components. This results into empty brackets being forwarded to `error` outport, so make sure error handling components don't make false alerts on those.

## [0.7.6] - 2016-06-02
### Added
- Added support for `stream` datatype in ports, allowing streams to be passed as data packets

### Changed
- NoFlo Graphs now support case sensitive mode, which is possible to trigger via options

### Fixed
- Fixed ComponentLoader caching on Node.js

## [0.7.5] - 2016-05-02
### Added
- Added automatic bracket forwarding via `forwardBrackets` option. Enabled from `in` port to `out` and `error` ports by default.

### Changed
- Empty brackets are not forwarded to ports in `dropEmptyBrackets` list (defaults to `['error']`).
- IP metadata can easily be forwarded in simple components by using `output.pass()` instead of `output.sendDone()`.

## [0.7.4] - 2016-04-07
### Changed
- Minor network starting improvement

## [0.7.3] - 2016-04-07
### Changed
- Network uptime is now calculated from the first `start` event, not from initialization

### Fixed
- Fixed error handling on broken FBP manifest data
- Fixed network start callback when there are no defaults in a graph

## [0.7.2] - 2016-04-01
### Fixed
- Fixed FBP manifest caching
- Fixed non-triggering property being applied on triggering ports
- Fixed `input.getData()` crash on ports which have no packets yet

## [0.7.1] - 2016-03-31
### Fixed
- Fixed NoFlo subgraph component in build

## [0.7.0] - 2016-03-31
### Changed
- Switched component discovery and caching from `read-installed` to [FBP manifest](https://github.com/flowbased/fbp-manifest). `fbp.json` files can be generated using `noflo-cache-preheat`.
- Component Loader `listComponents` can now return errors as first callback argument
- Control ports don't receive bracket IPs, only data
- NoFlo's InternalSocket now always handles information packets as IP Objects, with conversion to/from legacy packet events done automatically. Use `socket.on('ip', function (ip) {})` to receive IP object

  This also changes behavior related to components or graphs in custom locations. The fbp-manifest tool only finds them from the default `components/` and `graphs/` subdirectories of the project
  base directory.

## [0.6.1] - 2016-03-30
### Changed
- NoFlo's IP Objects are now available via `noflo.IP`

## [0.6.0] - 2016-03-29
### Added
- New [IP Objects](https://github.com/noflo/noflo/issues/290) feature allowing bundling and handling of groups and packet data together
- New option to enable [cloning of packets](https://github.com/noflo/noflo/pull/375) when sending to multiple outbound connections
- New [Process API](https://github.com/noflo/noflo/pull/392) which replaces `WirePattern` and makes NoFlo component programming closer to Classical FBP

### Changed
- NoFlo `createNetwork` and `loadFile` methods can return errors as the first callback argument
- Graph-level [request isolation](https://github.com/noflo/noflo/issues/373) via `IP.scope` property

### Removed
- Removed the `noflo` executable in favor of [noflo-nodejs](https://www.npmjs.com/package/noflo-nodejs)
- Removed the deprecated `LoggingComponent` baseclass

## [0.5.21] - 2015-12-03
### Changed
- Made NoFlo component cache keep Component Loader paths also relative

## [0.5.20] - 2015-12-02
### Changed
- NoFlo network instances now default to `debug` mode, meaning that errors thrown by components are available via the `process-error` event
- If there are no listeners for the network `process-error` events or socket `error` event, then they are thrown
- This change of behavior fixes issues with stale state in WirePattern networks caused by downstream exceptions
- Debug mode can be disabled with `network.setDebug(false)`

## [0.5.18] - 2015-11-30
### Changed
- Make NoFlo component cache paths relative to project root

## [0.5.17] - 2015-11-27
### Added
- Added a new `noflo-cache-preheat` tool that can be used for improving start-up times in Node.js projects with large lists of dependencies. Can be used as a `postinstall` script

## [0.5.16] - 2015-11-27
### Changed
- Update the `read-installed` package to support scoped dependencies

## [0.5.15] - 2015-11-26
### Changed
- Support for [scoped NPM packages](https://docs.npmjs.com/getting-started/scoped-packages)

## [0.5.14] - 2015-09-25
### Changed
- EcmaScript 6 support in Component Loader
- Node.js 4.x compatibility (`setSource` requires `components/` directory to exist in base directory to work)

## [0.5.13] - 2015-04-22
### Changed
- Custom componentloader support when cache mode is enabled
- Optional support for [coffee-cache](https://www.npmjs.com/package/coffee-cache) when using `--cache`

## [0.5.12] - 2015-04-19
### Added
- Add support for [io.js](https://iojs.org/)
- Add `componentName` property for components telling the component name

### Changed
- Socket events now include edge metadata
- Node.js: component list can be cached for faster start-up time. Cache file is stored in `$BASEDIR/.noflo.json`

## [0.5.11] - 2014-10-23
### Added
- Added safeties for restarted networks to WirePattern

### Changed
- On Node.js ComponentLoader `setSource` now loads components virtually from `<baseDir>/components` to support relative module loading
- Subgraphs don't get unattached ports implicitly exported any longer. Register in/outports in the graph to make them available from the outside

## [0.5.10] - 2014-10-23
### Changed
- Port names are now validated to only contain lowercase alphanumeric characters or underscores
- `ComponentLoader.load` method now calls its callback with the Node.js style `error, instance` signature to allow catching component loading issues
- Graph merging support via the graph journal
- `getSource` now returns correct type for graphs
- Subgraph networks are started when the main network starts, instead of automatically on their own timing. As a fallback they will also start when any of their ports receives a `connect`
- Networks can now be stopped and restarted at will using the `stop` and `start` methods
- The running state of a NoFlo network can be now queried with the `isRunning` method
- NoFlo networks support FBP protocol debugging via the `setDebug` and `getDebug` methods
- `Ports.add` is now chainable
- The `start` port was removed from subgraphs

These changes mean that in situations where a subgraph is used standalone without a network around it, you need to call `component.start()` manually. This is typical especially in unit tests.

## [0.5.9] - 2014-08-05
### Changed
- Hotfix reverting backwards-incompatible changes in subgraph loading, see [#229](https://github.com/noflo/noflo/issues/229).

## [0.5.8] - 2014-08-04
### Added
- Added `dropInput` option for WirePattern to drop premature data while parameters not yet received. See [#239](https://github.com/noflo/noflo/issues/239)
- Addressable ports support in WirePattern. See [details](https://github.com/noflo/noflo/issues/240#issuecomment-51094257).

### Changed
- Updated `read-installed` to the latest version
- Updated JSON Schema for NoFlo graph definition format
- Low-level functions to add and remove graph inports at run-time, see [#242](https://github.com/noflo/noflo/pull/242)

### Fixed
- Fixed several issues in connections and data synchronization
- Fixes for default port values and IIPs in subgraphs.

## [0.5.7] - 2014-07-23
### Changed
- Ports now default to *not required*. Set the port option `required: true` the port needs to be connected in order for the component to work
- `MultiError` pattern is enabled by default when using `WirePattern` and supports `forwardGroups` option for error packets.
- `WirePattern` components now deal more consistently with groups and disconnect events

## [0.5.6] - 2014-06-23
### Changed
- Custom icon support for subgraphs via the `icon` key in graph properties
- Parameter support for `WirePattern` components, allowing them to have configuration parameters that need to be set only once. Example:

```coffeescript
component = new noflo.Component
component.inPorts.add 'path',
  datatype: 'string'
  required: true
component.inPorts.add 'delay',
  datatype: 'int'
  required: false
component.inPorts.add 'line',
  datatype: 'string'
component.inPorts.add 'repeat',
  datatype: 'int'
component.outPorts.add 'out',
  datatype: 'object'
component.outPorts.add 'error',
  datatype: 'object'
noflo.helpers.WirePattern component,
  in: ['line', 'repeat']
  out: 'out'
  params: ['path', 'delay']
  async: true
, (data, groups, out, callback) ->
  path = component.params.path
  delay = if component.params.delay then component.params.delay else 0
  doSomeThing path, delay, data.line, data.repeat, (err, res) ->
    return callback err if err
    out.send res
    callback()
```

## [0.5.5] - 2014-06-20
### Added
- New `CustomizeError` helper for passing information with Error objects in NoFlo. For example:

### Fixed
- Fixed an issue with `StreamSender` affecting WirePattern components dealing with multiple levels of grouping

```coffeescript
err = new Error 'Something went wrong'
noflo.helpers.CustomizeError err,
  groups: groups
  foo: 'bar'
c.error err
```

## [0.5.4] - 2014-06-11
### Added
- Added support for multiple outputs and reading/writing substreams as solid objects in `WirePattern`.
- Added `load` outport handing in `WirePattern` to make it a complete replacement for `AsyncComponent`.
- Added helpers for advanced error handling, see [#185](https://github.com/noflo/noflo/issues/185).
- Added `caching` option for OutPorts that makes them re-send their latest value to any newly-added connections, see [#151](https://github.com/noflo/noflo/issues/151) for example use cases.

### Changed
- The new [noflo-api-updater](https://www.npmjs.org/package/noflo-api-updater) tool assists in updating components to the latest NoFlo API
- `GroupedInput` helper has been renamed to `WirePattern` due to a bigger collection of synchronization options.
- The `WirePattern` helper has a new `ordered` option for choosing whether the output should be in same order as the incoming packets
- Options `group` and `forwardGroups` of `WirePattern` are made independent, so make sure to use `forwardGroups: true` if you need this feature together with `group: true`.

## [0.5.3] - 2014-05-31
### Added
- New component helpers for easier authoring

### Changed
- `integer` is accepted as an alias for the `int` datatype for ports
- `buffer` is now an accepted port datatype
- The Continuous Integration setup for NoFlo now runs on both [Linux](https://travis-ci.org/noflo/noflo) and [Windows](https://ci.appveyor.com/project/bergie/noflo)

### Fixed
- Fixed a bug with ComponentLoader `getSource` method when invoked early on in execution

The `MapComponent` helper is usable for synchronous components that operate on a single inport-outport combination:
```coffeescript
c = new noflo.Component
  inPorts:
    in:
      datatype: 'number'
  outPorts:
    out:
      datatype: 'number'
noflo.helpers.MapComponent c, (data, groups, out) ->
  out.send data * 2
```
The `GroupedInput` helper assists in building components that need to synchronize multiple inputs by groups:
```coffeescript
c = new noflo.Component
  inPorts:
    x:
      datatype: 'number'
    y:
      datatype: 'number'
  outPorts:
    radius:
      datatype: 'number'
noflo.helpers.GroupedInput c,
  in: ['x', 'y']
  out: 'radius'
, (data, groups, out) ->
  out.send Math.sqrt(data.x**2 + data.y**2)
```
`GroupedInput` can also synchronize via specific fields of object-type packets:
```coffeescript
helpers.GroupedInput c,
  in: ['user', 'message']
  out: 'signedMessage'
  field: 'request'
, (data, groups, out) ->
  out.send
    request: data.request
    user: data.user.name
    text: data.message.text
user.send {request: 123, id: 42, name: 'John'}
message.send {request: 123, id: 17, text: 'Hello world'}
{ request: 123, user: 'John', text: 'Hello world'}
```

## [0.5.2] - 2014-05-08
### Fixed
- Fixed a minor packaging issue

## [0.5.1] - 2014-05-08
### Changed
- Custom component loaders can be registered programmatically using the `registerLoader` method of NoFlo's ComponentLoader
- `contains` method for buffered inports returns the number of data packets the buffer has
- [Call stack exhaustion](https://github.com/noflo/noflo/issues/156) on very large graphs has been fixed
- The `error` outport of AsyncComponents now sends the group information of the original input together with the error
- The `error` method of regular ports can now also handle groups as a second parameter
- Ports can now list their attached sockets (by array index) via the `listAttached` method
- `function` is now an accepted datatype for ports
- There is now initial support for making connections to and from *addressable* ports with a specified index

In the FBP format, these can be specified with the bracket syntax:
```fbp
SomeNode OUT[2] -> IN OtherNode
'foo' -> OPTS[1] OtherNode
```
In the JSON file these are defined in connections by adding a integer to the `index` key of the `src` or `tgt` definition.
The NoFlo Graph class provides these with the following methods:
```
addEdgeIndex(str outNode, str outPort, int outIndex, str inNode, str inPort, int inIndex, obj metadata)
addInitiaIndex(mixed data, str inNode, str inPort, int inIndex, obj metadata)
```
If indexes are not specified, the fall-back behavior is to automatically index the connections based on next available slot in the port.

## [0.5.0] - 2014-03-28
### Added
- New methods for manipulating Graph metadata:
- New Graph transaction API for grouping graph changes. Transactions can be observed
- New Journal class, for following Graph changes and restoring earlier revisions. Currently supports `undo` and `redo`

### Changed
- Support for setting the default `baseDir` of Node.js NoFlo environment with `NOFLO_PROJECT_ROOT` env var (defaults to current working directory)
- Support for loading graph definitions via AJAX on browser-based NoFlo
- Support for delayed initialization of Subgraph components via ComponentLoader
- Component instances now get the node's metadata passed to the `getComponent` function
- Graph exports can now be renamed, and emit `addExport`, `removeExport`, and `renameExport` events
- [New port API](https://github.com/noflo/noflo/issues/136) allowing better addressability and metadata
- Graph's published ports are now declared in two separate `inports` and `outports` arrays to [reduce ambiguity](https://github.com/noflo/noflo/issues/118)
- [New component API](https://github.com/noflo/noflo/issues/97) allowing simpler component definition in both CoffeeScript and JavaScript:
- Support for dealing with component source code via ComponentLoader `setSource` and `getSource` methods

  - `setProperties`
  - `setInportMetadata`
  - `setOutportMetadata`
  - `setGroupMetadata`
  - `setNodeMetadata`
  - `setEdgeMetadata`
  - `startTransaction`
  - `endTransaction`
With the new API component ports can be declared with:
```coffeescript
@inPorts = new noflo.InPorts
@inPorts.add 'in', new noflo.InPort
  datatype: 'object'
  type: 'http://schema.org/Person'
  description: 'Persons to be processed'
  required: true
  buffered: true
```
The `noflo.Ports` objects emit `add` and `remove` events when ports change. They also support passing port information as options:
```coffeescript
@outPorts = new noflo.OutPorts
  out: new noflo.OutPort
    datatype: 'object'
    type: 'http://schema.org/Person'
    description: 'Processed person objects'
    required: true
    addressable: true
```
The input ports also allow passing in an optional *processing function* that gets called on information packets events.
```js
var noflo = require('noflo');
exports.getComponent = function() {
  var c = new noflo.Component();
  c.inPorts.add('in', function(event, payload) {
    if (packet.event !== 'data')
      return;
    // Do something with the packet, then
    c.outPorts.out.send(packet.data);
  });
  c.outPorts.add('out');
  return c;
};
```

## [0.4.4] - 2014-02-04
### Changed
- Support for CoffeeScript 1.7.x on Node.js

## [0.4.3] - 2013-12-06
### Changed
- ArrayPorts with attached sockets now return `true` for `isAttached` checks. There is a separate `canAttach` method for checking whether more can be added
- Icon support was added for both libraries and components using the set from [Font Awesome](http://fortawesome.github.io/Font-Awesome/icons/)
- Subgraphs now support closing their internal NoFlo network via the `shutdown` method
- Component Loader is able to load arbitrary graphs outside of the normal package manifest registration via the `loadGraph` method
- Component Loader of the main NoFlo network is now carried across subgraphs instead of instantiating locally
- Libraries can provide a custom loader for their components by registering a `noflo.loader` key in the manifest pointing to a CommonJS module
- Exported ports can now contain metadata
- It is possible to create named groups of nodes in a NoFlo graph, which can be useful for visual editors
- Components have an `error` helper method for sending errors to the `error` outport, or throwing them if that isn't attached

  - For libraries, register via the `noflo.icon` key in your `package.json` (Node.js libraries) or `component.json` (browser libraries)
  - For components, provide via the `icon` attribute

## [0.4.2] - 2013-09-28
### Changed
- Easier debugging: port errors now contain the name of the NoFlo graph node and the port

## [0.4.1] - 2013-09-25
### Changed
- NoFlo components can now implement a `shutdown` method which is called when they're removed from a network
- Graphs can contain additional metadata in the `properties` key
- NoFlo networks have now a `start` and a `stop` method for starting and stopping execution

## [0.4.0] - 2013-07-31
### Added
- New BDD tests written with [Mocha](http://visionmedia.github.io/mocha/) that can be run on both browser and server
- Adding IIPs to a graph will now emit a `addInitial` event instead of an `addEdge` event

### Changed
- The NoFlo engine has been made available client-side via the [Component](https://github.com/component/component) system
- All components have been moved to [various component libraries](http://noflojs.org/library/)
- [Grunt scaffold](https://github.com/bergie/grunt-init-noflo) for easily creating NoFlo component packages including cross-platform test automation
- NoFlo's internal FBP parser was removed in favor of the [fbp](https://github.com/noflo/fbp) package
- The `display` property of nodes in the [JSON format](https://github.com/bergie/noflo#noflo-graph-file-format) was removed in favor of the more flexible `metadata` object
- Support for renaming nodes in a NoFlo graph via the `renameNode` method
- Graph's `removeEdge` method allows specifying both ends of the connection to prevent ambiguity
- IIPs can now be removed using the `removeInitial` method, which fires a `removeInitial` event instead of `removeEdge`
- NoFlo Networks now support delayed starting
- The `isBrowser` method on the main NoFlo interface tells whether NoFlo is running under browser or Node.js
- Support for running under Node.js on Windows

Browser support:
Changes to components:
Development tools:
File format support:
Internals:

## [0.3.4] - 2013-07-05
### Added
- New `LoggingComponent` base class for component libraries

Internals:

## [0.3.3] - 2013-04-09
### Changed
- Build process was switched from Cake to [Grunt](http://gruntjs.com/)
- NoFlo is no longer tested against Node.js 0.6

Development:

## [0.3.2] - 2013-04-09
### Changed
- Ports now support optional type information, allowing editors to visualize compatible port types
- NoFlo ComponentLoader is now able to register new components and graphs and update package.json files accordingly
- [noflo-test](https://npmjs.org/package/noflo-test) provides a framework for testing NoFlo components

NoFlo internals:
  ``` coffeescript
  @inPorts =
    in: new noflo.ArrayPort 'object'
    times: new noflo.Port 'int'
  @outPorts =
    out: new noflo.Port 'string'
  ```
  ``` coffeescript
  loader = new noflo.ComponentLoader __dirname
  loader.registerComponent 'myproject', 'SayHello', './components/SayHello.json', (err) ->
    console.error err if err
  ```
New libraries:

## [0.3.1] - 2013-02-13
### Changed
- The NoFlo `.fbp` parser now [guards against recursion](https://github.com/bergie/noflo/pull/57) on inline subgraphs
- NoFlo subgraphs now inherit the directory context for component loading from the NoFlo process that loaded them
- Exported ports in NoFlo graphs are now supported also in NoFlo-generated JSON files
- Nodes in NoFlo graphs can now contain additional metadata to be used for visualization purposes. For example, in FBP format graphs:
- [noflo-filesystem](https://npmjs.org/package/noflo-filesystem) provides advanced file system components
- [noflo-github](https://npmjs.org/package/noflo-github) provides components for interacting with the GitHub service
- [noflo-git](https://npmjs.org/package/noflo-git) provides components for Git revision control system
- [noflo-oembed](https://npmjs.org/package/noflo-oembed) provides oEmbed protocol support
- [noflo-redis](https://npmjs.org/package/noflo-redis) provides Redis database components

NoFlo internals:
  ``` fbp
  Read(ReadFile:foo) OUT -> IN Display(Output:foo)
  ```
  will cause both the _Read_ and the _Display_ node to contain a `metadata.routes` field with an array containing `foo`. Multiple routes can be specified by separating them with commas
New component libraries:

## [0.3.0] - 2012-12-19
### Changed
- NoFlo's web-based user interface has been moved to a separate [noflo-ui](https://github.com/bergie/noflo-ui) repository
- The `noflo` shell command now uses `STDOUT` for debug output (when invoked with `--debug`) instead of `STDERR`
- [DOT language](http://en.wikipedia.org/wiki/DOT_language) output from NoFlo was made more comprehensive
- NoFlo graphs can now alias their internal ports to more user-friendly names when used as subgraphs. When aliases are used, the other free ports are not exposed via the _Graph_ component. This works in both FBP and JSON formats:
- All code was migrated from 4 spaces to 2 space indentation as recommended by [CoffeeScript style guide](https://github.com/polarmobile/coffeescript-style-guide). Our CI environment safeguards this via [CoffeeLint](http://www.coffeelint.org/)
- Events emitted by ArrayPorts now contain the socket number as a second parameter
- Initial Information Packet sending was delayed by `process.nextTick` to ensure possible subgraphs are ready
- The `debug` flag was removed from NoFlo _Network_ class, and the networks were made EventEmitters for more flexible monitoring
- The `isSubgraph` method tells whether a _Component_ is a subgraph or a regular code component
- Subgraphs loaded directly by _ComponentLoader_ no longer expose their `graph` port
- The `addX` methods of _Graph_ now return the object that was added to the graph
- NoFlo networks now emit `start` and `end` events
- Component instances have the ID of the node available at the `nodeId` property
- Empty strings and other falsy values are now allowed as contents of Initial Information Packets
- _ReadGroup_ now sends the group to a `group` outport, and original packet to `out` port
- _GetObjectKey_ can now send packets that don't contain the specified key to a `missed` port instead of dropping them
- _SetPropertyValue_ provides the group hierarchy received via its `in` port when sending packets out
- _Kick_ can now optionally send out the packet it received via its `data` port when receiving a disconnect on the `in` port. Its `out` port is now an ArrayPort
- _Concat_ only clears its buffers on disconnect when all inports have connected at least once
- _SplitStr_ accepts both regular expressions (starting and ending with a `/`) and strings for splitting
- _ReadDir_ and _Stat_ are now AsyncComponents that can be throttled
- _MakeDir_ creates a directory at a given path
- _DirName_ sends the directory name for a given file path
- _CopyFile_ copies the file behind the path received via the `source` port to the path received via the `destination` port
- _FilterPacket_ allows filtering packets by regular expressions sent to the `regexp` port. Non-matching packets are sent to the `missed` port
- _FirstGroup_ allows you to limit group hierarchies of packets to a single level
- _LastPacket_ sends the last packet it received when getting a disconnect to the inport
- _MergeGroups_ collects grouped packets from its inports, and sends them out together once each inport has sent data with the same grouping
- _SimplifyObject_ simplifies the object structures outputted by the _CollectGroups_ component
- _CountSum_ sums together numbers received from different inports and sends the total out
- _SplitInSequence_ sends each packet to only one of its outports, going through them in sequence
- _CollectUntilIdle_ collects packets it receives, waits a given time if there are new packets, and if not, sends them out
- [noflo-liquid](https://npmjs.org/package/noflo-liquid) provides Liquid Templating functionality
- [noflo-markdown](https://npmjs.org/package/noflo-markdown) provides Markdown conversion
- [noflo-diffbot](https://npmjs.org/package/noflo-diffbot) provides access to the Diffbot screen-scraping service

User interface:
  - Events from subgraphs are also visible when the `noflo` command is used with the additional `-s` switch
  - Contents of packets are shown when the `noflo` command is used with the additional `-v` switch
  - Shell debug output is no colorized for easier reading
  For FBP format graphs:
  ``` fbp
  EXPORT=INTERNALPROCESS.PORT:EXTERNALPORT
  ```
  For JSON format graphs:
  ``` json
  {
    "exports": [
      {
        "private": "INTERNALPROCESS.PORT",
        "public": "EXTERNALPORT"
      }
    ]
  }
  ```
NoFlo internals:
Changes to core components:
New core components:
New component libraries:

## [0.2.0] - 2012-11-13
### Added
- New _ComponentLoader_ to support loading components and subgraphs to installed NPM modules

### Changed
- Message Queue components were moved to [noflo-mq](https://npmjs.org/package/noflo-mq)
- HTML parsing components were moved to [noflo-html](https://npmjs.org/package/noflo-html)
- XML parsing components were moved to [noflo-html](https://npmjs.org/package/noflo-xml)
- YAML parsing components were moved to [noflo-html](https://npmjs.org/package/noflo-yaml)
- Web Server components were moved to [noflo-webserver](https://npmjs.org/package/noflo-webserver)
- CouchDB components were moved to [noflo-couchdb](https://npmjs.org/package/noflo-couchdb)
- BaseCamp API components were moved to [noflo-basecamp](https://npmjs.org/package/noflo-basecamp)
- Restful Metrics components were moved to [noflo-restfulmetrics](https://npmjs.org/package/noflo-restfulmetrics)
- The `noflo` command-line tool now has a new `list` command for listing components available for a given directory, for example: `$ noflo list .`
- NoFlo's own codebase was moved to direct requires making the NPM installation simpler
- [daemon](https://npmjs.org/package/daemon) dependency was removed from NoFlo's command-line tools
- _Merge_ only disconnects once all of its inports have disconnected
- _Concat_ only disconnects once all of its inports have disconnected
- _CompileString_'s `in` port is now an ArrayPort
- _GroupByObjectKey_ also supports boolean values for the matched keys
- _ReadDir_ disconnects after reading a directory
- _Drop_ allows explicitly dropping packets in a graph. The component performs no operations on the data it receives

The main change in 0.2 series was component packaging support and the fact that most component with external dependencies were moved to their own NPM packages:
To use the components, install the corresponding NPM package and change the component's name in your graph to include the package namespace. For example, `yaml/ParseYaml` for the _ParseYaml_ component in the _noflo-yaml_ package
User interface:
NoFlo internals:
Changes to core components:
New core components:

- `InternalSocket` now transports Information Packets through an `Edge` internally: bracket bookkeeping and connect/disconnect lifecycle stay on the socket, while `ip` and derived legacy events are emitted from edge delivery. Unbounded edges (the default) take a synchronous fast path preserving 1.x delivery timing exactly; a `highWaterMark` in the socket's edge metadata activates stream-based transport with admission backpressure
- The high-water mark hierarchy is fully wired: `edge.metadata.highWaterMark` wins over the source port's `highWaterMark` option (`outPorts.add('out', { highWaterMark: 16 })`), which wins over the network-level `highWaterMark` option; resolved when the network builds each edge's socket
- Networks expose `network.observe(callback)`: a transport-level middleware seeing every Information Packet on every edge (including IIP edges) before delivery, as `(ip, socket, next)`. The observability hook for fbp-protocol and Flowtrace
