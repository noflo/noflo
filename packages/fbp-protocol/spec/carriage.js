/**
 * (c) 2021-2026 Henri Bergius
 * SPDX-License-Identifier: EUPL-1.2
 * @file spec/carriage.js
 * @description Oversized-frame carriage codecs (work document #57): the
 *   `0x33` carrier frame, the MDU size guard, `0x23` request batching, and
 *   MDU-aware `0x32` chunk splitting — the wire floor every family must
 *   hold at, since LoRa-class links never negotiate a larger MTU.
 */

import assert from "node:assert";
import { describe, it } from "node:test";

import { MsgPack } from "@reticulum/core";
import {
  assertFitsMdu,
  batchNames,
  CMD_FRAME_REF,
  DEFAULT_MDU,
  decodeCompSourceRes,
  decodeCompWrite,
  decodeFlowtraceChunk,
  decodeFrameRef,
  EVENT_TYPE,
  encodeCompSourceRes,
  encodeCompWrite,
  encodeFlowtraceChunksFromTimestamps,
  encodeFrameRef,
  fitsMdu,
  isFrameRef,
  ProtocolError,
} from "../src/index.js";

const TOKEN = "9f2c7a4e4e4e4e4e4e4e4e4e4e4e4e4e";

describe("frame carriage", () => {
  it("round-trips the 0x33 carrier frame", () => {
    const bytes = encodeFrameRef(TOKEN);
    assert.equal(
      bytes[0] !== undefined && MsgPack.decode(bytes)[0],
      CMD_FRAME_REF,
    );
    const decoded = decodeFrameRef(bytes);
    assert.equal(decoded.cmd, CMD_FRAME_REF);
    assert.equal(decoded.token, TOKEN);
  });

  it("rejects malformed carrier frames", () => {
    assert.throws(() => encodeFrameRef(""), ProtocolError);
    assert.throws(() => encodeFrameRef(null), ProtocolError);
    assert.throws(
      () => decodeFrameRef(MsgPack.encode([CMD_FRAME_REF])),
      ProtocolError,
    );
    assert.throws(
      () => decodeFrameRef(MsgPack.encode([0x34, TOKEN])),
      ProtocolError,
    );
    assert.throws(
      () => decodeFrameRef(MsgPack.encode([CMD_FRAME_REF, ""])),
      ProtocolError,
    );
  });

  it("recognizes carriers from the decoded cmd alone", () => {
    assert.ok(isFrameRef({ cmd: CMD_FRAME_REF }));
    assert.ok(!isFrameRef({ cmd: 0x22 }));
    assert.ok(!isFrameRef(null));
  });

  it("measures frames against the MDU floor", () => {
    const small = MsgPack.encode([0x21]);
    assert.ok(small.length <= DEFAULT_MDU);
    assert.ok(fitsMdu(small));
    assert.ok(fitsMdu(small, 8));
    assert.ok(!fitsMdu(new Uint8Array(DEFAULT_MDU + 1)));
    assert.doesNotThrow(() => assertFitsMdu(small, 8));
    assert.throws(
      () => assertFitsMdu(new Uint8Array(DEFAULT_MDU + 1)),
      ProtocolError,
    );
  });
});

describe("source upload references", () => {
  it("round-trips the 0x25 string and token forms", () => {
    const inline = decodeCompWrite(
      encodeCompWrite("math/Add", "const x = 1;\n"),
    );
    assert.equal(inline.source, "const x = 1;\n");
    assert.equal(inline.rnsToken, undefined);

    const referenced = decodeCompWrite(
      encodeCompWrite("math/Add", { rns: TOKEN }),
    );
    assert.equal(referenced.source, undefined);
    assert.equal(referenced.rnsToken, TOKEN);
  });

  it("round-trips the 0x26 nil, string, and token forms", () => {
    const nil = decodeCompSourceRes(encodeCompSourceRes("math/Add", null));
    assert.equal(nil.source, null);
    const inline = decodeCompSourceRes(
      encodeCompSourceRes("math/Add", "component code"),
    );
    assert.equal(inline.source, "component code");
    const referenced = decodeCompSourceRes(
      encodeCompSourceRes("math/Add", { rns: TOKEN }),
    );
    assert.equal(referenced.rnsToken, TOKEN);
    assert.equal(referenced.source, undefined);
  });

  it("rejects malformed source payloads", () => {
    assert.throws(() => encodeCompWrite("math/Add", ""), ProtocolError);
    assert.throws(
      () => encodeCompWrite("math/Add", { rns: "" }),
      ProtocolError,
    );
    assert.throws(
      () => encodeCompWrite("math/Add", { rns: TOKEN, extra: 1 }),
      ProtocolError,
    );
    assert.throws(() => encodeCompWrite("math/Add", 42), ProtocolError);
    assert.throws(
      () =>
        decodeCompWrite(MsgPack.encode([0x25, "math/Add", { nope: TOKEN }])),
      ProtocolError,
    );
    // JSON objects are valid MsgPack; a decoded map without rns is malformed
    assert.throws(
      () => decodeCompSourceRes(MsgPack.encode([0x26, "math/Add", { a: 1 }])),
      ProtocolError,
    );
  });
});

