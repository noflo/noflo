//     NoFlo - Flow-Based Programming for JavaScript
//     (c) 2021-2026 Henri Bergius
//     NoFlo may be freely distributed under the MIT license

/**
 * @module schema-table
 * @description Loads the runtime's schema table from installed packages
 *   (work document #37 phase 2): every dependency that ships a manifest
 *   with a schemas table contributes its digest-verified bodies to the
 *   grow-only store. The manifest is read in its canonical recfile form
 *   (`fbp-manifest.rec`, work document #60) with the legacy `noflo.json`
 *   form as fallback for trees that have not regenerated. This is the
 *   manifest-first rung of the WD #24 discovery ladder applied to schema
 *   bodies — the manifests are consumed as data, never as package
 *   dependencies. Disk access lives here, in the Node host; the
 *   {@link SchemaTable} itself is isomorphic.
 */
/* @ts-self-types="./schema-table.d.ts" */

import fs from "node:fs";
import path from "node:path";
import { parseFbpManifestRec } from "@noflo/loader-node";
import { SchemaTable } from "@noflo/runtime";

/**
 * Build a {@link SchemaTable} from the packages installed under a
 * project's `node_modules`: every package whose manifest carries a
 * `schemas` table is loaded, digest-verified. Packages without a schemas
 * table contribute nothing. Returns the table even when nothing loads —
 * an empty table answers all-nil, which is the legitimate no-table state.
 *
 * @param {string} baseDir Project root containing `node_modules`.
 * @returns {Promise<SchemaTable>}
 */
export async function schemaTableFromNodeModules(baseDir) {
  const table = new SchemaTable();
  // The project's own manifest first: the runtime serves its own schemas
  if (hasSchemaTable(readManifest(baseDir))) {
    await loadSchemaPackage(table, baseDir);
  }
  for (const pkgDir of await listPackages(baseDir)) {
    if (hasSchemaTable(readManifest(pkgDir))) {
      await loadSchemaPackage(table, pkgDir);
    }
  }
  return table;
}

/**
 * Load one installed package's schema set into a {@link SchemaTable}:
 * every `schemas` entry in the package's manifest has its body read
 * from the package's own `schemas/` directory and handed to the table,
 * which verifies it against the manifest's digest pin before it enters
 * the store — a mismatch is a corrupt closure and fails loudly. Entries
 * without a readable body path are skipped; a package without a schemas
 * table contributes nothing.
 *
 * @param {SchemaTable} table The table to load into.
 * @param {string} pkgDir Installed package directory.
 * @returns {Promise<number>} The number of bodies loaded.
 */
export async function loadSchemaPackage(table, pkgDir) {
  const manifest = readManifest(pkgDir);
  if (!manifest) {
    return 0;
  }
  let loaded = 0;
  for (const [id, entry] of Object.entries(manifest.schemas ?? {})) {
    const tableEntry = /** @type {{ digest: string, path?: string }} */ (entry);
    if (!tableEntry.path) continue;
    const bodyPath = path.join(pkgDir, tableEntry.path);
    if (!fs.existsSync(bodyPath)) continue;
    const body = JSON.parse(fs.readFileSync(bodyPath, "utf8"));
    await table.addPackageSchema(id, tableEntry.digest, body);
    loaded += 1;
  }
  return loaded;
}

/**
 * Reads a package's published manifest: the canonical recfile first,
 * the legacy JSON form as the fallback for trees that have not
 * regenerated (work document #60). A manifest unreadable in either form
 * is not a schema provider.
 *
 * @param {string} pkgDir Package directory.
 * @returns {Record<string, any>|null}
 */
function readManifest(pkgDir) {
  const recPath = path.join(pkgDir, "fbp-manifest.rec");
  if (fs.existsSync(recPath)) {
    try {
      return parseFbpManifestRec(fs.readFileSync(recPath, "utf8"));
    } catch {
      // Fall through to the legacy form
    }
  }
  const jsonPath = path.join(pkgDir, "noflo.json");
  if (fs.existsSync(jsonPath)) {
    try {
      return JSON.parse(fs.readFileSync(jsonPath, "utf8"));
    } catch {
      // A manifest unreadable as JSON is not a schema provider
      return null;
    }
  }
  return null;
}

/**
 * Whether a parsed manifest carries a non-empty schemas table.
 *
 * @param {Record<string, any>|null} manifest
 * @returns {boolean}
 */
function hasSchemaTable(manifest) {
  return Boolean(manifest?.schemas && Object.keys(manifest.schemas).length > 0);
}

/**
 * Walk `node_modules` breadth-wise: direct dependencies and, for scoped
 * packages, one level deeper. Nested node_modules are not traversed —
 * npm's flat install hoists everything the runtime can see anyway.
 *
 * @param {string} baseDir
 * @returns {Promise<string[]>} Package directories, sorted.
 */
async function listPackages(baseDir) {
  const depsDir = path.resolve(baseDir, "node_modules");
  if (!fs.existsSync(depsDir)) {
    return [];
  }
  /** @type {string[]} */
  const packages = [];
  for (const entry of fs.readdirSync(depsDir).sort()) {
    if (entry.startsWith(".")) {
      continue;
    }
    const entryPath = path.join(depsDir, entry);
    if (!entry.startsWith("@")) {
      if (fs.statSync(entryPath).isDirectory()) {
        packages.push(entryPath);
      }
      continue;
    }
    for (const scoped of fs.readdirSync(entryPath).sort()) {
      const scopedPath = path.join(entryPath, scoped);
      if (fs.statSync(scopedPath).isDirectory()) {
        packages.push(scopedPath);
      }
    }
  }
  return packages;
}
