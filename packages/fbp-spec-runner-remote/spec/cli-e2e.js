//     @noflo/fbp-spec-runner-remote - Remote fbp-spec runner over FBP Protocol 2.0
//     SPDX-License-Identifier: EUPL-1.2

/**
 * @file cli-e2e spec
 * @description The true end-to-end verification (work document #56): the
 *   committed `fbp-spec-runner-remote` binary driving a live `@noflo/runtime`
 *   over a real Reticulum transport — the same topology as the fbp-client
 *   interop suite. The spec process assembles the runtime hosting a
 *   TCPServerInterface on an ephemeral loopback port; the CLI is a spawned
 *   child process discovering the runtime by announce and running suites
 *   on ephemeral planes. Announce echo does not reliably reach
 *   late-joining clients, so the spec nudges the runtime's announce while
 *   the child's discovery window is open.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { GraphModel } from "@noflo/graph";
import { Component, ComponentLoader } from "@noflo/noflo";
import { assembleRuntime, bindReticulum } from "@noflo/runtime";
import { Identity, Reticulum } from "@reticulum/core";
import { TransportCore } from "@reticulum/core/src/transport/transport.js";
import { TCPServerInterface, useNodeStamper } from "@reticulum/node";

// The CLI spawn tests are meaningful on Node only: Bun's node:test shim
// rejects the re-exec'd runner's describe calls in ordinary processes,
// and Deno type-checks the spawned graph (the CLI imports the shared
// suite core, which imports @noflo/noflo — the JSDoc-imprecise sources
// scheduled for the type-surface audit). The library specs cover the
// session/driver semantics on Deno and Bun; the Node CI job owns the
// end-to-end (the in-process runner's CLI spec skips for the same
// reasons).
const isBun = /bun(\.exe)?$/.test(process.execPath);
const isDeno = typeof Deno !== "undefined";
const skipSpawn = isBun || isDeno;

// reticulum-js 0.10.0 emits RNS 1.6.1 announce/path-request stamps by
// default; a value-25.0 destination stamp mines for ~90 s even on the fast
// node:crypto engine, which would blow the suite's timeout. Peers accept
// unstamped traffic (stamp enforcement is off everywhere by default), so
// the test transport broadcasts without stamps; the spawned CLI child
// keeps production defaults. The knobs are class statics and deliberately
// cannot be opted out per instance via the `[stamps]` config.
TransportCore.STAMP_DESTINATIONS = false;
TransportCore.STAMP_PATH_REQUESTS = false;

/**
 * A passthrough component: `in` -> `out`.
 *
 * @returns {Component}
 */
function makeRepeat() {
  const c = new Component({
    inPorts: { in: { datatype: "all" } },
    outPorts: { out: { datatype: "all" } },
    process(input, output) {
      if (!input.hasData("in")) {
        return;
      }
      output.sendDone({ out: input.getData("in") });
    },
  });
  return c;
}

/**
 * An error-envelope component for the `envelope` operator.
 *
 * @returns {Component}
 */
function makeEnveloper() {
  const c = new Component({
    inPorts: { in: { datatype: "all" } },
    outPorts: { error: { datatype: "all" } },
    process(input, output) {
      if (!input.hasData("in")) {
        return;
      }
      const value = input.getData("in");
      if (typeof value === "string") {
        output.done();
        return;
      }
      output.sendDone({ error: [2, "test/Enveloper", "not a string"] });
    },
  });
  return c;
}

/**
 * A component whose outport stays silent: consumes and completes.
 *
 * @returns {Component}
 */
function makeSilent() {
  const c = new Component({
    inPorts: { in: { datatype: "all" } },
    outPorts: { out: { datatype: "all" } },
    process(input, output) {
      if (!input.hasData("in")) {
        return;
      }
      input.getData("in");
      output.done();
    },
  });
  return c;
}

/**
 * The catalog the runtime serves.
 *
 * @returns {Record<string, any>}
 */
function catalogSignatures() {
  const port = (id) => ({ id, type: "all" });
  const detail = {
    type: "elementary",
    in: [port("in")],
    out: [port("out")],
  };
  return {
    "test/Repeat": detail,
    "test/Silent": detail,
    "test/Enveloper": {
      type: "elementary",
      in: [port("in")],
      out: [port("error")],
    },
  };
}

/** The passing suite file the child runs. */
const PASSING_SUITES = [
  {
    name: "test/Repeat",
    topic: "component",
    component: "test/Repeat",
    cases: [
      {
        name: "simple",
        assertion: "should repeat",
        inputs: { in: 42 },
        expect: { out: { equals: 42 } },
      },
    ],
  },
  {
    name: "test/Enveloper",
    topic: "component",
    component: "test/Enveloper",
    cases: [
      {
        name: "envelope",
        assertion: "should carry the standard error envelope",
        inputs: { in: 42 },
        expect: { error: { envelope: { code: 2, source: "test/Enveloper" } } },
      },
    ],
  },
  {
    name: "test/Silent",
    topic: "component",
    component: "test/Silent",
    cases: [
      {
        name: "silence",
        assertion: "should stay silent",
        inputs: { in: 1 },
        expect: { out: [] },
      },
    ],
  },
];

