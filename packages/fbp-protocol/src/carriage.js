/**
 * (c) 2021-2026 Henri Bergius
 * SPDX-License-Identifier: EUPL-1.2
 * @module carriage
 * @description Oversized-frame carriage (work document #57): the wire
 *   machinery for frames that exceed one link packet. RNS fixes the packet
 *   MTU at 500 bytes, giving every link a usable MDU of 431 bytes — and
 *   LoRa-class paths never negotiate larger. Frame families whose replies
 *   can exceed the MDU (registry manifests, detail replies, source reads,
 *   schema bundles, plane and process listings) answer with a `0x33`
 *   carrier frame referencing a content-addressed Reticulum Resource;
 *   requesters batch their outbound requests (`0x23`, `0x28`) to the peer
 *   MDU; oversized client payloads (`0x25` sources, `0x2a` bodies, `0x47`
 *   payloads) travel the upload path and reference their token.
 */
/* @ts-self-types="./carriage.d.ts" */

import { MsgPack } from "@reticulum/core";
import {
  CMD_COMP_DETAIL_REQ,
  CMD_FRAME_REF,
  DEFAULT_MDU,
} from "./constants.js";
import { ProtocolError } from "./errors.js";

/**
 * Whether the encoded frame fits one packet on the peer link. The link
 * context carries its live `mdu` when the transport exposes one (a
 * reticulum-js Link does); without one the protocol floor is assumed.
 *
 * @param {Uint8Array} bytes
 * @param {number|undefined} [peerMdu] The peer link's MDU when known.
 * @returns {boolean}
 */
export function fitsMdu(bytes, peerMdu) {
  return bytes.length <= (peerMdu ?? DEFAULT_MDU);
}

/**
 * Assert that an inline frame fits the peer link's MDU — the encode-time
 * guard making oversized inline frames fail loudly at construction
 * instead of silently at `link.send()` rejection. Frame families with a
 * carriage form use {@link fitsMdu} to choose the form instead.
 *
 * @param {Uint8Array} bytes
 * @param {number|undefined} [peerMdu]
 * @returns {void}
 * @throws {ProtocolError} When the frame exceeds the MDU.
 */
export function assertFitsMdu(bytes, peerMdu) {
  if (!fitsMdu(bytes, peerMdu)) {
    throw new ProtocolError(
      `frame is ${bytes.length} bytes, over the ${peerMdu ?? DEFAULT_MDU}-byte link MDU — use the carriage form`,
      CMD_FRAME_REF,
    );
  }
}

/**
 * Encode a `0x33 CMD_FRAME_REF` carrier frame: `[0x33, rns_resource_token]`.
 *
 * @param {string} token Hex Reticulum resource token serving the oversized frame bytes.
 * @returns {Uint8Array}
 */
export function encodeFrameRef(token) {
  if (typeof token !== "string" || token.length === 0) {
    throw new ProtocolError(
      "rns_resource_token must be a non-empty string",
      CMD_FRAME_REF,
    );
  }
  return MsgPack.encode([CMD_FRAME_REF, token]);
}

/**
 * Decode a `0x33 CMD_FRAME_REF` carrier frame.
 *
 * @param {Uint8Array} bytes
 * @returns {{ cmd: number, token: string }}
 * @throws {ProtocolError} On a malformed carrier frame.
 */
export function decodeFrameRef(bytes) {
  const frame = MsgPack.decode(bytes);
  if (
    !Array.isArray(frame) ||
    frame.length !== 2 ||
    frame[0] !== CMD_FRAME_REF
  ) {
    throw new ProtocolError(
      "expected a 0x33 CMD_FRAME_REF frame",
      CMD_FRAME_REF,
    );
  }
  const [cmd, token] = frame;
  if (typeof token !== "string" || token.length === 0) {
    throw new ProtocolError(
      "rns_resource_token must be a non-empty string",
      cmd,
    );
  }
  return { cmd, token };
}

/**
 * Whether a decoded frame is a `0x33` carrier (its `cmd` alone answers —
 * the frame dispatcher consults this before per-family decoding).
 *
 * @param {{ cmd: number }} decoded
 * @returns {boolean}
 */
export function isFrameRef(decoded) {
  return decoded?.cmd === CMD_FRAME_REF;
}

/**
 * Split items into batches whose encoded wire frame stays within a byte
 * budget: the shared machinery behind `0x23` and `0x28` request batching
 * (work document #57). Batching measures the FULL frame — opcode, wrapper
 * array, and the encoded items — never the bare payload, so a batch that
 * fits here fits the link packet. An item that individually overflows the
 * budget lands in its own single-item batch: the reply carries the
 * overflow, not the request.
 *
 * @template T
 * @param {T[]} items
 * @param {(batch: T[]) => Uint8Array} encodeBatch Encodes one candidate batch as its complete wire frame.
 * @param {number} [byteBudget] Defaults to the protocol MDU floor.
 * @returns {T[][]}
 */
export function batchWithinBudget(
  items,
  encodeBatch,
  byteBudget = DEFAULT_MDU,
) {
  if (!Array.isArray(items)) {
    throw new ProtocolError("items must be an array", CMD_FRAME_REF);
  }
  /** @type {T[][]} */
  const batches = [];
  /** @type {T[]} */
  let current = [];
  for (const item of items) {
    const candidate = [...current, item];
    if (current.length > 0 && encodeBatch(candidate).length > byteBudget) {
      batches.push(current);
      current = [item];
    } else {
      current = candidate;
    }
  }
  if (current.length > 0) {
    batches.push(current);
  }
  return batches;
}

/**
 * Split names into batches whose `0x23` request encoding stays within a
 * byte budget: the client-side half of the detail-reply carriage. Each
 * batch is one `0x23` request; the runtime answers each with one small
 * `0x24`.
 *
 * @param {string[]} names
 * @param {number} [byteBudget] Defaults to the protocol MDU floor.
 * @returns {string[][]}
 */
export function batchNames(names, byteBudget = DEFAULT_MDU) {
  return batchWithinBudget(
    names,
    (batch) => MsgPack.encode([CMD_COMP_DETAIL_REQ, batch]),
    byteBudget,
  );
}
