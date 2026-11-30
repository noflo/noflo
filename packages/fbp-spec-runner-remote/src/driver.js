/**
 * (c) 2021-2026 Henri Bergius
 * SPDX-License-Identifier: EUPL-1.2
 * @file driver module
 * @description The remote execution backend for fbp-spec suites: drives an
 *   FBP Protocol 2.0 runtime over an established runner session (work
 *   document #56). Each test case runs on its own ephemeral plane — minted
 *   id, fixture graph built through `0x14` ops, network started with
 *   `0x40 RUN_CTRL` addressed to the plane, case inputs sent as `0x47
 *   CMD_PACKET_SEND` through client streams held open across steps,
 *   results observed as flowtrace DATA events on the `0x32` telemetry
 *   stream, and the plane torn down with `0x15 CMD_PLANE_DROP`.
 *
 *   Sequence semantics are the shared core's (`runSequence` from
 *   `@noflo/fbp-spec-runner/network`): pairwise in-series steps, the
 *   `error` port rule, `envelope`, and silence expectations. The remote
 *   divergences are the wire's:
 *
 *   - the case timeout is wall-clock for the whole remote case;
 *   - sends resolve at the runtime's telemetry flush cadence;
 *   - the quiescence drain before a silence evaluation is a telemetry-
 *     quiet window (no new DATA events for `quietMs`) — a remote runner
 *     has no activation-load visibility;
 *   - a step with inputs but no `expect` completes immediately instead of
 *     awaiting network quiescence: over the wire there is no settle
 *     condition to wait on, so a late DATA packet from such a step lands
 *     in the next step's window and fails that step's silence expectation
 *     (correct per the pairwise window semantics, but worth knowing
 *     before writing a silence assertion after an expect-less step);
 */
/* @ts-self-types="./driver.d.ts" */

import {
  EVENT_TYPE,
  encodePlaneDrop,
  LIFECYCLE_CODE,
  OP_TYPE,
  RUN_ACTION,
} from "@noflo/fbp-protocol";
import { resolveFixtureGraph } from "@noflo/fbp-spec-runner/fixture";
import {
  normalizeSequence,
  runSequence,
  waitFor,
} from "@noflo/fbp-spec-runner/network";
import { importFbpJson } from "@noflo/graph";

/** Default telemetry-quiet window for remote silence assertions, in ms. */
const DEFAULT_QUIET_MS = 300;

/** Module-scoped plane-id counter for the minting scheme. */
const driverState = { planeCounter: 0 };

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Build the case's fixture on a fresh ephemeral plane: translate the
 * fixture graph (explicit, or synthesized from the topic component's
 * registry signature) into `0x14` insert ops.
 *
 * @param {import("./session.js").Session} session
 * @param {Record<string, any>} suite
 * @param {string} planeId
 * @returns {Promise<{ inports: Map<string, { node: string, port: string, index?: number }>, outports: Map<string, { node: string, port: string, index?: number }> }>}
 */
async function buildFixturePlane(session, suite, planeId) {
  const topic = suite.component ?? suite.topic;
  const graphJson = resolveFixtureGraph(suite);
  const model = graphJson
    ? importFbpJson(graphJson)
    : await synthesizedTopicModel(session, topic);

  for (const node of model.nodes()) {
    await session.client.sendGraphOp({
      planeId,
      opType: OP_TYPE.INSERT_NODE,
      entityId: node.entity_id,
      payload: {
        component: node.component,
        ...(node.metadata ? { metadata: node.metadata } : {}),
      },
    });
  }
  for (const edge of model.edges()) {
    await session.client.sendGraphOp({
      planeId,
      opType: OP_TYPE.INSERT_EDGE,
      entityId: edge.entity_id,
      payload: {
        from: edge.from,
        to: edge.to,
        ...(edge.metadata ? { metadata: edge.metadata } : {}),
      },
    });
  }
  for (const iip of model.iips()) {
    await session.client.sendGraphOp({
      planeId,
      opType: OP_TYPE.INSERT_IIP,
      entityId: iip.entity_id,
      payload: { to: iip.to, data: iip.from.data },
    });
  }
  for (const exp of model.exports()) {
    await session.client.sendGraphOp({
      planeId,
      opType: OP_TYPE.INSERT_EXPORT,
      entityId: null,
      payload: {
        direction: exp.direction,
        public: exp.public,
        internal: exp.internal,
      },
    });
  }

  const inports = new Map();
  const outports = new Map();
  for (const exp of model.exports()) {
    if (exp.direction === "inport") inports.set(exp.public, exp.internal);
    if (exp.direction === "outport") outports.set(exp.public, exp.internal);
  }
  return { inports, outports };
}

