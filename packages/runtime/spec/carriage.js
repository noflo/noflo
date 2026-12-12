/**
 * (c) 2021-2026 Henri Bergius
 * SPDX-License-Identifier: EUPL-1.2
 * @file spec/carriage.js
 * @description Oversized-frame carriage server behavior (work document
 *   #57): over-MDU replies ride the `0x33` carrier, token-form source
 *   reads and writes resolve against the upload path, and telemetry
 *   flushes split to the peer MDU — every family proven at the
 *   431-byte protocol MDU floor, since LoRa-class links never negotiate
 *   larger.
 */

import assert from "node:assert";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import {
  CAPABILITY,
  CMD_FRAME_REF,
  decodeCompManifest,
  decodeCompSourceRes,
  decodeFlowtraceChunk,
  decodeFrameRef,
  encodePubsubSub,
  fitsMdu,
} from "@noflo/fbp-protocol";
import {
  RegistryProtocol,
  RuntimeServer,
  TelemetryProtocol,
} from "../src/index.js";
import { staticPolicy } from "./policy.js";

/**
 * Content-addressed token the way the binding derives it: truncated
 * SHA-256 hex of the bytes.
 *
 * @param {Uint8Array} bytes
 * @returns {string}
 */
const tokenOf = (bytes) =>
  createHash("sha256").update(bytes).digest("hex").slice(0, 32);

/** A catalog whose signature count parametrizes manifest size. */
function testCatalog(components = 1) {
  const signatures = Object.fromEntries(
    Array.from({ length: components }, (_, i) => [
      `mylib/Comp${i}`,
      { type: "elementary", in: [], out: [] },
    ]),
  );
  const bigSource = `// big\n// ${"x".repeat(2000)}\n`;
  /** @type {string[]} */
  const written = [];
  return {
    catalog: {
      signatures: async () => signatures,
      writeSource: async (name, source) => {
        written.push(`${name}:${source}`);
      },
      readSource: async (name) => (name === "mylib/Comp0" ? bigSource : null),
    },
    written,
    bigSource,
  };
}

/**
 * A server wired with a fake carriage and upload store: the serve side
 * records capability gates; the upload side is content-addressed and
 * single-use, mirroring the binding's semantics.
 */
async function wiredCarriageServer(components = 1) {
  const { catalog, written, bigSource } = testCatalog(components);
  /** @type {{sent: {bytes: Uint8Array, context: any}[]}} */
  const log = { sent: [] };
  /** @type {{bytes: Uint8Array, capability: number}[]} */
  const served = [];
  const resources = new Map();
  const uploads = new Map();
  const server = new RuntimeServer({
    capabilityPolicy: staticPolicy(),
    send: (bytes, context) => log.sent.push({ bytes, context }),
    broadcast: () => {},
    capabilities: [
      "COMPONENT_READ",
      "COMPONENT_WRITE",
      "GRAPH_READ",
      "TELEMETRY_READ",
    ],
    carriage: {
      fits: (bytes, context) => fitsMdu(bytes, context?.mdu ?? 431),
      serve: async (bytes, _context, capability) => {
        const token = tokenOf(bytes);
        served.push({ bytes, capability });
        resources.set(token, bytes);
        return token;
      },
    },
    resolveUpload: (token, _context) => {
      // Single-use, per-link in the real binding
      const bytes = uploads.get(token) ?? null;
      if (bytes) uploads.delete(token);
      return bytes;
    },
  });
  const registry = new RegistryProtocol({ catalog });
  await registry.refresh();
  registry.register(server);
  await server.authorize("link-1", "test-identity");
  // The constrained link context is its own authorization subject
  await server.authorize(constrained, "test-identity");
  return { server, log, served, resources, uploads, written, bigSource };
}

/** The link-1 context: a fake link pinned at the protocol MDU floor. */
const constrained = { mdu: 431, send: () => {} };

/** The one decoded outbound frame, auth excluded. */
function oneFrame(log) {
  const frames = log.sent.filter((entry) => entry.bytes[1] !== 0x02);
  assert.equal(frames.length, 1, "exactly one reply expected");
  return frames[0].bytes;
}

describe("0x33 carriage on registry replies", () => {
  it("carries an over-MDU manifest as a resource reference", async () => {
    const { server, log, served, resources } = await wiredCarriageServer(34);
    // 34 components cannot fit one 431-byte packet at ~90-100 B/entry
    server.handlers.get(0x20)({ localRegistryHash: "nope" }, constrained);
    await new Promise((resolve) => setTimeout(resolve, 4));
    const bytes = oneFrame(log);
    const carrier = decodeFrameRef(bytes);
    assert.equal(carrier.cmd, CMD_FRAME_REF);
    // The served resource decodes as the full manifest
    const servedEntry = served.find((s) => tokenOf(s.bytes) === carrier.token);
    assert.ok(servedEntry, "the carrier token names served bytes");
    assert.equal(servedEntry.capability, CAPABILITY.COMPONENT_READ);
    const manifest = decodeCompManifest(
      /** @type {Uint8Array} */ (resources.get(carrier.token)),
    );
    assert.equal(Object.keys(manifest.entries).length, 34);
  });

  it("sends an inline manifest when it fits the peer MDU", async () => {
    const { server, log, served } = await wiredCarriageServer();
    server.handlers.get(0x20)({ localRegistryHash: "nope" }, constrained);
    await new Promise((resolve) => setTimeout(resolve, 4));
    const bytes = oneFrame(log);
    assert.equal(bytes[1], 0x22, "small catalogs answer inline");
    assert.equal(served.length, 0);
  });

  it("carries over-MDU detail replies with the family capability", async () => {
    const { server, log, served } = await wiredCarriageServer();
    // One small reply fits the full MDU and answers inline
    server.handlers.get(0x23)({ names: ["mylib/Comp0"] }, constrained);
    await new Promise((resolve) => setTimeout(resolve, 4));
    // The single-giant-component edge: shrink the peer MDU instead
    const tiny = { mdu: 40 };
    // A carried send is capability-gated like any delivery: the fake
    // small-MDU context is a link, so it must be authorized.
    await server.authorize(tiny, "test-identity");
    server.handlers.get(0x23)({ names: ["mylib/Comp0"] }, tiny);
    await new Promise((resolve) => setTimeout(resolve, 4));
    const frames = log.sent.filter((e) => e.bytes[1] !== 0x02);
    assert.ok(frames.length >= 1);
    const carrier = decodeFrameRef(frames.at(-1).bytes);
    assert.equal(
      served.find((s) => tokenOf(s.bytes) === carrier.token).capability,
      CAPABILITY.COMPONENT_READ,
    );
  });
});

