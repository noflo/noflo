#!/usr/bin/env node

/**
 * (c) 2021-2026 Henri Bergius
 * SPDX-License-Identifier: EUPL-1.2
 * @file cli module
 * @description The remote fbp-spec runner command line interface (work
 *   document #56): runs fbp-spec datasheet (.rec) and JSON suites against
 *   an FBP Protocol 2.0 runtime over Reticulum, via node:test. Output
 *   follows the default node:test reporter; the exit code reflects test
 *   results.
 *
 *   The leaf entry owns the platform wiring (`@reticulum/node` transports,
 *   process I/O); the library modules stay isomorphic.
 *
 * Usage:
 *   fbp-spec-runner-remote [options] <file-or-dir> [...]
 */
/* @ts-self-types="./cli.d.ts" */

import { spawnSync } from "node:child_process";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { after, before, describe } from "node:test";
import { fileURLToPath } from "node:url";
import { compileSuite } from "@noflo/fbp-spec-runner/compiler";
import { loadSuitesFromFile } from "@noflo/fbp-spec-runner/loader";
import { executeRemoteTestCase } from "./driver.js";
import { createSession } from "./session.js";

const HELP = `Usage: fbp-spec-runner-remote [options] <file-or-dir> [...]

Options:
  --runtime <name>   Runtime to discover by announce name
  --dest <hex>       Known runtime destination hash (skips discovery)
  --interface <h:p>  rnsd TCP interface to attach to (default 127.0.0.1:4242)
  --identity <file>  Client identity key (default ~/.fbp-spec-runner/identity.key,
                     env FBP_SPEC_IDENTITY)
  --quiet-ms <n>     Telemetry-quiet window for silence assertions (default 300)
  -h, --help         Show this help

Runs fbp-spec datasheet (.rec) and JSON suites against an FBP Protocol 2.0
runtime.
Each case runs on its own ephemeral plane; the runtime's granted
capabilities must cover GRAPH_READ, GRAPH_EDIT, LIFECYCLE_CTRL,
TELEMETRY_READ, and COMPONENT_READ.`;

/**
 * Recursively collect spec files from a path.
 *
 * @param {string} target
 * @param {string[]} [files]
 * @returns {Promise<string[]>}
 */
async function collectSpecFiles(target, files = []) {
  const stats = await stat(target);
  if (stats.isFile()) {
    files.push(target);
    return files;
  }
  const entries = await readdir(target, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const filePath = path.join(target, entry.name);
    if (entry.isDirectory()) {
      await collectSpecFiles(filePath, files);
    } else if (/\.(rec|json)$/.test(entry.name)) {
      files.push(filePath);
    }
  }
  return files;
}

/**
 * Parse CLI arguments. A `-1` code signals the help short-circuit (exit 0).
 *
 * @param {string[]} argv
 * @returns {{ code: number, targets: string[], runtime?: string, dest?: string, iface: string, identity: string, quietMs?: number }}
 */
export function parseArgs(argv = []) {
  /** @type {any} */
  const state = {
    code: 0,
    targets: [],
    iface: "127.0.0.1:4242",
    identity:
      process.env.FBP_SPEC_IDENTITY ??
      path.join(homedir(), ".fbp-spec-runner", "identity.key"),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined) {
        throw new Error(`${arg} requires a value`);
      }
      return v;
    };
    if (arg === "--runtime") state.runtime = value();
    else if (arg === "--dest") state.dest = parseDest(value());
    else if (arg === "--interface") state.iface = value();
    else if (arg === "--identity") state.identity = value();
    else if (arg === "--quiet-ms") state.quietMs = parseQuietMs(value());
    else if (arg === "-h" || arg === "--help") {
      console.log(HELP);
      state.code = -1;
    } else if (arg.startsWith("--")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      state.targets.push(arg);
    }
  }
  if (state.code === 0 && !state.runtime && !state.dest) {
    console.error(
      `No runtime target: pass --runtime <name> or --dest <hex>\n\n${HELP}`,
    );
    state.code = 1;
  }
  return state;
}

/**
 * Parse a destination hash given as hex. Odd-length tails and non-hex
 * characters are usage errors, not silent zeros.
 *
 * @param {string} hex
 * @returns {string}
 */
function parseDest(hex) {
  if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length % 2 !== 0) {
    throw new Error(`--dest must be an even-length hex string, got '${hex}'`);
  }
  return hex;
}

/**
 * Parse the silence quiet window in milliseconds.
 *
 * @param {string} raw
 * @returns {number}
 */
function parseQuietMs(raw) {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`--quiet-ms must be a non-negative number, got '${raw}'`);
  }
  return parsed;
}

/**
 * The identity file adapter: `Identity.loadOrGenerate` semantics — nil
 * only for a genuinely absent key, every other read error fails loud.
 *
 * @param {string} file
 * @returns {{ loadKey: () => Promise<Uint8Array|null>, saveKey: (bytes: Uint8Array) => Promise<void> }}
 */
function identityAdapter(file) {
  return {
    async loadKey() {
      try {
        return await readFile(file);
      } catch (error) {
        if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") {
          return null;
        }
        throw error;
      }
    },
    async saveKey(bytes) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, bytes);
    },
  };
}