/**
 * A one-node fixture for suites without an explicit fixture: the topic
 * component with every declared port exported under its own name. The
 * port signatures come from the runtime's component registry — the remote
 * runner has no local component loader.
 *
 * @param {import("./session.js").Session} session
 * @param {string} topic
 * @returns {Promise<import("@noflo/graph").GraphModel>}
 */
async function synthesizedTopicModel(session, topic) {
  const detail = session.client.registry.signature(topic);
  if (!detail) {
    throw new Error(
      `Component '${topic}' is not in the runtime's registry (no fixture to build)`,
    );
  }
  return importFbpJson({
    processes: { topic: { component: topic } },
    inports: Object.fromEntries(
      (detail.in ?? []).map((port) => [
        port.id,
        { process: "topic", port: port.id },
      ]),
    ),
    outports: Object.fromEntries(
      (detail.out ?? []).map((port) => [
        port.id,
        { process: "topic", port: port.id },
      ]),
    ),
  });
}

/**
 * Map a flowtrace DATA envelope source ref to the public outport it
 * emitted from, or null when the source is not an observed export.
 *
 * Known limitation: the index part of a source ref is ignored, so a
 * fixture with several exports wired to different indexes of one
 * addressable outport would conflate them — every index matches the same
 * public name. The suites this runner targets (the volvelle set) do not
 * use addressable outports; the in-process fixture path does honor the
 * index.
 *
 * @param {any} src - `[node, port, index?]` or nil
 * @param {Map<string, { node: string, port: string, index?: number }>} outports
 * @returns {string|null}
 */
function srcToPublic(src, outports) {
  if (!Array.isArray(src) || src.length < 2) return null;
  const [node, port] = src;
  for (const [publicName, internal] of outports) {
    if (internal.node === node && internal.port === port) return publicName;
  }
  return null;
}

/**
 * Execute one test case against the runtime on its own ephemeral plane.
 *
 * Same contract as the in-process `executeTestCase`: resolves with
 * undefined on success, rejects with the failure.
 *
 * @param {import("./session.js").Session} session
 * @param {Record<string, any>} suite - The fbp-spec suite (topic and optional fixture)
 * @param {Record<string, any>} testCase - The fbp-spec testcase
 * @param {number} [defaultTimeout=2000] - Suite-level default timeout in ms
 * @param {{ quietMs?: number }} [options] - Telemetry-quiet window for silence assertions
 * @returns {Promise<void>}
 */
