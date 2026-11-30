/**
 * (c) 2021-2026 Henri Bergius
 * SPDX-License-Identifier: EUPL-1.2
 * @file session module
 * @description A runner session against an FBP Protocol 2.0 runtime:
 *   discovery (when no destination hash is given), the authenticated link,
 *   the capability check, and the telemetry subscription every case
 *   observes. The session is the unit a run shares: one link, one telemetry
 *   subscription; cases get ephemeral planes on top (work document #56).
 */

/* @ts-self-types="./session.d.ts" */

import { CAPABILITY } from "@noflo/fbp-protocol";
import {
  connectRuntime,
  discoverRuntime,
  TelemetryClient,
} from "@noflo/runtime-client";

/** Capabilities the remote runner's case flow requires. */
const REQUIRED_CAPABILITIES = [
  "GRAPH_READ",
  "GRAPH_EDIT",
  "LIFECYCLE_CTRL",
  "TELEMETRY_READ",
  "COMPONENT_READ",
];

/**
 * A connected runner session.
 *
 * @typedef {Object} Session
 * @property {import("@noflo/runtime-client").RuntimeClient} client
 * @property {import("@reticulum/core").Link} link
 * @property {{ protocolVersion: number, capabilityMask: number }} auth
 * @property {string} runtimeName
 * @property {TelemetryClient} telemetry
 * @property {(chunk: any) => void} onChunk - Register a telemetry chunk callback (replaces any previous)
 * @property {() => Promise<void>} close
 */

/**
 * Build a runner session from an already-established protocol client:
 * capability check, telemetry wiring, and the registry sync the driver's
 * topic-fixture synthesis reads. `createSession` composes discovery,
 * connection, and this; tests inject a connected client directly.
 *
 * @param {Object} parts
 * @param {import("@noflo/runtime-client").RuntimeClient} parts.client
 * @param {import("@reticulum/core").Link} parts.link
 * @param {{ protocolVersion: number, capabilityMask: number }} parts.auth
 * @param {string} parts.runtimeName
 * @returns {Promise<Session>}
 */
export async function finalizeSession({ client, link, auth, runtimeName }) {
  const missing = REQUIRED_CAPABILITIES.filter(
    (name) => !(CAPABILITY[name] & auth.capabilityMask),
  );
  if (missing.length > 0) {
    await link.teardown();
    throw new Error(
      `Runtime '${runtimeName}' does not grant the capabilities the fbp-spec runner requires: ${missing.join(", ")}`,
    );
  }
  // The fail-fast registry sync: suites addressing unknown components
  // read as a clear setup error through the catalog, not per-case op
  // rejections (work document #56)
  await client.registry.sync();
  const telemetry = new TelemetryClient({
    send: (payload) => client.send(payload),
    subId: "fbp-spec-runner",
  });
  client.addEventListener("telemetry", (/** @type {any} */ event) => {
    telemetry.handleDecoded(event.detail);
  });
  // Immediate flushes: case results resolve as fast as the runtime can
  // produce them; a slower runtime's cadence is the runner's latency,
  // never its correctness
  await telemetry.subscribe({ flushIntervalMs: 0 });
  /** @type {((chunk: any) => void)|undefined} */
  let chunkHandler;
  telemetry.onChunk((chunk) => chunkHandler?.(chunk));
  return {
    client,
    link,
    auth,
    runtimeName,
    telemetry,
    onChunk(handler) {
      chunkHandler = handler;
    },
    close: () => link.teardown(),
  };
}

/**
 * Connect a runner session to a runtime. Either a runtime name (resolved
 * through announce discovery) or a known destination hash must be given.
 *
 * @param {Object} options
 * @param {import("@reticulum/core").Reticulum} options.reticulum - The local Reticulum instance
 * @param {import("@reticulum/core").Identity} options.identity - The client identity used for link identification
 * @param {string} [options.nodeName] - Runtime name for announce discovery
 * @param {Uint8Array} [options.destinationHash] - Known runtime destination hash (skips discovery)
 * @param {number} [options.timeoutMs] - Discovery and auth timeouts
 * @returns {Promise<Session>}
 */
export async function createSession({
  reticulum,
  identity,
  nodeName,
  destinationHash,
  timeoutMs = 30_000,
}) {
  let target = { destinationHash, nodeName: nodeName ?? "" };
  if (!destinationHash) {
    target = await discoverRuntime({ reticulum, nodeName, timeoutMs });
  }
  const { link, auth, client } = await connectRuntime({
    reticulum,
    destinationHash: target.destinationHash,
    identity,
    timeoutMs,
  });
  // The identity doubles as the CRDT client id (the fbp-client pattern),
  // so graph ops stay attributable across sessions
  const { toHex } = await import("@reticulum/core");
  client.clientId = toHex(identity.identityHash);
  return finalizeSession({
    client,
    link,
    auth,
    runtimeName: target.nodeName,
  });
}
