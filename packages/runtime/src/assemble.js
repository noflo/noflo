/**
 * (c) 2021-2026 Henri Bergius
 * SPDX-License-Identifier: EUPL-1.2
 * @module assemble
 * @description The one-call assembly of the FBP runtime stack (work document
 *   #28): a {@link RuntimeServer} with every protocol handler registered —
 *   registry, graph synchronization, telemetry, execution control — plus the
 *   optional Reticulum binding that puts it on the mesh.
 *
 *   The application supplies the engine-side pieces: the live graph, the
 *   component catalog (signatures, plus optional source-write and install
 *   hooks — the same philosophy as the engine's application-supplied
 *   registry, work documents #6/#16), and an optional component loader for
 *   the network host. Isomorphic throughout.
 */
/* @ts-self-types="./assemble.d.ts" */

import { ExecutionProtocol } from "./execution-protocol.js";
import { GraphProtocol } from "./graph-protocol.js";
import { NetworkHost } from "./network-host.js";
import { RegistryProtocol } from "./registry-protocol.js";
import { DEFAULT_ASPECT, ReticulumBinding } from "./reticulum-binding.js";
import { RuntimeServer } from "./runtime-server.js";
import { SchemaProtocol } from "./schema-protocol.js";
import { TelemetryProtocol } from "./telemetry-protocol.js";

/**
 * @typedef {object} AssembledRuntime
 * @property {RuntimeServer} server
 * @property {NetworkHost} host
 * @property {RegistryProtocol} registry
 * @property {GraphProtocol} graph
 * @property {TelemetryProtocol} telemetry
 * @property {ExecutionProtocol} execution
 * @property {SchemaProtocol|null} schema The schema protocol, when a schema
 *   table was provided (work document #37 phase 2); null when absent, and
 *   `0x28`/`0x29` then answer all-nil while `0x2a` is unhandled (rejected
 *   with UNSUPPORTED by the server core).
 */

/**
 * Wrap a catalog's `signatures()` snapshot into the guard resolver shape:
 * a synchronous lookup over the catalog's last-refreshed state.
 *
 * @param {import("./registry-protocol.js").RuntimeCatalog} catalog
 * @returns {import("./guards.js").SignatureResolver}
 */
function catalogSignatureResolver(catalog) {
  const snapshot = catalog.signatures();
  return (component, port, isInport) => {
    const detail = snapshot[component];
    if (!detail) return null;
    const side = isInport ? detail.in : detail.out;
    return side.find((/** @type {any} */ p) => p.id === port) ?? null;
  };
}

/**
 * Wire the full protocol stack. The returned parts are plain objects —
 * applications can hold on to any of them (e.g. `host` to restart the
 * network, `telemetry` to flush) — and every handler is already registered
 * on the server.
 *
 * @param {object} options
 * @param {import("@noflo/graph").GraphModel} options.graph The live graph.
 * @param {import("./registry-protocol.js").RuntimeCatalog} options.catalog
 *   The component catalog: signatures, plus optional `writeSource` and
 *   `install` hooks.
 * @param {import("@noflo/noflo").ComponentLoader} [options.componentLoader]
 *   Loader for the network host.
 * @param {import("@noflo/noflo").Flowtrace} [options.flowtrace] Trace
 *   recorder handed to every network the host builds (work document #23).
 * @param {string[]|number} [options.capabilities] Capability mask the
 *   runtime advertises; defaults to the read surface.
 * @param {(identityHash: string, context: any) => number|Promise<number>} options.capabilityPolicy
 *   Required. The runtime's authorization plane: resolves a verified peer
 *   to the granted capability mask, filtered through the advertised
 *   surface. DACAR is the native implementation (see the `./dacar`
 *   subpath). There is no static fallback store.
 * @param {number} [options.limitationCode] One of the protocol's
 *   limitation codes, forwarded to the server core; defaults to full
 *   access.
 * @param {string} [options.clientId] Client id the runtime stamps on its
 *   own CRDT operations; defaults to `runtime`.
 * @param {boolean} [options.asyncDelivery]
 * @param {boolean} [options.autostart] Build and start the network as part
 *   of assembly — the typical case of a running program that is observable
 *   and modifiable at runtime. Off by default: a runtime that only ever
 *   starts on a client's `0x40 RUN_CTRL START` is also valid. A rejected
 *   start fails the assembly: the program did not come up.
 * @param {(bytes: Uint8Array, context: any) => void} [options.send] Deliver
 *   a frame to one client context; defaults to a no-op until a transport
 *   provides one.
 * @param {(bytes: Uint8Array, exceptContext?: any) => void} [options.broadcast]
 *   Deliver a frame to every authorized client context.
 * @param {import("./schema-protocol.js").SchemaTable} [options.schemaTable]
 *   The runtime's schema table (work document #37 phase 2). When provided,
 *   `0x28`/`0x29` serve bodies and `0x2a` accepts live writes; when absent,
 *   reads answer all-nil and writes are unsupported. Hosts load installed
 *   packages into the table themselves — persistence is runtime policy.
 * @returns {Promise<AssembledRuntime>}
 */
