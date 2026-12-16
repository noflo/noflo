# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]
### Added
- The generator emits the published manifest as `fbp-manifest.rec` — the canonical Volvelle Recfile form (work document #60), byte-stable on regeneration — and the `fbp-manifest generate` CLI writes only that form: `noflo.json` is legacy and read-only
- Graph signature derivation reads a dependency's published manifest recfile (legacy `noflo.json` as fallback), so dependencies resolve from published data

### Changed
- The CLI command renames from `noflo-manifest` to `fbp-manifest`, matching the ecosystem-scoped artifact naming: the command generates published manifests for the fbp ecosystem, not NoFlo-specific ones. The manifest model's `format: "noflo-manifest"` discriminator is unchanged — it is the #25 content-model vocabulary, not the command name

### Fixed
- Graph signature derivation consults a dependency's published manifest by the node's component reference instead of the node name, so the manifest-first path no longer silently degrades to the loader fallback for `.fbp` graphs whose node names differ from their component names; the data-first path also no longer instantiates the graph for metadata the graph document itself does not carry

## [2.0.0-alpha.17] - 2026-12-14

## [2.0.0-alpha.16] - 2026-12-02

## [2.0.0-alpha.15] - 2026-11-30

## [2.0.0-alpha.14] - 2026-11-24

## [2.0.0-alpha.13] - 2026-10-19

## [2.0.0-alpha.12] - 2026-10-19

## [2.0.0-alpha.11] - 2026-10-18

## [2.0.0-alpha.10] - 2026-10-17

## [2.0.0-alpha.9] - 2026-10-17

## [2.0.0-alpha.8] - 2026-10-17

## [2.0.0-alpha.7] - 2026-10-16
### Fixed
- The manifest generation is deterministic across runtimes: `readdirSync` order differs between Node and Deno, which made the generated component/graph order — and therefore the `noflo.json` bytes — depend on the runtime that produced them. Component files, graph files, and the `schemas/` walk are now sorted before processing

- Schema artifact support in the manifest (work document #37 phase 1): a `schemas` table (id → digest, path, computed `implements` closure, the body's `examples`), an `anonymousSchemas` digest-keyed section for hoisted inline port schemas, and a `foreignSchemas` section for references resolved through the dependency closure. The generator pins authoring-sugar `$ref`/`$id` forms into absolute `urn:noflo:` URNs (writing the published bytes back, idempotently), hoists inline port schemas into content-addressed `schemas/<digest>.json` entries, derives each port's in-band guard from its schema (or lints an explicit guard against the projection), and enforces the publish gate: closure resolvability, reserved-namespace ownership (`std`, `ui`, `runtime`, `noflo`, `assembly`), cross-document reference cycles, closed interfaces, meta-schema identity against the artifacts shipped from `@noflo/fbp-protocol`, and dependency digest mismatches. Manifest ports carry the final `schema` (id + digest) and `guard` fields
- The revision-acceptance backstop (work document #37 §2, §11): a schema revision that no longer accepts a prior revision's `examples` fails publish — the prior examples ride the previously generated `noflo.json`, so the check stays offline and self-contained. Full JSON Schema 2020-12 validation via `ajv`, with references resolved from the local closure only (never the network) and the extension keywords riding the lenient path. Dependency-class constraint: `ajv` is a regular dependency of this package because the gate must run wherever the generator runs — which is acceptable only because `@noflo/manifest` is itself publish tooling, always a devDependency of publishing libraries, and must never become a runtime dependency of any package; runtime code consumes `noflo.json` as data, never as a package

## [2.0.0-alpha.1] - 2026-10-10
### Added

- Initial release: publish-time component manifest generation for NoFlo
  libraries, implementing the published-manifest design
- CLI (`noflo-manifest generate [baseDir]`) writing `noflo.json`
- Elementary signature harvest via `getComponent()` execution at publish
  time; data-first graph signature derivation from wired components'
  signatures or their published manifests, with a loader fallback
- Component kind vocabulary (`elementary`/`subgraph`), per-component
  platform derivation from static import analysis, Assembly Line
  convention detection, fbp-spec suite association, library
  self-description (npm, git source + revision, loader flag), and the
  namespaces map for data-only closure resolution
