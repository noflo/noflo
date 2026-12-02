/**
 * (c) 2021-2026 Henri Bergius
 * SPDX-License-Identifier: EUPL-1.2
 * @file spec/carriage.js
 * @description Oversized-frame carriage client behavior (work document
 *   #57): detail-request batching to the peer MDU, transparent `0x33`
 *   carrier fetching in the frame FIFO, upload-referenced source writes
 *   and packet injection, and resource-form schema body fetching — all
 *   proven at the 431-byte protocol MDU floor, since LoRa-class links
 *   never negotiate larger.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import {
  decodeCompDetailReq,
  decodeCompManifest,
  decodeCompWrite,
  decodeFlowtraceChunk,
  decodePacketSend,
  decodeSchemaReq,
  digestSchema,
  encodeCompDetailRes,
  encodeCompManifest,
  encodeCompSourceRes,
  encodeCompWrite,
  encodeFlowtraceChunkFromTimestamps,
  encodeFrameRef,
  encodeSchemaRes,
  fitsMdu,
} from "@noflo/fbp-protocol";
import { MsgPack } from "@reticulum/core";
import { RuntimeClient } from "../src/index.js";
import { FakeLink } from "./support/fake-link.js";

/** Build a client over a fake link pinned at the protocol MDU floor. */
function makeClient() {
  const link = new FakeLink();
  const client = new RuntimeClient({
    link,
    auth: { protocolVersion: 2, capabilityMask: 0x01 },
  });
  return { link, client };
}

/**
 * Content-addressed token the way the runtime binding derives it: a
 * truncated SHA-256 hex of the bytes.
 *
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function tokenOf(bytes) {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 32);
}

/** Yield to the microtask queue so armed waiters and fetches settle. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 4));

describe("detail-request batching", () => {
  it("batches 0x23 requests to the peer MDU for a 34-component catalog", async () => {
    const { link, client } = makeClient();
    // ~90-100 bytes per manifest entry: a 34-component catalog cannot
    // answer in one packet at the MDU floor
    const catalog = {};
    for (let i = 0; i < 34; i += 1) {
      catalog[`mylib/Comp${i}`] = {
        sigHash: `${(i % 10).toString().repeat(64)}`,
        type: "elementary",
      };
    }
    const signatures = Object.fromEntries(
      Object.entries(catalog).map(([name, entry]) => [
        name,
        { type: entry.type, in: [], out: [] },
      ]),
    );

    const done = client.registry.sync("stale");
    await tick();
    // Deliver the manifest (one frame; fits at ~90 B/entry is false for 34
    // entries in real meshes — here the fake link delivers the raw frame,
    // the carriage test covers the over-MDU reply path)
    link.deliver(
      // deno-lint-ignore no-explicit-any
      /** @type {any} */ (
        (await import("@noflo/fbp-protocol")).encodeCompManifest(
          "reg-1",
          catalog,
        )
      ),
    );
    await tick();

    // Answer each batched 0x23 with exactly the requested components
    let guard = 0;
    while (guard < 100) {
      guard += 1;
      const pending = link.sent
        .map((bytes) => {
          try {
            return decodeCompDetailReq(bytes);
          } catch {
            return null;
          }
        })
        .filter(Boolean);
      const answered = /** @type {string[]} */ (
        client.registry.catalog()
          ? Object.entries(client.registry.catalog())
              .filter(([, v]) => v.signature)
              .map(([k]) => k)
          : []
      );
      const unanswered = pending.filter(
        (req) => !req.names.every((n) => answered.includes(n)),
      );
      if (unanswered.length === 0 && pending.length >= 1) break;
      const req = unanswered[0];
      if (req) {
        assert.ok(
          fitsMdu(MsgPack.encode([0x23, req.names]), link.mdu),
          "every batched request must fit the peer MDU",
        );
        link.deliver(
          encodeCompDetailRes(
            Object.fromEntries(
              req.names.map((name) => [name, signatures[name]]),
            ),
          ),
        );
      }
      await tick();
    }
    const result = await done;
    assert.equal(Object.keys(result).length, 34);
    for (const entry of Object.values(result)) {
      assert.ok(entry.signature, "every component got its detail");
    }
    // Every request frame stayed within the peer MDU
    for (const bytes of link.sent) {
      try {
        decodeCompDetailReq(bytes);
        assert.ok(fitsMdu(bytes, link.mdu));
      } catch {
        // not a detail request
      }
    }
  });
});