describe("0x23 request batching", () => {
  it("keeps every batch within the byte budget", () => {
    // ~90-100 bytes per manifest entry: a 34-component catalog's worth of
    // names cannot ride one MDU packet
    const names = Array.from({ length: 34 }, (_, i) => `mylib/Component${i}`);
    const batches = batchNames(names);
    assert.ok(batches.length > 1, "a 34-name catalog must split");
    let seen = [];
    for (const batch of batches) {
      const encoded = MsgPack.encode([0x23, batch]);
      assert.ok(
        encoded.length <= DEFAULT_MDU,
        `batch of ${batch.length} names encodes to ${encoded.length} bytes`,
      );
      seen = seen.concat(batch);
    }
    assert.deepEqual(seen, names);
  });

  it("measures the full wire frame, not the bare names array", () => {
    // 37-character names: the array alone sits just under the budget while
    // the frame ([0x23, batch], with the array16 header) crosses it — the
    // regression that made over-MDU requests hit link.send() rejection on
    // exactly the LoRa-class links this targets
    const names = Array.from(
      { length: 12 },
      (_, i) => `mylib/${"n".repeat(29)}${i}`,
    );
    const batches = batchNames(names);
    assert.ok(batches.length > 1, "must split before the frame overflows");
    let seen = [];
    for (const batch of batches) {
      const frame = MsgPack.encode([0x23, batch]);
      assert.ok(
        frame.length <= DEFAULT_MDU,
        `full frame is ${frame.length} bytes over the ${DEFAULT_MDU} budget`,
      );
      seen = seen.concat(batch);
    }
    assert.deepEqual(seen, names);
  });

  it("splits by encoded size, not by count", () => {
    const short = batchNames(["a", "b", "c"], 64);
    assert.equal(short.length, 1);
    const long = ["x".repeat(40), "y".repeat(40), "z".repeat(40)];
    const batches = batchNames(long, 64);
    assert.equal(batches.length, 3);
    assert.deepEqual(batches.flat(), long);
  });

  it("gives a single overflowing name its own batch", () => {
    const batches = batchNames(["x".repeat(500)], 64);
    assert.equal(batches.length, 1);
    assert.equal(batches[0][0].length, 500);
  });

  it("passes an empty request through", () => {
    assert.deepEqual(batchNames([]), []);
  });
});

describe("MDU-aware 0x32 splitting", () => {
  const event = (timestampMs, payload) => ({
    timestampMs,
    eventType: EVENT_TYPE.DATA,
    payload,
  });

  it("splits a buffer over the budget into ordered chunks", () => {
    const events = Array.from({ length: 200 }, (_, i) =>
      event(1000 + i, `packet-value-${i}`.repeat(3)),
    );
    const chunks = encodeFlowtraceChunksFromTimestamps({
      subId: "sub-1",
      planeId: null,
      events,
      maxBytes: 200,
    });
    assert.ok(chunks.length > 1, "200 events must split at a 200-byte budget");
    for (const chunk of chunks) {
      assert.ok(chunk.length <= 200, `chunk is ${chunk.length} bytes`);
    }
    // Reassembling the chunks in order restores the full event stream,
    // with each chunk's deltas relative to its own base
    let decoded = [];
    for (const chunk of chunks) {
      decoded = decoded.concat(decodeFlowtraceChunk(chunk).events);
    }
    assert.equal(decoded.length, events.length);
    assert.deepEqual(
      decoded.map((e) => e.payload),
      events.map((e) => e.payload),
    );
  });

  it("keeps a single oversized event in its own chunk", () => {
    const events = [
      event(1000, "small"),
      event(1010, "x".repeat(500)),
      event(1020, "small-again"),
    ];
    const chunks = encodeFlowtraceChunksFromTimestamps({
      subId: "sub-1",
      events,
      maxBytes: DEFAULT_MDU,
    });
    assert.equal(chunks.length, 3);
    const payloads = chunks.flatMap(
      (chunk) => decodeFlowtraceChunk(chunk).events,
    );
    assert.deepEqual(
      payloads.map((e) => e.payload),
      ["small", "x".repeat(500), "small-again"],
    );
  });

  it("refuses non-chronological events", () => {
    assert.throws(
      () =>
        encodeFlowtraceChunksFromTimestamps({
          subId: "sub-1",
          events: [event(1010, "late"), event(1000, "early")],
        }),
      ProtocolError,
    );
  });

  it("refuses a dip below the previous event, not only below the first", () => {
    // [1000, 2000, 1500]: every event is >= the first, so a first-only
    // check accepted the out-of-order tail
    assert.throws(
      () =>
        encodeFlowtraceChunksFromTimestamps({
          subId: "sub-1",
          events: [event(1000, "a"), event(2000, "b"), event(1500, "c")],
        }),
      ProtocolError,
    );
  });
});