/** The failing suite file the child runs. */
const FAILING_SUITES = [
  {
    name: "test/Repeat",
    topic: "component",
    component: "test/Repeat",
    cases: [
      {
        name: "wrong",
        assertion: "should fail",
        inputs: { in: 1 },
        expect: { out: { equals: 2 } },
      },
    ],
  },
];

describe("fbp-spec-runner-remote end-to-end over a live runtime", {
  skip: skipSpawn,
}, () => {
  /** @type {any} */
  let binding = null;
  /** @type {any} */
  let rns = null;
  /** @type {string} */
  let stateDir = "";
  /** @type {string} */
  let target = "";

  /**
   * Spawn the committed CLI binary as a child process.
   *
   * @param {string[]} args
   * @param {{ timeout?: number }} [options]
   * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
   */
  async function runCli(args, { timeout = 120_000 } = {}) {
    const child = spawn(
      process.execPath,
      [
        fileURLToPath(new URL("../src/cli.js", import.meta.url)),
        "--identity",
        path.join(stateDir, "identity.key"),
        ...args,
      ],
      { timeout },
    );
    // Nudge the runtime's announce while the child's discovery window is
    // open: announce echo is unreliable within a shared interface, so the
    // first discovery needs the push
    if (binding) {
      for (const delay of [1_500, 6_000]) {
        const timer = setTimeout(() => binding.destination.announce(), delay);
        timer.unref?.();
      }
    }
    /** @type {Buffer[]} */
    const out = [];
    /** @type {Buffer[]} */
    const err = [];
    child.stdout.on("data", (/** @type {Buffer} */ d) => out.push(d));
    child.stderr.on("data", (/** @type {Buffer} */ d) => err.push(d));
    return new Promise((resolve) => {
      child.on("close", (code) => {
        resolve({
          code: code ?? -1,
          stdout: Buffer.concat(out).toString(),
          stderr: Buffer.concat(err).toString(),
        });
      });
      child.on("error", () => {
        resolve({ code: -1, stdout: "", stderr: "spawn failed" });
      });
    });
  }

  before(async () => {
    // Same fast stamp engine the CLI child uses: announce stamps otherwise
    // mine inline on WebCrypto
    useNodeStamper();
    rns = new Reticulum({ logLevel: "warning" });
    const server = new TCPServerInterface({
      port: 0,
      listenIp: "127.0.0.1",
    });
    await server.connect();
    rns.addInterface(server, true);
    server.addEventListener("connection", (/** @type {any} */ event) => {
      rns.addInterface(event.detail, true);
    });
    target = `127.0.0.1:${/** @type {any} */ (server).server.address().port}`;
    const loader = new ComponentLoader({
      registry: {
        list: () => ({
          "test/Repeat": { getComponent: makeRepeat },
          "test/Enveloper": { getComponent: makeEnveloper },
          "test/Silent": { getComponent: makeSilent },
        }),
        get: (name) => {
          const factories = {
            "test/Repeat": makeRepeat,
            "test/Enveloper": makeEnveloper,
            "test/Silent": makeSilent,
          };
          return factories[name]
            ? Promise.resolve({ getComponent: factories[name] })
            : Promise.resolve(undefined);
        },
      },
    });
    const runtime = await assembleRuntime({
      graph: new GraphModel({ name: "main" }),
      catalog: { signatures: catalogSignatures },
      componentLoader: loader,
      capabilityPolicy: () => 0xff,
      capabilities: [
        "GRAPH_READ",
        "GRAPH_EDIT",
        "TELEMETRY_READ",
        "LIFECYCLE_CTRL",
        "COMPONENT_READ",
      ],
      autostart: false,
    });
    const serverIdentity = await Identity.generate();
    binding = await bindReticulum({
      runtime,
      reticulum: rns,
      identity: serverIdentity,
      nodeName: "spec-runtime",
    });
    stateDir = await mkdtemp(path.join(tmpdir(), "fbp-spec-remote-e2e-"));
  });

  after(async () => {
    binding?.stop?.();
    await rns?.stop?.().catch?.(() => {});
    if (stateDir) {
      await rm(stateDir, { recursive: true, force: true });
    }
  });

  it("runs passing suites to green TAP over the mesh", async () => {
    const specFile = path.join(stateDir, "passing.json");
    await writeFile(specFile, JSON.stringify(PASSING_SUITES));
    const { code, stdout, stderr } = await runCli([
      "--interface",
      target,
      "--runtime",
      "spec-runtime",
      specFile,
    ]);
    assert.equal(code, 0, stdout + stderr);
    assert.match(stdout, /tests 3/);
    assert.match(stdout, /pass 3/);
    assert.match(stdout, /fail 0/);
  });

  it("exits non-zero with the failing case named", async () => {
    const specFile = path.join(stateDir, "failing.json");
    await writeFile(specFile, JSON.stringify(FAILING_SUITES));
    const { code, stdout } = await runCli([
      "--interface",
      target,
      "--runtime",
      "spec-runtime",
      specFile,
    ]);
    assert.equal(code, 1, stdout);
    assert.match(stdout, /should fail/);
    assert.match(stdout, /fail 1/);
  });
});
