#!/usr/bin/env node
/**
 * (c) 2021-2026 Henri Bergius
 * @file jsr-publish-order.js
 * @description Compute the JSR publish order for the monorepo's packages.
 *
 * `deno publish` resolves a package's `jsr:` dependencies against the JSR
 * registry at *publish* time (unlike npm, where a version range resolves at
 * install time). A workspace dependency that has not been published yet is
 * an unresolvable reference and fails the publish. For example, publishing a
 * dependent before its dependency fails with:
 *
 *     unresolvable 'jsr:' dependency: '@noflo/…@^1.6.0',
 *     no published version matches the constraint
 *
 * So packages must publish dependencies-first. This script computes that
 * order from the actual dependency graph (`package.json` `dependencies`,
 * scoped to `@noflo/*` packages that carry a `jsr.json`). It keeps
 * alphabetical order among otherwise-ready packages, so the sequence is
 * deterministic. The JSR publish loop in `.github/workflows/publish.yml`
 * uses it.
 *
 * Usage: node `scripts/jsr-publish-order.js` [<repo root>]
 *   Prints one `packages/<dir>` line per JSR package, dependencies first.
 *   (Empty output while no package ships a jsr.json yet.)
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Computes the JSR-publishable packages in dependency-first order.
 *
 * @param {string} rootDir Repository root (containing `packages/`).
 * @returns {string[]} Package directory names (for example `["noflo", …]`), every
 *   package listed after all of its `@noflo/*` dependencies.
 * @throws {Error} when the `@noflo` dependency graph has a cycle.
 */
export function computePublishOrder(rootDir) {
  const packagesDir = join(rootDir, "packages");
  /**
   * jsr package name → directory + its intra-repo dependency names.
   * @type {Map<string, { dir: string, deps: Set<string> }>}
   */
  const byName = new Map();
  for (const dir of readdirSync(packagesDir)) {
    const jsrPath = join(packagesDir, dir, "jsr.json");
    const pkgPath = join(packagesDir, dir, "package.json");
    if (!existsSync(jsrPath) || !existsSync(pkgPath)) continue;
    const jsr = JSON.parse(readFileSync(jsrPath, "utf8"));
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    const deps = new Set(
      [
        Object.keys(pkg.dependencies ?? {}),
        Object.keys(pkg.peerDependencies ?? {}),
      ]
        .flat()
        .filter((d) => d.startsWith("@noflo/")),
    );
    // jsr.json `dependencies` entries with `jsr:` ranges are intra-repo
    // edges too (they take precedence over the npm resolution once used).
    for (const [dep, range] of Object.entries(jsr.dependencies ?? {})) {
      if (String(range).startsWith("jsr:")) deps.add(dep);
    }
    byName.set(jsr.name, { dir, deps });
  }

  const published = new Set();
  /** @type {string[]} */
  const order = [];
  while (order.length < byName.size) {
    // Ready = unpublished, with every intra-repo dependency already emitted
    // (dependencies outside this repo's JSR set are ignored — they resolve
    // against published versions). Alphabetical among ready peers.
    const ready = [...byName.entries()]
      .filter(
        ([name, { deps }]) =>
          !published.has(name) &&
          [...deps].every((d) => !byName.has(d) || published.has(d)),
      )
      .sort((a, b) => a[1].dir.localeCompare(b[1].dir));
    if (ready.length === 0) {
      throw new Error(
        "Cyclic @noflo dependency between packages with a jsr.json",
      );
    }
    for (const [name, { dir }] of ready) {
      published.add(name);
      order.push(dir);
    }
  }
  return order;
}

// CLI: print `packages/<dir>` lines when invoked directly.
if (import.meta.url === `file://${process.argv[1]}`) {
  const rootDir = process.argv[2] ?? process.cwd();
  for (const dir of computePublishOrder(rootDir)) {
    console.log(`packages/${dir}`);
  }
}