export async function assembleRuntime(options) {
  const server = new RuntimeServer({
    send: options.send,
    broadcast: options.broadcast,
    capabilities: options.capabilities,
    capabilityPolicy: options.capabilityPolicy,
    limitationCode: options.limitationCode,
  });
  const host = new NetworkHost({
    graph: options.graph,
    componentLoader: options.componentLoader,
    asyncDelivery: options.asyncDelivery,
    ...(options.flowtrace ? { flowtrace: options.flowtrace } : {}),
  });
  const registry = new RegistryProtocol({ catalog: options.catalog });
  const schema = options.schemaTable
    ? new SchemaProtocol({ table: options.schemaTable })
    : null;
  // Tier A guard diagnostics (work document #37 §6): the default sink
  // records violations as `0x04 ERROR` flowtrace events when a trace
  // recorder is present — the runtime records them, per local policy, and
  // the op is applied regardless
  /** @type {((detail: { opType: number, entityId: string|null, detail: string }) => void)|null} */
  const guardSink = options.flowtrace
    ? (detail) => {
        options.flowtrace?.addNetworkError(
          options.flowtrace.mainGraph,
          `Guard violation: ${detail.detail}`,
        );
      }
    : null;
  const graph = new GraphProtocol({
    graph: options.graph,
    clientId: options.clientId,
    ...(options.catalog
      ? { signatureResolver: catalogSignatureResolver(options.catalog) }
      : {}),
    ...(guardSink ? { onGuardViolation: guardSink } : {}),
  });
  const telemetry = new TelemetryProtocol({ host, graphProtocol: graph });
  const execution = new ExecutionProtocol({
    host,
    telemetry,
    graphProtocol: graph,
    componentDetails: () => registry.state.details,
    ...(options.catalog
      ? { signatureResolver: catalogSignatureResolver(options.catalog) }
      : {}),
    ...(guardSink ? { onGuardViolation: guardSink } : {}),
  });
  registry.register(server);
  if (schema) {
    schema.register(server);
  }
  graph.register(server);
  telemetry.register(server);
  execution.register(server);
  // The registry state must be derived before the first registry sync.
  await registry.refresh();
  if (options.autostart) {
    // The typical use: the program is already running, observable and
    // modifiable at runtime. Lifecycle control stays available to clients
    // (0x40 RUN_CTRL stop/start restarts it).
    await host.start();
  }
  return { server, host, registry, graph, telemetry, execution, schema };
}

/**
 * Bind an assembled runtime to the mesh: destination, announce app_data,
 * link lifecycle, and baseline resource serving. The binding's resource
 * server backs the graph protocol's `0x12` stale-epoch replies.
 *
 * @param {object} options
 * @param {AssembledRuntime} options.runtime An {@link assembleRuntime} result.
 * @param {import("@reticulum/core").Reticulum} options.reticulum The
 *   application's RNS instance.
 * @param {import("@reticulum/core").Identity} options.identity The runtime's
 *   long-term identity.
 * @param {string} options.nodeName
 * @param {string} [options.aspect] Destination aspect; defaults to
 *   {@link DEFAULT_ASPECT}.
 * @param {number} [options.announceIntervalMs]
 * @param {number} [options.maxResources] Budget for concurrently served
 *   baseline resources; defaults to 16.
 * @param {number} [options.maxUploadBytes] Per-link byte budget for
 *   buffered upload payloads; defaults to 256 KiB.
 * @returns {Promise<ReticulumBinding>}
 */
export async function bindReticulum(options) {
  const { runtime } = options;
  const binding = new ReticulumBinding({
    server: runtime.server,
    reticulum: options.reticulum,
    identity: options.identity,
    nodeName: options.nodeName,
    aspect: options.aspect,
    announceIntervalMs: options.announceIntervalMs,
    maxResources: options.maxResources,
    maxUploadBytes: options.maxUploadBytes,
  });
  // Baseline snapshots for stale clients travel over the link
  // REQUEST/RESPONSE API, served by the binding.
  runtime.graph.resourceProvider = async (bytes) =>
    binding.serveResource(bytes);
  await binding.start();
  binding.addEventListener("linkclosed", (/** @type {any} */ event) => {
    runtime.telemetry.dropContext(event.detail.link);
    runtime.execution.dropContext(event.detail.link);
  });
  return binding;
}