describe("0x26 source reads over the MDU", () => {
  it("answers a big source with the token form and serves the bytes", async () => {
    const { server, log, served, bigSource } = await wiredCarriageServer();
    server.handlers.get(0x26)({ componentName: "mylib/Comp0" }, constrained);
    await new Promise((resolve) => setTimeout(resolve, 4));
    const bytes = oneFrame(log);
    const decoded = decodeCompSourceRes(bytes);
    assert.equal(decoded.source, undefined);
    assert.ok(decoded.rnsToken, "big sources answer as the token form");
    const servedEntry = served.find(
      (s) => tokenOf(s.bytes) === decoded.rnsToken,
    );
    assert.ok(servedEntry);
    assert.equal(servedEntry.capability, CAPABILITY.COMPONENT_READ);
    assert.equal(new TextDecoder().decode(servedEntry.bytes), bigSource);
  });

  it("answers a nil source inline regardless of MDU", async () => {
    const { server, log } = await wiredCarriageServer();
    server.handlers.get(0x26)({ componentName: "nope/None" }, constrained);
    await new Promise((resolve) => setTimeout(resolve, 4));
    const bytes = oneFrame(log);
    const decoded = decodeCompSourceRes(bytes);
    assert.equal(decoded.source, null);
  });
});

describe("0x25 source writes over the MDU", () => {
  it("resolves the upload reference and consumes it single-use", async () => {
    const { server, log, uploads, written, bigSource } =
      await wiredCarriageServer();
    const bytes = new TextEncoder().encode(bigSource);
    const token = tokenOf(bytes);
    uploads.set(token, bytes);
    server.handlers.get(0x25)(
      { componentName: "mylib/Comp0", rnsToken: token },
      constrained,
    );
    await new Promise((resolve) => setTimeout(resolve, 4));
    assert.deepEqual(written, [`mylib/Comp0:${bigSource}`]);
    // Single-use: the same token no longer resolves
    server.handlers.get(0x25)(
      { componentName: "mylib/Comp0", rnsToken: token },
      constrained,
    );
    await new Promise((resolve) => setTimeout(resolve, 4));
    assert.equal(written.length, 1);
    const frames = log.sent.filter((e) => e.bytes[1] !== 0x02);
    assert.equal(frames.length, 1, "the second write is rejected");
    assert.equal(frames[0].bytes[1], 0x17);
  });

  it("writes an inline source without touching the upload path", async () => {
    const { server, written } = await wiredCarriageServer();
    server.handlers.get(0x25)(
      { componentName: "mylib/Comp0", source: "const x = 1;" },
      constrained,
    );
    await new Promise((resolve) => setTimeout(resolve, 4));
    assert.deepEqual(written, ["mylib/Comp0:const x = 1;"]);
  });
});

describe("telemetry flushes split to the peer MDU", () => {
  it("emits multiple fitting chunks for a big buffer", async () => {
    const transport = { log: { sent: [] } };
    const captureSend = (bytes, context) =>
      transport.log.sent.push({ bytes, context });
    const server = new RuntimeServer({
      capabilityPolicy: staticPolicy(),
      send: captureSend,
      capabilities: ["TELEMETRY_READ", "GRAPH_READ"],
      carriage: {
        fits: (bytes, context) => fitsMdu(bytes, context?.mdu ?? 431),
        serve: async () => "unused",
      },
    });
    const host = new EventTarget();
    const telemetry = new TelemetryProtocol({ host, flushFloorMs: 0 });
    telemetry.register(server);
    await server.authorize("link-1", "test-identity");
    await server.authorize(constrained, "test-identity");
    server.handleFrame(
      encodePubsubSub({
        subId: "sub-1",
        targetType: "network",
        targetId: "main",
        requestedFlushIntervalMs: 0,
      }),
      constrained,
    );
    // A storm: ~200 IP events, each with a real payload — the telemetry
    // host reports `ip` events with the engine's IP shape
    for (let i = 0; i < 200; i += 1) {
      host.dispatchEvent(
        new globalThis.CustomEvent("ip", {
          detail: {
            type: "data",
            data: `packet-value-${i}`.repeat(3),
            socket: {
              from: [`node-${i % 10}`, "out"],
              to: [`node-${(i + 1) % 10}`, "in"],
            },
          },
        }),
      );
    }
    telemetry.flushAll();
    await new Promise((resolve) => setTimeout(resolve, 4));
    const chunks = transport.log.sent.filter((e) => e.bytes[1] === 0x32);
    assert.ok(chunks.length > 1, "a storm must split into multiple chunks");
    let count = 0;
    for (const { bytes } of chunks) {
      assert.ok(fitsMdu(bytes, 431), `chunk is ${bytes.length} bytes`);
      count += decodeFlowtraceChunk(bytes).events.length;
    }
    assert.equal(count, 200, "no events dropped by the split");
  });
});
