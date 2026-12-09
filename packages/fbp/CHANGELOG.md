# Changelog

## [Unreleased]
### Added
- Package README with a full `.fbp` language reference (processes, connections, array ports, IIPs, exports, metadata, annotations)
- Edge metadata support: connections may carry metadata on the arrow (`A OUT -(key=value)> IN B`), parsed to `connection.metadata` and rendered by `toFBP`; known numeric keys (`x`, `y`, `ui.x`, `ui.y`, `highWaterMark`) are cast to numbers, other values are typed by the editor-side metadata catalog
### Changed
- `toFBP()` no longer writes visual coordinates into `.fbp` source — both the canonical `x`/`y` and the legacy `ui.x`/`ui.y` spellings (Volvelle plain-text conformance, `file_formats.md` §4.4: coordinates are view state and stay out of the canonical graph file). The parser still accepts coordinate suffixes for legacy files; UI shells persist layout through the `.layout.tsv` sidecar (`serializeLayout`/`applyLayout` in `@noflo/graph`)

## [2.0.0-alpha.16] - 2026-12-02

## [2.0.0-alpha.15] - 2026-11-30

## [2.0.0-alpha.14] - 2026-11-24
### Fixed
- The JSON value scanner (IIP literals in .fbp sources) caps nesting depth at 128 — a deeply nested adversarial payload now fails the parse instead of exhausting the stack — and defines prototype-named keys (`__proto__`, `constructor`, `prototype`) as own data properties, mirroring the MsgPack decoder

## [2.0.0-alpha.13] - 2026-10-19

## [2.0.0-alpha.12] - 2026-10-19

## [2.0.0-alpha.11] - 2026-10-18

## [2.0.0-alpha.10] - 2026-10-17

## [2.0.0-alpha.9] - 2026-10-17

## [2.0.0-alpha.8] - 2026-10-17

## [2.0.0-alpha.7] - 2026-10-16

## [2.0.0-alpha.6] - 2026-10-16

## [2.0.0-alpha.5] - 2026-10-16

## [2.0.0-alpha.4] - 2026-10-16
### Added

- `.fbp` grammar extension (2.x): metadata values may carry `.` and `-` — float and negative coordinates (`Node(Comp:x=10.5,y=-22.5)`), which the reference `fbp` parser rejects. Documented divergence: for every input the reference accepts, `parse` behaves identically; the extension only widens acceptance.

### Fixed

- The component metadata grammar now matches the reference parser's acceptance exactly for non-extended inputs, and `toFBP()` emits float coordinates instead of dropping them

### Added

- `toFBP()`: the `.fbp` writer — renders a canonical graph document (the `GraphModel.serialize()` shape) as `.fbp` DSL source, the inverse of `parse()` for nodes, edges with port indexes, IIPs, and exports. Groups have no DSL representation; metadata is limited to what the syntax carries (finite `x`/`y` coordinates and safe scalar strings). Deterministic output, verified by round-trip through `parse()`.

## [2.0.0-alpha.3] - 2026-10-10

## [2.0.0-alpha.1] - 2026-10-08
### Added
- The npm tarball now ships generated TypeScript declarations (adjacent `.d.ts` files) and declares them via `types`; JSR publishing added (`jsr.json`)
- Initial implementation of the `@noflo/fbp` parser for the `.fbp` flow definition language
- Hand-written recursive-descent parser in zero-dependency modern ESM, targeting Node.js, Deno, Bun, and browsers
- Output is the FBP graph JSON format (processes, connections, inports, outports, groups, properties)
- Semantic compatibility with the reference `fbp` parser, verified by differential parity tests running both parsers with the same explicit options
- Defaults to `caseSensitive: true` per the NoFlo 2.x case-sensitivity policy
- Syntax errors report line/column positions
- Corpus entries reclassified to match actual reference-parser behavior: `Read(ReadFile)DATA->IN …` (missing whitespace) and bare `true`/`null` node names are rejected; `A (a) -> B(b)` and two default port declarations on one line are accepted, matching the reference parser exactly under both case-sensitivity settings
