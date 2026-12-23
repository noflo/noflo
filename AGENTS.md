## Type definitions

Every API interface needs to have TypeScript definitions in JsDoc format. Run `npm run types` after every change to verify compatibility.

## Formatting

Fix formatting with `npm run format` after any changes to source files or tests.

## Monorepo lockstep

All packages in this monorepo must stay mutually compatible at every commit. When a change breaks another package's API surface, update that dependent package in the same change set. Alternatively use a stacked commit within the same review. Then `npm test` stays green across all workspaces. Do not leave a workspace depending on an API that no longer exists.

- ✅ **Always**: keep the version lockstep across the monorepo. Every workspace package's `package.json` `version` (and its `jsr.json` `version`, where the package ships one) matches the monorepo's current version. New packages are created at the current version, not at a stale one. External dependencies outside the monorepo (for example `@noflo/core`) keep their own cadence and are not part of this rule
- ✅ **Always**: keep workspace-to-workspace dependency ranges pointing at the current version (for example `^2.0.0-alpha.3`), in `dependencies`, `devDependencies`, and `peerDependencies` alike

## 2.x migration

At this point we work on the NoFlo 2.x roadmap. Keep the migration guides and other docs in `documentation/` up-to-date.

## Browser tests

Browser verification (`npm run test:browser`, work document #18) is opt-in. Playwright browsers are not installed in every development environment (Termux on Android cannot host them). The test always runs in the CI "Test with Firefox" job. Locally the launcher skips with a notice when no Playwright browser cache is present.

## Licensing

NoFlo core (`packages/noflo`) remains MIT-licensed. If we migrate other pre-existing NoFlo libraries into this monorepo, they also keep their MIT license. The condition is 3rd party contributions in the codebase that remains. Otherwise they get EUPL-1.2. In case of uncertainty, ask user.

Any greenfield work (new packages) will be EUPL-1.2. Exception: `@noflo/graph` is MIT despite being greenfield. It is a runtime dependency of MIT-licensed `@noflo/noflo`. A maintainer decision (2026-10-08) requires dependencies of MIT packages to stay MIT, so the core ships without license conflicts. Copyright attribution: Flowhub UG closed in 2020, so new work is `(c) 2021-2026 Henri Bergius`, with historical attribution lines preserved below it

## Boundaries

In addition to the global boundaries:

- ✅ **Always**: document major changes in the per-package `CHANGELOG.md` (Unreleased segment)
- ✅ **Always**: keep the npm `files` list in `package.json` updated whenever a change adds, removes, or relocates paths that ship in the package. A stale list means the tarball silently misses or leaks files. Verify with `npm pack --dry-run` when unsure
- 🚫 **Never**: update the root-level `CHANGELOG.md`. That is done as part of the release process