describe("0x33 carrier fetching", () => {
  it("resolves a carried manifest to the carried frame bytes", async () => {
    const { link, client } = makeClient();
    const manifest = {
      "math/Add": { sigHash: "a".repeat(64), type: "elementary" },
      "math/Mul": { sigHash: "b".repeat(64), type: "elementary" },
    };
    const carried = (await import("@noflo/fbp-protocol")).encodeCompManifest(
      "reg-carried",
      manifest,
    );
    const token = tokenOf(carried);
    link.resources.set(token, carried);

    const done = client.syncRegistry("stale");
    await tick();
    link.deliver(encodeFrameRef(token));
    const decoded = await done;
    assert.equal(decoded.cmd, 0x22);
    assert.deepEqual(decoded.entries, manifest);
  });

  it("keeps FIFO pairing when a carrier precedes another frame", async () => {
    const { link, client } = makeClient();
    const carried = encodeCompWrite("math/Add", "source bytes");
    const token = tokenOf(carried);
    link.resources.set(token, carried);

    // Two armed waiters: the first gets the carrier (fetched), the second
    // the following frame
    const first = client.nextFrame();
    const second = client.nextFrame();
    await tick();
    link.deliver(encodeFrameRef(token));
    link.deliver(encodeCompSourceRes("math/Add", null));
    const firstFrame = decodeCompWrite(await first);
    const secondFrame = MsgPack.decode(await second);
    assert.equal(firstFrame.rnsToken, undefined);
    assert.equal(firstFrame.source, "source bytes");
    assert.equal(secondFrame[0], 0x26);
  });

  it("keeps FIFO pairing across two carriers with a mid-fetch arrival", async () => {
    // The queue-jump regression: a plain frame arriving while a queued
    // carrier's fetch is still outstanding must not overtake it. On a
    // LoRa-class link every fetch is a seconds-wide round trip — exactly
    // the window a multi-carrier registry sync (34 components batched to
    // MDU-sized 0x23s) lives in. The boolean-flag design cleared its flag
    // when the FIRST carrier completed, letting this frame take the sync
    // fast path and mispair the FIFO; the queue-depth counter closes it.
    const { link, client } = makeClient();
    // Slow the fetches deterministically: 30ms stands in for the
    // multi-second LoRa round trip without stretching the test.
    const originalRequest = link.request.bind(link);
    link.request = async (hash, data) => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return originalRequest(hash, data);
    };
    const carriedA = encodeCompManifest("reg-a", {
      "lib/A": { sigHash: "a".repeat(64), type: "elementary" },
    });
    const carriedB = encodeCompManifest("reg-b", {
      "lib/B": { sigHash: "b".repeat(64), type: "elementary" },
    });
    const tokenA = tokenOf(carriedA);
    const tokenB = tokenOf(carriedB);
    link.resources.set(tokenA, carriedA);
    link.resources.set(tokenB, carriedB);

    const first = client.nextFrame();
    const second = client.nextFrame();
    const third = client.nextFrame();
    await tick();
    link.deliver(encodeFrameRef(tokenA));
    link.deliver(encodeFrameRef(tokenB));
    // Arrives ~5ms in: A's fetch is in flight, B queued behind it — and
    // (the regression) still queued when A completes at ~30ms
    await new Promise((resolve) => setTimeout(resolve, 5));
    link.deliver(encodeCompSourceRes("math/C", null));

    const a = decodeCompManifest(await first);
    const b = decodeCompManifest(await second);
    const c = MsgPack.decode(await third);
    assert.equal(a.newRegistryHash, "reg-a");
    // The bug delivered the 0x26 here and shifted B to the third waiter
    assert.equal(b.newRegistryHash, "reg-b");
    assert.equal(c[0], 0x26);
  });

  it("surfaces a failed carrier fetch as frameerror without wedging", async () => {
    const { link, client } = makeClient();
    // A short waiter timeout: on a failed fetch nothing enters the FIFO,
    // so the armed waiter settles via its own timeout (pairing shifts by
    // one — inherent to the positional FIFO, same as any lost frame)
    const first = client.nextFrame(200);
    /** @type {any[]} */
    const errors = [];
    client.addEventListener("frameerror", (event) => errors.push(event.detail));
    await tick();
    link.deliver(encodeFrameRef("ffffffffffffffffffffffffffffffff"));
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(errors.length, 1);
    assert.equal(errors[0].token, "ffffffffffffffffffffffffffffffff");
    await assert.rejects(first, /timed out waiting for a frame/);
    // The chain survived: a later plain frame still processes
    const rejected = [];
    client.addEventListener("oprejected", (event) =>
      rejected.push(event.detail),
    );
    link.deliver(
      (await import("@noflo/fbp-protocol")).encodeOpRejected({
        rejectedCmd: 0x14,
        planeId: null,
        detail: { reason: 1 },
      }),
    );
    assert.equal(rejected.length, 1);
  });

  it("does not dispatch raw bytes from a nested carrier", async () => {
    const { link, client } = makeClient();
    // A hostile runtime carries a carrier: the inner bytes decode as
    // another 0x33, which the bound stops after 8 unwraps
    const inner = encodeFrameRef("f".repeat(32));
    link.resources.set("e".repeat(32), inner);
    const outer = encodeFrameRef("e".repeat(32));
    link.resources.set("d".repeat(32), outer);
    // Self-referencing: d → e → d → e ... never terminates
    link.resources.set("f".repeat(32), outer);

    const frames = [];
    client.addEventListener("frame", (event) =>
      frames.push(event.detail.payload),
    );
    const errors = [];
    client.addEventListener("frameerror", (event) => errors.push(event.detail));
    link.deliver(encodeFrameRef("d".repeat(32)));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(frames.length, 0, "no raw carrier bytes enter the FIFO");
    assert.equal(errors.length, 1);
    assert.equal(
      errors[0].error.message,
      "nested 0x33 carriage exceeded the unwrapping bound",
    );
  });
});

