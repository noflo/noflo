# Changelog

## [Unreleased]

## [2.0.0-alpha.17] - 2026-12-14
### Changed
- Compiled datasheet cases always use the pairwise step-array form: `inputs` (and `expect`, when the case asserts) are arrays of step objects, one entry per step — single-step cases included. A bare-object `inputs` with an array value is exactly the legacy packet-list deviation, so the compiled model never emits one and array packet payloads are unambiguous for cross-implementation readers; the suite loader stays permissive and still accepts legacy bare-object JSON suites
### Added
- `fbp-spec-to-rec` converter (`./convert` export and bin): one-way conversion of legacy fbp-spec YAML/JSON suites into recfile datasheets, one suite per output file, with the conversion verified to parse back before anything is written. The vendored YAML parser now lives only on this conversion path
### Changed
- The suite loader and CLI are datasheet/JSON-only: YAML suites are no longer executed. `.yaml`/`.yml` inputs produce an error pointing at the converter; the package's own YAML fixtures are migrated to datasheets and conformance vectors
### Added
- `approx` expectation operator: the actual value must be a finite number within `epsilon` of `value`. Declared profile addition for the recfile datasheets' float-tolerant DSP-style assertions (work document #58 item 4); spelled `approx <value> +/- <epsilon>` in datasheets, `{ approx: { value, epsilon } }` in JSON suites
- `Expect-Error` accepts the full predicate vocabulary: a bare value is the envelope-code shorthand, a predicate payload (`path $.message equals Foo`) applies verbatim to the error-port packet
- Precise error reporting in datasheet parsing: JSON-shaped values (starting with `{`, `[` or `"`) must parse as JSON — malformed payloads are `source:line:` errors carrying the JSON fault, never silent bareword strings
- Recfile datasheet suites: `.rec` files are now a supported suite format and the canonical authoring form of fbp-spec (work document #58). A datasheet is a Volvelle Recfile whose `Case` records describe one component's behavior — the `Fixture` line is the pinout, each case a behavior-table row; `Send-<Port>`/`Expect-<Port>` fields encode the pairwise step sequence, with consecutive `Expect-` lines ANDing on the same packet and a bare `[]` meaning silence. Parsed by the new `./datasheet` export; the CLI discovers `.rec` files alongside YAML/JSON. Conformance vectors pin the rec↔JSON compilation for cross-implementation readers (MicroFlo native, work document #58 item 3)

## [2.0.0-alpha.16] - 2026-12-02

## [2.0.0-alpha.15] - 2026-11-30
### Added
- The backend modules are published as package export subpaths (`./compiler`, `./network`, `./assertions`, `./loader`, `./fixture`), matching the JSR export map: alternate execution backends build on the shared suite core without deep-importing `src/` (work document #56, consumed by `@noflo/fbp-spec-runner-remote`)
### Fixed
- Suites using the classic fbp-spec schema now resolve the component under test from the `component` field (`topic: "component"`), instead of loading the literal topic "component"; topic-as-component remains the shorthand form
### Added
- `envelope` expectation operator for the volvelle platform standard error envelope: matches a 3-element `[code, source, message]` array by required `code` and optional `source`/`message`, each with deep equality. A declared profile operator shared with MicroFlo's native evaluator (work document #56)
- Silence expectations: an empty expectation list (`expect: { port: [] }`) asserts the port received no data packets during the step window. The network is awaited into quiescence (aggregate load 0 across a macrotask drain turn with no new arrivals) before evaluation, bounded by the case timeout. Previously an empty list wrongly waited for any packet and applied no checks (work documents #20 update #5, #56)

## [2.0.0-alpha.14] - 2026-11-24

## [2.0.0-alpha.13] - 2026-10-19

## [2.0.0-alpha.12] - 2026-10-19

## [2.0.0-alpha.11] - 2026-10-18

## [2.0.0-alpha.10] - 2026-10-17

## [2.0.0-alpha.9] - 2026-10-17

## [2.0.0-alpha.8] - 2026-10-17

## [2.0.0-alpha.7] - 2026-10-16
### Fixed

- Fixture graphs with addressable exported ports now honor the declared port index when the runner attaches its sockets: previously the index was dropped and exports bound in iteration order, making multi-connection fixtures order-dependent (found by the `@noflo/assembly-utils` Merge fixtures)
### Added
- Explicit graph fixture support, compatible with the reference fbp-spec runner: suites may declare `fixture: {type: 'json', data: ...}` (FBP graph JSON) or `fixture: {type: 'fbp', data: ...}` (FBP DSL source, parsed case-insensitively like the reference `fbp` parser). Fixture graphs run as real NoFlo networks sharing the suite's ComponentLoader, with inputs and expectations addressed through the graph's exported inports and outports. New `./fixture` module resolves fixture graphs with fbp-spec-compatible error messages
- fbp-spec error semantics: a data packet arriving on a port named `error` fails the case unless the case expects data on that port; the port can also be asserted against like any other
- Expectation operator semantics aligned with the released fbp-spec@0.8.0: `contains` matches array members with deep equality and supports deep-equal subset checks on objects; `above`/`below` accept any ordered values, not just numbers; `haveKeys`/`includeKeys` take keys from any value without an upfront object type check; `noterror` passes non-errors silently. The `type` operator keeps chai `a()` type-name semantics (`array`, `null`, `date`, `regexp`), matching the released chai-based fbp-spec — the unreleased ESM rewrite of fbp-spec switching it to `typeof` was fixed upstream in fbp-spec itself
- The package ships to JSR: `jsr.json` manifest with the CLI (`.`) and the programmatic modules (`./compiler`, `./network`, `./assertions`, `./loader`) as entrypoints, generated TypeScript declarations for the `src/` modules and the vendored bundles (adjacent `.d.ts`, emitted by `npm run types`), and `@ts-self-types` pointers so JSR scores the typed surface

## [2.0.0-alpha.2] - 2026-10-09
- Socket event wiring uses the EventTarget API (`addEventListener`), so running the tester no longer emits NoFlo EventEmitter deprecation warnings

## [2.0.0-alpha.1] - 2026-10-08
### Added
- Initial implementation of the in-process fbp-spec runner: YAML (multi-suite) and JSON spec loading, `node:test`-based suite/case compilation with skip and timeout support, deterministic data-IP execution with pairwise input/expect sequences, and the full fbp-spec expectation operator vocabulary (`equals`, `above`, `below`, `type`, `haveKeys`, `includeKeys`, `contains`, `noterror`, `path`) mapped to `node:assert/strict`
- Vendored, version-pinned third-party bundles for JSONPath and YAML parsing (see `vendor/`), regenerable via `node utils/generate-vendors.js`