export async function executeRemoteTestCase(
  session,
  suite,
  testCase,
  defaultTimeout = 2000,
  options = {},
) {
  const quietMs = options.quietMs ?? DEFAULT_QUIET_MS;
  const timeout = testCase.timeout ?? defaultTimeout;
  const planeId = `fbp-spec-${++driverState.planeCounter}-${Date.now().toString(36)}`;

  /** Data received during the current step, per exported outport */
  let stepReceived = /** @type {Record<string, any>} */ ({});
  /** DATA events observed during the current step, all exports */
  let stepArrivals = 0;
  /** Set when an ERROR flowtrace event or an op rejection fires */
  let pendingError = /** @type {Error | null} */ (null);
  /** Set when the plane's network signals its LIFECYCLE START */
  let planeStarted = false;
  /** Ports expected by the current step; guards the `error` port rule */
  let expectedPorts = /** @type {string[]} */ ([]);

  const fail = (/** @type {string} */ message) => {
    if (pendingError === null) {
      pendingError = new Error(message);
    }
  };
  const chunkHandler = (/** @type {any} */ chunk) => {
    if (chunk.planeId !== planeId) return;
    for (const event of chunk.events) {
      if (event.eventType === EVENT_TYPE.DATA) {
        const [src, , value] = event.payload;
        const publicName = srcToPublic(src, fixture?.outports ?? new Map());
        if (publicName === null) continue;
        if (publicName === "error" && !expectedPorts.includes("error")) {
          fail("fbp-spec: unexpected error packet on port 'error'");
          continue;
        }
        stepArrivals += 1;
        stepReceived[publicName] = value;
      } else if (event.eventType === EVENT_TYPE.ERROR) {
        fail(
          `fbp-spec: runtime error: ${
            typeof event.payload === "string"
              ? event.payload
              : JSON.stringify(event.payload)
          }`,
        );
      } else if (
        event.eventType === EVENT_TYPE.LIFECYCLE &&
        event.payload === LIFECYCLE_CODE.START
      ) {
        planeStarted = true;
      }
    }
  };
  const rejectionHandler = (/** @type {any} */ event) => {
    const detail = event.detail ?? {};
    if (detail.planeId !== planeId) return;
    const reason = detail.detail?.reason ?? "rejected";
    const message = detail.detail?.message ?? "";
    fail(
      `fbp-spec: runtime rejected command ${detail.rejectedCmd}: ${reason}${message ? ` — ${message}` : ""}`,
    );
  };
  session.onChunk(chunkHandler);
  session.client.addEventListener("oprejected", rejectionHandler);

  /** @type {{ inports: Map<string, any>, outports: Map<string, any> }|undefined} */
  let fixture;
  const streams = /** @type {string[]} */ ([]);
  try {
    fixture = await buildFixturePlane(session, suite, planeId);
    await session.client.execution.runControl(RUN_ACTION.START, planeId);
    // The server's dispatch does not await async handlers: the plane's
    // network start races the following commands. The plane's LIFECYCLE
    // START event is the honest ready signal (work document #4 update #45)
    await waitFor(
      () => planeStarted || pendingError !== null,
      Math.max(timeout, 1),
      "waiting for the plane's network to start",
    );
    if (pendingError) throw pendingError;
    // Hold the input boundary open across the case's steps: a stream-held
    // port never reaches boundary EOT, so the network stays running until
    // the drop (work document #4 update #45)
    for (const publicName of fixture.inports.keys()) {
      await session.client.execution.openStream({
        planeId,
        port: publicName,
      });
      streams.push(publicName);
    }

    await runSequence(normalizeSequence(testCase), {
      timeout,
      send: async (stepInputs) => {
        for (const [portName, payload] of Object.entries(stepInputs)) {
          if (!fixture?.inports.has(portName)) {
            throw new Error(
              `Fixture of '${suite.topic}' has no exported inlet port '${portName}'`,
            );
          }
          try {
            await session.client.execution.injectPacket({
              planeId,
              port: portName,
              payload,
            });
          } catch (err) {
            pendingError = err instanceof Error ? err : new Error(String(err));
          }
        }
      },
      received: () => stepReceived,
      hasError: () => pendingError,
      settled: () => {
        // No activation-load visibility over the wire: quiescence is the
        // telemetry-quiet window, enforced by the drain turn
        return true;
      },
      arrivals: () => stepArrivals,
      drain: () => sleep(quietMs),
      expect: (ports) => {
        pendingError = null;
        stepReceived = {};
        stepArrivals = 0;
        expectedPorts = ports;
      },
    });
  } finally {
    session.onChunk(undefined);
    session.client.removeEventListener("oprejected", rejectionHandler);
    if (fixture) {
      for (const portName of streams) {
        try {
          await session.client.execution.closeStream({
            planeId,
            port: portName,
          });
        } catch {
          // Teardown best effort; the plane drop reaps the streams
        }
      }
    }
    try {
      await session.client.send(encodePlaneDrop(planeId));
      await sleep(50);
    } catch {
      // Teardown best effort
    }
  }
}