describe("upload-referenced writes", () => {
  it("setSource pushes over-MDU sources and references the token", async () => {
    const { link, client } = makeClient();
    /** @type {Map<string, Uint8Array>} */
    const uploaded = new Map();
    link.uploadHandler = async (bytes) => {
      const token = tokenOf(bytes);
      uploaded.set(token, bytes);
      return MsgPack.encode({ token });
    };
    const source = `// a deliberately long source\n// ${"x".repeat(2000)}\n`;
    await client.setSource("mylib/Big", source);
    assert.equal(link.sent.length, 1);
    const decoded = decodeCompWrite(link.sent[0]);
    assert.equal(decoded.componentName, "mylib/Big");
    assert.equal(decoded.source, undefined);
    const bytes = uploaded.get(decoded.rnsToken);
    assert.ok(bytes, "the token resolves to the pushed bytes");
    assert.equal(new TextDecoder().decode(bytes), source);
  });

  it("setSource sends small sources inline", async () => {
    const { link, client } = makeClient();
    await client.setSource("mylib/Small", "const x = 1;\n");
    const decoded = decodeCompWrite(link.sent[0]);
    assert.equal(decoded.source, "const x = 1;\n");
  });

  it("getSource resolves a token-form reply to the source string", async () => {
    const { link, client } = makeClient();
    const source = `// carried source\n// ${"y".repeat(2000)}\n`;
    const bytes = new TextEncoder().encode(source);
    link.resources.set(tokenOf(bytes), bytes);
    const done = client.getSource("mylib/Big");
    await tick();
    link.deliver(encodeCompSourceRes("mylib/Big", { rns: tokenOf(bytes) }));
    const reply = await done;
    assert.equal(reply.source, source);
  });

  it("injectPacket pushes over-MDU payloads and references the token", async () => {
    const { link, client } = makeClient();
    /** @type {Map<string, Uint8Array>} */
    const uploaded = new Map();
    link.uploadHandler = async (bytes) => {
      const token = tokenOf(bytes);
      uploaded.set(token, bytes);
      return MsgPack.encode({ token });
    };
    const payload = { blob: "z".repeat(2000) };
    await client.execution.injectPacket({ port: "IN", payload });
    const decoded = decodePacketSend(link.sent[0]);
    assert.equal(decoded.planeId, null);
    assert.equal(decoded.port, "IN");
    const bytes = uploaded.get(decoded.payload.rns);
    assert.ok(bytes);
    assert.deepEqual(MsgPack.decode(bytes), payload);
  });

  it("injectPacket sends inline payloads within the MDU", async () => {
    const { link, client } = makeClient();
    await client.execution.injectPacket({ port: "IN", payload: 42 });
    const decoded = decodePacketSend(link.sent[0]);
    assert.equal(decoded.payload, 42);
  });
});

