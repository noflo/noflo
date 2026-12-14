# Changelog

## [Unreleased]

## [2.0.0-alpha.17] - 2026-12-14
### Fixed
- The CLI discovers recfile datasheet (`.rec`) suites: the directory walk still collected `.yaml`/`.yml`/`.json` files from before the datasheet migration, silently skipping `.rec` files in directories while the shared loader (datasheet/JSON-only) would reject the collected YAML at load time. Discovery now matches the in-process runner (`.rec`/`.json`), with help text and the no-files error updated
### Added
- Package README: suite formats (recfile datasheets canonical, legacy JSON accepted, YAML converted with `fbp-spec-to-rec`), CLI flags, runtime capability requirements, ephemeral-plane execution semantics, and the module map

## [2.0.0-alpha.16] - 2026-12-02

## [2.0.0-alpha.15] - 2026-11-30
### Added
- Initial package: the remote fbp-spec runner over FBP Protocol 2.0 (work document #56). Each case runs on its own ephemeral plane of a discovered runtime — fixture graph built through `0x14` ops, network started with `0x40`, case inputs sent as `0x47` through client streams held open across steps, results observed as flowtrace DATA events on the `0x32` telemetry stream, plane dropped with `0x15`. Suites run through the shared `@noflo/fbp-spec-runner` core (loader, compiler, assertions, fixture), so in-process and remote backends execute the same suite files identically. Remote divergences are documented in the driver: wall-clock case timeouts, telemetry-flush send latency, and a telemetry-quiet window as the quiescence drain for silence assertions