/**
 * Register all suites under the test runner, sharing one session. The
 * session opens in the describe's `before` hook and closes in `after`, so
 * the process exits when the run completes.
 *
 * @param {{ files: string[], runtime?: string, dest?: string, iface?: string, identity?: string, quietMs?: number }} state
 * @returns {void}
 */
export function registerSuites(state) {
  const iface = state.iface ?? "127.0.0.1:4242";
  const identityFile =
    state.identity ?? path.join(homedir(), ".fbp-spec-runner", "identity.key");
  /** @type {any} */
  let session = null;
  describe("remote fbp-spec run", async () => {
    before(async () => {
      const [host, portText] = iface.split(":");
      const { Identity, Reticulum } = await import("@reticulum/core");
      const { FileStorageAdapter, TCPClientInterface, useNodeStamper } =
        await import("@reticulum/node");
      useNodeStamper();
      const rns = new Reticulum({
        logLevel: "warning",
        storageAdapter: new FileStorageAdapter(
          path.join(path.dirname(identityFile), "state"),
        ),
      });
      const tcpIface = new TCPClientInterface({
        name: "fbp-spec-runner-remote",
        host: host || "127.0.0.1",
        port: Number(portText || 4242),
      });
      await tcpIface.connect();
      rns.addInterface(tcpIface, true);
      const identity = await Identity.loadOrGenerate(
        identityAdapter(identityFile),
      );
      const destinationHash = state.dest
        ? Uint8Array.from(
            /** @type {string} */ (state.dest).match(/../g) ?? [],
            (/** @type {string} */ byte) => Number.parseInt(byte, 16),
          )
        : undefined;
      session = await createSession({
        reticulum: rns,
        identity,
        nodeName: state.runtime,
        destinationHash,
        timeoutMs: 30_000,
      });
      session.rns = rns;
    });
    after(async () => {
      if (session) {
        await session.close();
        // The transport keeps the event loop alive after the run — the
        // explicit stop is what lets the inner test process exit
        await session.rns?.stop?.().catch?.(() => {});
      }
    });

    for (const file of state.files) {
      const suites = await loadSuitesFromFile(file);
      for (const suite of suites) {
        compileSuite(suite, {
          loader: undefined,
          execute: (_loader, suiteArg, testCase, timeout) =>
            executeRemoteTestCase(session, suiteArg, testCase, timeout, {
              quietMs: state.quietMs,
            }),
        });
      }
    }
  });
}

/**
 * CLI entry point: resolve spec files, or exit with a usage error.
 *
 * @param {string[]} argv
 * @returns {Promise<{ code: number, files: string[], runtime?: string, dest?: string, iface?: string, identity?: string, quietMs?: number }>}
 */
export async function main(argv = process.argv.slice(2)) {
  let state;
  try {
    state = parseArgs(argv);
  } catch (error) {
    console.error(`${error.message}\n\n${HELP}`);
    return { code: 1, files: [] };
  }
  if (state.code !== 0) {
    return { code: state.code === -1 ? 0 : state.code, files: [] };
  }
  if (state.targets.length === 0) {
    console.error(`No spec files given\n\n${HELP}`);
    return { code: 1, files: [] };
  }
  const files = [];
  for (const target of state.targets) {
    await collectSpecFiles(target, files);
  }
  if (files.length === 0) {
    console.error(`No .rec/.json spec files found under given paths`);
    return { code: 1, files: [] };
  }
  return { ...state, files };
}

const invokedDirectly =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedDirectly) {
  if (!process.env.FBP_SPEC_REMOTE_UNDER_TEST) {
    // Running as a plain script: parse and validate args, then re-exec
    // under `node --test` so test failures produce a non-zero exit code
    // and standard reporting. A dedicated flag (rather than
    // NODE_TEST_CONTEXT) marks the re-exec, so inherited runner
    // environments don't confuse us.
    const argv = process.argv.slice(2);
    const state = await main(argv);
    if (state.code !== 0) process.exit(state.code);
    const env = /** @type {Record<string, string | undefined>} */ ({
      ...process.env,
      FBP_SPEC_REMOTE_UNDER_TEST: "1",
      FBP_SPEC_REMOTE_ARGS: JSON.stringify(argv),
    });
    // The inner runner must behave as top-level: strip any inherited test
    // runner context, or it reports over IPC instead of stdout.
    delete env.NODE_TEST_CONTEXT;
    const child = spawnSync(
      process.execPath,
      [
        "--test",
        // The Reticulum transport keeps handles open past the last test;
        // teardown is best effort, so force the exit once the run completes
        "--test-force-exit",
        "--test-reporter=spec",
        fileURLToPath(import.meta.url),
      ],
      {
        stdio: "inherit",
        env,
      },
    );
    process.exit(child.status ?? 1);
  }
  // Under the test runner: register the suites requested via env
  const args = JSON.parse(process.env.FBP_SPEC_REMOTE_ARGS || "[]");
  const state = await main(args);
  if (state.code !== 0) process.exit(state.code);
  registerSuites(state);
}