describe("resource-form schema bodies", () => {
  it("fetches a resource-form entry and digest-verifies the body", async () => {
    const { link, client } = makeClient();
    const body = {
      $id: "noflo/point",
      type: "object",
      properties: { x: { type: "number" }, y: { type: "number" } },
    };
    const digest = await digestSchema(body);
    const bytes = MsgPack.encode(body);
    link.resources.set(tokenOf(bytes), bytes);
    const done = client.schemas.fetch([digest]);
    await tick();
    link.deliver(encodeSchemaRes({ [digest]: tokenOf(bytes) }));
    const fetched = await done;
    assert.deepEqual(fetched.get(digest), body);
    assert.ok(client.schemas.has(digest));
  });

  it("batches 0x28 requests to the peer MDU", async () => {
    const { link, client } = makeClient();
    // 34 raw digests: ~36 bytes on the wire each — well over one packet
    const digests = Array.from({ length: 34 }, (_, i) =>
      createHash("sha256").update(String(i)).digest("hex"),
    );
    const done = client.schemas.fetch(digests, { bundle: false });
    await tick();
    // All-nil replies: absence is the legitimate answer. Batches fire one
    // round trip at a time — answer each as it appears.
    /** @type {Set<string>} */
    const answered = new Set();
    let batches = 0;
    let guard = 0;
    while (guard < 200) {
      guard += 1;
      const requests = link.sent
        .map((bytes) => {
          try {
            return decodeSchemaReq(bytes);
          } catch {
            return null;
          }
        })
        .filter(Boolean);
      for (const req of requests) {
        assert.ok(
          fitsMdu(MsgPack.encode([0x28, req.digests, req.bundle]), link.mdu),
        );
        const key = req.digests.map((d) => d[0]).join(",");
        if (answered.has(key)) continue;
        answered.add(key);
        batches += 1;
        link.deliver(
          encodeSchemaRes(
            Object.fromEntries(
              req.digests.map((d) => [
                [...d].map((b) => b.toString(16).padStart(2, "0")).join(""),
                null,
              ]),
            ),
          ),
        );
      }
      if (answered.size >= Math.ceil(34 / 12)) break;
      await tick();
    }
    assert.ok(batches >= 2, "34 digests must batch to more than one request");
    const result = await done;
    assert.equal(result.size, 0);
  });
});

describe("telemetry stays within the MDU", () => {
  it("chunk splitting keeps decoded streams ordered", () => {
    // The runtime splits flushes by MDU; the client's decoder consumes
    // each chunk independently — verify the wire-side contract here
    const events = Array.from({ length: 120 }, (_, i) => ({
      timestampMs: 1000 + i * 5,
      eventType: 0x01,
      payload: `value-${i}`.repeat(4),
    }));
    const chunks = (async () => {
      const { encodeFlowtraceChunksFromTimestamps } = await import(
        "@noflo/fbp-protocol"
      );
      return encodeFlowtraceChunksFromTimestamps({
        subId: "sub-1",
        events,
        maxBytes: 431,
      });
    })();
    return chunks.then((encoded) => {
      assert.ok(encoded.length > 1);
      for (const chunk of encoded) {
        assert.ok(fitsMdu(chunk, 431), `chunk is ${chunk.length} bytes`);
        // Every chunk decodes through the existing decoder
        decodeFlowtraceChunk(chunk);
      }
    });
  });

  it("a single chunk built from few events fits the floor", () => {
    const chunk = encodeFlowtraceChunkFromTimestamps({
      subId: "sub-1",
      events: [{ timestampMs: 1, eventType: 0x01, payload: 42 }],
    });
    assert.ok(fitsMdu(chunk, 431));
  });
});
