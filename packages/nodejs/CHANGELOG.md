# Changelog
All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]
### Added
- Schema-table loading reads manifests in the canonical recfile form (`fbp-manifest.rec`, work document #60) with the legacy `noflo.json` form as fallback for trees that have not regenerated; an installed package's unreadable manifest still contributes nothing

## [2.0.0-alpha.17] - 2026-12-14
### Changed
- Component source writes (`0x25` non-signature payloads) are restricted to the project's own library namespace, consistent with the signature-stub path (work document #59 finding 8): a source write materializes into the project's `components/` directory and is evaluated in the project's module context, so a write naming another library's prefix would poison that library's catalog namespace. Foreign-prefix writes are rejected with a named error

## [2.0.0-alpha.16] - 2026-12-02

## [2.0.0-alpha.15] - 2026-11-30
### Added
- The package ships to JSR: `jsr.json` manifest with the programmatic `.` entry (`src/library.js`), generated TypeScript declarations for the `src/` modules (adjacent `.d.ts`, emitted by `npm run types`), and the leading module doc plus `@ts-self-types` pointer so JSR scores the typed surface. The existing `@noflo/nodejs` record on jsr.io receives its first versions with the next release
- `loadSchemaPackage(table, pkgDir)`: loads one installed package's schema set into a `SchemaTable`, digest-verifying every body against its manifest pin — the filesystem half of schema package loading, moved here from `@noflo/runtime`'s removed `SchemaTable.loadPackage` so the runtime core stays browser-clean (work document #18). `schemaTableFromNodeModules` now builds on it; skip semantics are unchanged (entries without a readable body path are skipped, packages without a schemas table contribute nothing)

## [2.0.0-alpha.14] - 2026-11-24
### Changed
- The `@reticulum/*` dependencies were bumped to reticulum-js 0.10.0 (`core`, `node`) and `@reticulum/dacar` 1.7.0, adopting RNS 1.6.1 parity: announce and path-request stamps are emitted by default, and link MTU discovery upgrades links above 500 bytes over interfaces that can carry larger frames. The host installs the `@reticulum/node` fast stamp engine (`useNodeStamper()`), so the first announce's value-25.0 stamp (~90 s of hashing) mines off the event loop in a worker thread; note it re-mines per process start, so every batch run and daemon restart pays it before announcing. Headless hosts can skip stamp mining entirely with `NOFLO_STAMPS=off` — peers accept unstamped traffic (stamp enforcement is off everywhere by default); the CLI test spawns use the same switch
### Fixed
- `noflo-nodejs` re-resolves every established link's capability mask after a `SIGHUP` Dacar reload (`RuntimeServer.refreshAuthorizations`): a revoked grant now bites live links instead of only the next one
- Signature-stub uploads and source reads validate the bare component name against the file-safe vocabulary before any `path.join` into the project's `components/` directory: a remote `0x25` signature write with a traversal name (`../package`) can no longer materialize a sidecar outside `components/` (the project manifest was one reachable target), and a `0x26` read with a traversal name no longer probes for sidecars outside the project

## [2.0.0-alpha.13] - 2026-10-19

## [2.0.0-alpha.12] - 2026-10-19
### Added
- The host's component catalog backs the `0x25`/`0x26` source hooks (work document #19): a source payload that classifies as a signature declaration — the on-disk sidecar shape noflo-ui materializes (`inports`/`outports` arrays; the grammars of component source and signature JSON do not overlap) — materializes as a `components/<name>.json` sidecar in the project workdir, canonicalized for byte-stable disk state, registers as a `StubComponent`, and re-derives the live signature snapshot in place, so the registry protocol's post-write refresh, `0x24` details, the registry hash, and the execution guard resolver all see the upload without a restart. The stub's identity is the project's own library namespace: uploads must use that prefix or none (a bare name registers under the full project-namespace name — what discovery re-derives on every boot), and uploads naming another library are rejected, since this host does not own those components. Implementation wins everywhere an implementation can live: a source file in the project's `components/`, a stored source (including the registry's `/${name}` key form for library-less packages), or any live catalog entry that is not itself a stub; refining an existing stub's signature stays allowed. Any other payload stores as component source through the registry's own `setSource`, implementing a stub in place. `0x26` reads report a stored implementation source over a sidecar, and round-trip a stub's sidecar as its source. `componentDetail` reports stub instances as the `stub` kind through the new core `isStub()`

## [2.0.0-alpha.11] - 2026-10-18

## [2.0.0-alpha.10] - 2026-10-17

## [2.0.0-alpha.9] - 2026-10-17

## [2.0.0-alpha.8] - 2026-10-17
### Changed
- The mesh attach (Reticulum init, identity load, and the runtime bind) now precedes the network start: a graph that finishes immediately under drain-based closing can no longer exit the process before the runtime has announced on the mesh. The announce line in batch mode therefore always precedes the run
- The host start gates on the persistor hydration only (`rns.persistorLoadPromise`) instead of `rns.ready()`: the latter also awaits the AutoInterface discovery start promise, which never settles on hosts without usable multicast connectivity (CI containers, offline machines) — the discovery start must not block the program. Announcing to nobody remains the documented behavior for interface-less hosts (upstream @reticulum/core should still fix the unsettled start promise)

## [2.0.0-alpha.7] - 2026-10-16

## [2.0.0-alpha.6] - 2026-10-16

## [2.0.0-alpha.5] - 2026-10-16

## [2.0.0-alpha.4] - 2026-10-16
### Removed
- The vestigial `@noflo/core` devDependency: nothing in the host imported it and no fixture wired a `core/` component. Under the 2.x dependency model (work document #25) applications declare their component dependencies — graphs wiring `core/*` resolve the essentials library from the application's own closure
- The runtime's schema table loads from installed packages' `noflo.json` schemas tables at host startup (work document #37 phase 2): `schemaTableFromNodeModules(baseDir)` walks the project's own manifest plus its installed dependencies, digest-verifying every body against its manifest pin; `createHost` wires it by default (`schemaTables: false` opts out). Manifests are consumed as data, never as package dependencies
### Changed
- Ingested into the `noflo/noflo` monorepo as `@noflo/nodejs` (work document #31): package renamed and versioned in the monorepo lockstep, git history preserved via `git filter-repo`. The 1.x runtime stack — `noflo-runtime-base`/`-websocket`/`-webrtc` over the fbp-protocol 1.x wire, WebSocket/WebRTC serving, secret-based auth, flowhub-registry pings, mDNS advertisement — is not carried forward. The modernized host re-architects around `@noflo/runtime` and FBP Protocol 2.0 over Reticulum
- Configuration moves from `flowhub.json` to layered `.noflo.json` (user-level, project-level, env, CLI, generated), with the mesh-facing surface replacing the socket-era options: the runtime's Reticulum identity is generated on first run and persisted in the transport storage, mesh attachment prefers the local shared Reticulum instance and falls back to AutoInterface (plus an optional rnsd uplink), and `--host`/`--port`/`--tls-*`/`--secret`/`--signaller`/`--mdns`/`--registry`/`--open` are gone
- Authorization is Dacar: the host evaluates grants from the node store the `dacar` CLI maintains (`DACAR_HOME`, default `~/.dacar`) — trust anchors, salts, and grants never appear in the host configuration, and the legacy static permission maps are gone. With no Dacar store the host runs fully deny-closed with a warning; `SIGHUP` re-reads the grant store after an external `dacar sync`
### Added
- Batch mode owns its shutdown: on network end the host stops itself and flushes the trace before the CLI exits, so an immediately-finishing graph cannot race the exit path
- Trace recording writes the streamable FBP Protocol 2.0 trace file format (`.flowtrace/*.trace`) via the core `Flowtrace` recorder and `assembleTraceFileFromRecorder`, flushed on network end, `SIGTERM`/`SIGINT`, and `SIGUSR2`
- Process errors now surface both in debug output and as `0x04 ERROR` trace events
- Programmatic entry `run(graph, options, preStart)` returning a `HostHandle` (network, mesh binding, trace recorder, stop)
- `README.md` rewritten for the 2.x host: configuration reference, mesh attachment, the Dacar grant workflow (granting access on the admin machine and delivering deltas to the runtime machine), signals, and the 1.x migration notes

## noflo-nodejs 0.15.3 (12-01-2024)
* Now using the community version of NoFlo UI by default

## noflo-nodejs 0.15.2 (29-12-2022)
* Options are now passed to the preStart callback when used as a library

## noflo-nodejs 0.15.1 (14-01-2021)
* Fixed graph properties when auto-saving

## noflo-nodejs 0.15.0 (14-12-2020)
* Updated to the new Promise-based NoFlo 1.4 APIs

## noflo-nodejs 0.14.0 (25-11-2020)
* Updated to the new built-in Flowtrace functionality in NoFlo 1.3.0

## noflo-nodejs 0.13.1 (16-11-2020)
* Compatibility with the TypeScript version of fbp-graph

## noflo-nodejs 0.13.0 (02-10-2020)
* Added support for WebRTC protocol as an alternative to WebSockets

## noflo-nodejs 0.12.5 (24-09-2020)
* Graphs created by fbp-spec for test execution purposes no longer get auto-saved

## noflo-nodejs 0.12.4 (23-09-2020)
* Specs sent by IDE via `setSource` are no also auto-saved

## noflo-nodejs 0.12.3 (23-09-2020)
* Graph names are used without namespace when auto-saving

## noflo-nodejs 0.12.2 (17-09-2020)
* Added auto-saving support for components written in TypeScript

## noflo-nodejs 0.12.1 (02-09-2020)
* Modified SSL warnings to be written to STDOUT instead of STDERR to improve operation with fbp-spec

## noflo-nodejs 0.12.0 (02-09-2020)
* Switched to the NoFlo 1.2 "network drives graph" mode for more accurate error handling
* Added support for discovering the noflo-nodejs runtime via mDNS

## noflo-nodejs 0.11.1 (26-02-2019)
Bugfixes:

* noflo-nodejs library mode also subscribes to runtime now, so that `autoSave` mode works

## noflo-nodejs 0.11.0 (25-02-2019)
New features:

* noflo-nodejs is now much easier to embed in existing Node.js applications as a library
* Added `--auto-save` option to enable saving edited graphs and components to disk automatically

## noflo-nodejs 0.10.1 (23-03-2018)
New features:

* Added `--open` option to control whether to open the runtime in user's IDE when started. Defaults to `true`.

## noflo-nodejs 0.10.0 (22-03-2018)
New features:

* Changed  configuration file `flowhub.json` to be automatically saved from command-line arguments, persisting settings like runtime ID and secret between runs
* Added support for encrypted WebSockets with `--tls-key` and `--tls-cert` options
* When Flowtracing is enabled with the `--trace` option, uncaught exceptions also trigger the trace to be saved
* Uncaught exceptions are now printed in a more readable format, with a truncated stack trace
* The runtime registry URL can now be configured with the `--registry` option
* Runtime registry pinging can be disabled with `--registry-ping=0`
* If running on a desktop machine, the runtime will be automatically opened in user's default browser
* Added compatibility with FBP Protocol version 0.7

Removal of deprecated features:

* Removed deprecated `noflo-nodejs-init` tool
* Removed deprecated `--register` option. Your runtime can be registered with Flowhub by opening it there

Internal changes:

* Ported noflo-nodejs from CoffeeScript to ES6

## noflo-nodejs 0.9.0 (05-11-2017)
* Compatibility with NoFlo 1.x

## noflo-nodejs 0.8.3 (12-05-2017)
Deprecations

* `noflo-nodejs --register` is **deprecated**, in favor of `flowhub-registry-register` or accessing the live URL.
Support will be removed in 0.9.x.

Breaking changes

* Registration with Flowhub is no longer done by default. Must be enabled using `--register true`

Additions

* All options/features are now available on `noflo-nodejs`, so `noflo-nodejs-init` can be skipped
* Support pinging Flowhub registry using option `--ping true` or envvar `NOFLO_RUNTIME_PING=true`
* Support specifying runtime id using `NOFLO_RUNTIME_ID` envvar
* Support passing runtime `id` in live URLs
* Now gives a warning when no `secret` is passed, since will not be able to connect over WebSocket (no permissions)
* Supports Flowhub "Edit as Project" feature, by passing component namespace via FBP protocol

Bugfixes:

* Fixed --version being called --0.8.x
* Fixed --permissions not having effect on commandline

## noflo-nodejs 0.8.1 (2017-03-01)
* Updated to **NoFlo 0.8.x**

## noflo-nodejs 0.7.0 (2016-03-31)
* Updated to **NoFlo 0.7.x**

## noflo-nodejs 0.6.1
* Support for [Flowtrace](https://github.com/flowbased/flowtrace) when using `--trace` option.
* For long-running programs, flowtrace dumps can be triggered via `SIGUSR2` Unix signal

## noflo-nodejs 0.5.0
* Implements FBP protocol version 0.5. Use of a runtime `secret` is now enforced
* Support for `--debug`, `--verbose` and `--capture-exception` flags to tune logging behavior.
* Support for `--host` and `--port` options, with defaults. Port also respects PORT envvar.
* Support for multiple levels of `permissions` based on provided secret and configured
* Support for a `--batch` mode, where process exists when graph stops. Intended to replace the `noflo` executable
* Several FBP protocol fixes from noflo-runtime-base 0.5.x. Should now work with [fbp-spec](https://github.com/flowbased/fbp-spec)
* Registration with Flowhub registry is optional, just warning

## noflo-nodejs 0.0.6
* ...
