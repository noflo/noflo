//     @noflo/runtime-client - FBP Protocol 2.0 client over Reticulum
//     SPDX-License-Identifier: EUPL-1.2

/**
 * @file execution module
 * @description The execution-control client (work document #29 phase 4):
 *   run control (`0x40`), breakpoints (`0x41`/`0x42`), per-process control
 *   (`0x43`), the process listing (`0x44`/`0x45`), edge capacity
 *   (`0x46`), and packet injection (`0x47`).
 */

/* @ts-self-types="./execution.d.ts" */

import {
  encodeBreakpointClear,
  encodeBreakpointSet,
  encodeHwmSet,
  encodePacketSend,
  encodeProcessCtrl,
  encodeProcessListReq,
  encodeRunCtrl,
  encodeStreamEot,
  encodeStreamOpen,
  fitsMdu,
  PROCESS_ACTION,
  RUN_ACTION,
} from "@noflo/fbp-protocol";
import { MsgPack } from "@reticulum/core";

export {
  PROCESS_ACTION as PROCESS_ACTIONS,
  RUN_ACTION as RUN_ACTIONS,
} from "@noflo/fbp-protocol";

/**
 * The execution-control sender over an established link. Every method
 * sends the corresponding command frame; the runtime's state changes
 * arrive as lifecycle/telemetry events, not as replies.
 */
export class ExecutionClient {
  /** @type {(payload: Uint8Array) => Promise<void>} */
  #send;

  /** @type {((bytes: Uint8Array) => Promise<string>)|undefined} */
  #upload;

  /** @type {(() => number)|undefined} */
  #mdu;

  /**
   * @param {Object} deps
   * @param {(payload: Uint8Array) => Promise<void>} deps.send - Frame sender over the established link
   * @param {((bytes: Uint8Array) => Promise<string>)} [deps.upload] - Push bytes to the runtime's upload path, get the token
   * @param {(() => number)} [deps.mdu] - The peer link's MDU.
   */
  constructor({ send, upload, mdu }) {
    this.#send = send;
    this.#upload = upload;
    this.#mdu = mdu;
  }

  /**
   * Run control: pause, resume, step, start, or stop the network.
   *
   * @param {keyof typeof RUN_ACTION | number} action
   * @param {number|string|null} [planeId] - nil addresses the main plane
   * @returns {Promise<void>}
   */
  runControl(action, planeId = null) {
    const resolved = typeof action === "string" ? RUN_ACTION[action] : action;
    return this.#send(encodeRunCtrl(resolved, planeId));
  }

  /**
   * Set a data breakpoint: the runtime pauses when a packet arrives at
   * the node's triggering inport.
   *
   * @param {Object} bp
   * @param {string} bp.breakpointId
   * @param {string} bp.nodeId
   * @param {string|null} [bp.port] - nil matches any port
   * @returns {Promise<void>}
   */
  setBreakpoint({ breakpointId, nodeId, port = null }) {
    return this.#send(encodeBreakpointSet({ breakpointId, nodeId, port }));
  }

  /**
   * Clear one breakpoint, or all when no id is given.
   *
   * @param {string|null} [breakpointId] - nil clears every breakpoint
   * @returns {Promise<void>}
   */
  clearBreakpoints(breakpointId = null) {
    return this.#send(encodeBreakpointClear(breakpointId));
  }

  /**
   * Per-process execution control: a disabled node stops activating;
   * queued packets are kept and resume when enabled.
   *
   * @param {string} nodeId
   * @param {keyof typeof PROCESS_ACTION | number} action
   * @returns {Promise<void>}
   */
  processControl(nodeId, action) {
    const resolved =
      typeof action === "string" ? PROCESS_ACTION[action] : action;
    return this.#send(encodeProcessCtrl({ nodeId, action: resolved }));
  }

  /**
   * Request the live process listing (the authoritative view of the
   * current graph epoch — clients never infer stub-ness by name
   * matching). The listing arrives as an inbound `0x45` frame, re-emitted
   * by the client as a typed `processlist` event.
   *
   * @returns {Promise<void>}
   */
  requestProcesses() {
    return this.#send(encodeProcessListReq());
  }

  /**
   * Set the default edge capacity (high-water mark) for the runtime.
   *
   * @param {number|null} highWaterMark
   * @returns {Promise<void>}
   */
  setHwm(highWaterMark) {
    return this.#send(encodeHwmSet(highWaterMark));
  }

  /**
   * Inject one packet into a running network's inport — the remote
   * counterpart of feeding IIPs, and the fbp-spec runner's sequenced
   * case-input mechanism. Payloads over the peer link's MDU travel the
   * upload path; the frame carries the `{"rns": token}` reference form
   * (work document #57).
   *
   * @param {Object} packet
   * @param {number|string|null} [packet.planeId] - nil = main plane
   * @param {string} packet.port - Inport name
   * @param {any} packet.payload
   * @returns {Promise<void>}
   */
  async injectPacket({ planeId = null, port, payload }) {
    const inline = encodePacketSend({ planeId, port, payload });
    if (!this.#upload || !this.#mdu || fitsMdu(inline, this.#mdu())) {
      return this.#send(inline);
    }
    const token = await this.#upload(MsgPack.encode(payload));
    return this.#send(
      encodePacketSend({ planeId, port, payload: { rns: token } }),
    );
  }

  /**
   * Open a persistent client stream into an exported inport: the port
   * stays connected across many `0x47` packets until the matching EOT
   * (work documents #40, #45). The remote fbp-spec runner holds case
   * input ports open with this so an ephemeral plane's network does not
   * reach boundary EOT between sequenced steps.
   *
   * @param {Object} stream
   * @param {number|string|null} [stream.planeId] - nil = main plane
   * @param {string} stream.port - Inport name
   * @returns {Promise<void>}
   */
  openStream({ planeId = null, port }) {
    return this.#send(encodeStreamOpen({ planeId, port }));
  }

  /**
   * End a client stream opened with {@linkcode openStream}: the runtime
   * disconnects the port's driver socket and the boundary reaches end of
   * transmission.
   *
   * @param {Object} stream
   * @param {number|string|null} [stream.planeId] - nil = main plane
   * @param {string} stream.port - Inport name
   * @returns {Promise<void>}
   */
  closeStream({ planeId = null, port }) {
    return this.#send(encodeStreamEot({ planeId, port }));
  }
}
