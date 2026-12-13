//     NoFlo - Flow-Based Programming for JavaScript
//     (c) 2021-2026 Henri Bergius
//     (c) 2013-2018 Flowhub UG
//     (c) 2011-2012 Henri Bergius, Nemein
//     NoFlo may be freely distributed under the MIT license
/* @ts-self-types="./Network.d.ts" */

/* eslint-disable
    no-param-reassign,
    no-underscore-dangle,
    import/prefer-default-export,
*/

import { exportFbpJson, sameRef } from "@noflo/graph";
import { ComponentLoader } from "./ComponentLoader.js";
import { resolveHighWaterMark } from "./Edge.js";
import { EventBase } from "./EventBase.js";
import * as internalSocket from "./InternalSocket.js";
import IP from "./IP.js";
import { createDebug } from "./logger.js";
import { makeAsync } from "./Platform.js";
import {
  describeGuardViolation,
  guardAccepts,
  guardSubsumes,
  PortContractError,
  resolveContractPolicy,
  strictestContractPolicy,
} from "./PortContract.js";
import { applyPortMetadata } from "./PortMetadata.js";

const debugNetwork = createDebug("noflo:network");

/**
 * @typedef NetworkProcess
 * @property {string} id
 * @property {string} [componentName]
 * @property {import("./Component.js").Component} [component]
 */

/**
 * @typedef NetworkIIP
 * @property {internalSocket.InternalSocket} socket
 * @property {any} data
 */

/**
 * @typedef NetworkEvent
 * @property {string} type
 * @property {Object} payload
 */

/**
 * @param {internalSocket.InternalSocket} socket
 * @param {NetworkProcess} process
 * @param {string} port
 * @param {number|null} index
 * @param {boolean} inbound
 * @returns {Promise<internalSocket.InternalSocket>}
 */
function connectPort(socket, process, port, index, inbound) {
  if (inbound) {
    socket.to = {
      process,
      port,
      index,
    };

    if (!process.component?.inPorts?.ports[port]) {
      return Promise.reject(
        new Error(
          `No inport '${port}' defined in process ${process.id} (${socket.getId()})`,
        ),
      );
    }
    if (process.component.inPorts.ports[port].isAddressable()) {
      process.component.inPorts.ports[port].attach(socket, index);
      return Promise.resolve(socket);
    }
    process.component.inPorts.ports[port].attach(socket);
    return Promise.resolve(socket);
  }

  socket.from = {
    process,
    port,
    index,
  };

  if (!process.component?.outPorts?.ports[port]) {
    return Promise.reject(
      new Error(
        `No outport '${port}' defined in process ${process.id} (${socket.getId()})`,
      ),
    );
  }

  if (process.component.outPorts.ports[port].isAddressable()) {
    process.component.outPorts.ports[port].attach(socket, index);
    return Promise.resolve(socket);
  }
  process.component.outPorts.ports[port].attach(socket);
  return Promise.resolve(socket);
}

/**
 * @typedef NetworkOwnOptions
 * @property {ComponentLoader} [componentLoader] - Component loader instance to use, if any
 * @property {import("./ComponentLoader.js").ComponentRegistry} [registry] - Application-supplied component registry, used to construct a loader when no loader is given
 * @property {import("./Flowtrace.js").Flowtrace} [flowtrace] - Flowtrace instance to use for tracing this network run
 * @property {boolean} [asyncDelivery] - Make Information Packet delivery asynchronous
 * @property {number} [closingDebounceMs] - The coalescing window for the drain-based closing evaluation; the end fires at the first evaluation after the state completes
 * @property {number|null} [highWaterMark] - Default backpressure buffer size for all edges in this network; null = unbounded
 * @property {import("./PortContract.js").ContractPolicy} [contract] - Default port-contract enforcement policy for all edges in this network (work document #50); edge metadata and port declarations take precedence
 * @property {Object<string, import("./Component.js").Component>} [instances] - Pre-built component instances to use instead of loading the node's component through the loader, keyed by node id. For embedding APIs that need the instance for port introspection before the network builds: the component is constructed once, not once for introspection and once again in the network (GitHub issue #608)
 */

/**
 * @typedef { NetworkOwnOptions & import("./ComponentLoader.js").ComponentLoaderOptions} NetworkOptions
 */

/**
 * The NoFlo network coordinator.
 *
 * NoFlo networks consist of processes connected to each other via sockets
 * attached from outports to inports. The role of the network coordinator is
 * to take a graph and instantiate all the necessary processes from the
 * designated components, attach sockets between them, handle the sending of
 * Initial Information Packets, and mirror live-edit mutations back into the
 * graph model.
 */
export class Network extends EventBase {
  /**
   * All NoFlo networks are instantiated with a graph. Upon instantiation
   * they will load all the needed components, instantiate them, and
   * set up the defined connections and IIPs.
   *
   * @param {import("@noflo/graph").GraphModel} graph - Graph definition to build a Network for
   * @param {NetworkOptions} options - Network options
   */
  constructor(graph, options = {}) {
    super();
    /** Network configuration passed at construction
     * @type {NetworkOptions}
     */
    this.options = options;
    /** All instantiated components of this network, keyed by node id
     * @type {Object<string, NetworkProcess>}
     */
    this.processes = {};
    /** All socket connections in the network
     * @type {Array<internalSocket.InternalSocket>}
     */
    this.connections = [];
    /**
     * The coalescing window for the drain-based closing evaluation, in
     * milliseconds. Scheduling only: the closing predicate is evaluated
     * at most once per window, and the end fires at the first evaluation
     * after the state completes.
     * @type {number}
     */
    this.closingDebounceMs = options.closingDebounceMs ?? 10;
    /** @type {boolean} */
    this.closingCheckScheduled = false;
    /** Transport-level edge observers registered via {@link Network#observe}
     * @type {((ip: any, socket: internalSocket.InternalSocket, next: () => void) => void)[]}
     */
    this.edgeObservers = [];
    /** Initial Information Packets queued for sending
     * @type {Array<NetworkIIP>}
     */
    this.initials = [];
    /** IIPs to re-send on the next network start
     * @type {Array<NetworkIIP>}
     */
    this.nextInitials = [];
    /** The native `@noflo/graph` model this network is instantiated with, and the target of live-edit mirroring
     * @type {import("@noflo/graph").GraphModel}
     */
    this.graph = graph;
    /** Whether the network is currently started
     * @type {boolean}
     */
    this.started = false;
    /** Whether the network is currently stopped
     * @type {boolean}
     */
    this.stopped = true;
    /** Whether sockets should run in debug mode
     * @type {boolean}
     */
    this.debug = true;
    /** Whether Information Packet delivery is asynchronous
     * @type {boolean}
     */
    this.asyncDelivery = options.asyncDelivery || false;
    /** Events buffered while the network is not yet started, flushed on start
     * @type {Array<NetworkEvent>}
     */
    this.eventBuffer = [];

    // As most NoFlo networks are long-running processes, the
    // network coordinator marks down the start-up time. This
    // way we can calculate the uptime of the network.
    /** When the network was started, used to calculate uptime
     * @type {Date | null}
     */
    this.startupDate = null;

    // Initialize a Component Loader for the network. Applications pass
    // either a ready loader or an application-supplied component
    // registry (work document #16); there is no baseDir-based default
    // discovery in core.
    if (options.componentLoader) {
      /** Component loader for this network
       * @type {ComponentLoader}
       */
      this.loader = options.componentLoader;
    } else {
      /** @type {ComponentLoader} */
      this.loader = new ComponentLoader({
        registry: options.registry,
      });
    }

    // Enable Flowtrace for this network, when available
    /** Flowtrace instance recording this network's execution, when tracing is enabled
     * @type {Object|null}
     */
    this.flowtrace = null;
    /** Name under which this network is recorded to Flowtrace
     * @type {string|null}
     */
    this.flowtraceName = null;
    this.setFlowtrace(options.flowtrace || null, null);
  }

  /**
   * The uptime of the network: current time minus start-up time.
   *
   * @returns {number} Uptime in milliseconds
   */
  uptime() {
    if (!this.startupDate) {
      return 0;
    }
    return Date.now() - this.startupDate.getTime();
  }

  /**
   * Get the IDs of processes that are currently actively processing.
   *
   * @returns {string[]}
   */
  getActiveProcesses() {
    /** @type {Array<string>} */
    const active = [];
    if (!this.started) {
      return active;
    }
    Object.keys(this.processes).forEach((name) => {
      const process = this.processes[name];
      if (!process?.component) {
        return;
      }
      if (process.component.load > 0) {
        active.push(name);
      }
    });
    return active;
  }

  /**
   * Record a network event to Flowtrace, when tracing is enabled. The main
   * graph logs events from its subgraphs as well.
   *
   * @private
   * @param {string} event
   * @param {any} payload
   */
  traceEvent(event, payload) {
    if (!this.flowtrace) {
      return;
    }
    if (this.flowtraceName && this.flowtraceName !== this.flowtrace.mainGraph) {
      // Subgraph networks record their own lifecycle events under their
      // own names; the data-plane events (ip, activation) are forwarded by
      // the parent with the subgraph path and must not be recorded twice
      if (event !== "start" && event !== "end") {
        return;
      }
    }
    switch (event) {
      case "ip": {
        let type = "data";
        if (payload.type === "openBracket") {
          type = "begingroup";
        } else if (payload.type === "closeBracket") {
          type = "endgroup";
        }
        const src = payload.socket.from
          ? {
              node: payload.socket.from.process.id,
              port: payload.socket.from.port,
            }
          : null;
        const tgt = payload.socket.to
          ? {
              node: payload.socket.to.process.id,
              port: payload.socket.to.port,
            }
          : null;
        this.flowtrace.addNetworkPacket(
          `network:${type}`,
          src,
          tgt,
          this.flowtraceName,
          {
            subgraph: payload.subgraph,
            group: payload.group,
            datatype: payload.datatype,
            schema: payload.schema,
            data: payload.data,
          },
        );
        break;
      }
      case "start": {
        this.flowtrace.addNetworkStarted(this.flowtraceName);
        break;
      }
      case "end": {
        this.flowtrace.addNetworkStopped(this.flowtraceName);
        break;
      }
      case "stranded": {
        if (payload.open === undefined && payload.close === undefined) {
          // The data-residue and dropped-error surfaces are engine-level
          // for now: the `0x0f STRANDED` payload is bracket-shaped and
          // the wire format is frozen — the tracefile encoding of data
          // residue belongs in the freeze discussion (work document #48)
          break;
        }
        this.flowtrace.addNetworkStranded(
          this.flowtraceName,
          payload.id,
          payload.port,
          payload.scope,
          payload.open,
          payload.close,
        );
        break;
      }
      case "connection": {
        const to = payload.socket.to
          ? {
              node: payload.socket.to.process.id,
              port: payload.socket.to.port,
            }
          : null;
        this.flowtrace.addNetworkConnection(
          this.flowtraceName,
          to,
          payload.open,
        );
        break;
      }
      case "process-error": {
        this.flowtrace.addNetworkError(
          this.flowtraceName,
          payload?.error ?? payload,
        );
        break;
      }
      case "activation": {
        if (payload.ended) {
          this.flowtrace.addNetworkDeactivation(
            this.flowtraceName,
            payload.id,
            payload.load,
            payload.subgraph ?? null,
          );
          break;
        }
        this.flowtrace.addNetworkActivation(
          this.flowtraceName,
          payload.id,
          payload.load,
          payload.subgraph ?? null,
        );
        break;
      }
      default: {
        // No default handler
      }
    }
  }

  /**
   * Emit a network lifecycle event, buffering events emitted before the
   * network has started and flushing the buffer on start. Errors, icons, and
   * network end are emitted immediately.
   *
   * @protected
   * @param {string} event
   * @param {any} payload
   */
  bufferedEmit(event, payload) {
    // Add the event to Flowtrace immediately
    this.traceEvent(event, payload);
    // Errors get emitted immediately, like does network end
    if (["icon", "process-error", "end", "stranded"].includes(event)) {
      this.dispatchLifecycleEvent(event, payload);
      return;
    }
    if (!this.isStarted() && event !== "end") {
      this.eventBuffer.push({
        type: event,
        payload,
      });
      return;
    }

    this.dispatchLifecycleEvent(event, payload);

    if (event === "start") {
      // Once network has started we can send the IP-related events
      this.eventBuffer.forEach((ev) => {
        this.dispatchLifecycleEvent(ev.type, ev.payload);
      });
      this.eventBuffer = [];
    }
  }

  /**
   * Load a component instance by name through the network's component
   * loader.
   *
   * @param {string} component
   * @param {Object<string, any>} metadata
   * @returns {Promise<import("./Component.js").Component>}
   */
  load(component, metadata) {
    return this.loader.load(component, metadata);
  }

  // ## Add a process to the network
  /**
   * Add a process to the network. The process is also registered with the
   * current graph. Processes can be added at start-up time or later; the
   * node definition carries the component to instantiate and its metadata.
   *
   * @param {import("@noflo/graph").GraphNode} node
   * @param {Object} [options]
   * @returns {Promise<NetworkProcess>}
   */
  addNode(node, options = {}) {
    let promise;
    // Processes are treated as singletons by their identifier. If
    // we already have a process with the given ID, return that.
    if (this.processes[node.entity_id]) {
      promise = Promise.resolve(this.processes[node.entity_id]);
    } else {
      /** @type {NetworkProcess} */
      const process = { id: node.entity_id };
      // No component defined, just register the process but don't start.
      if (!node.component) {
        this.processes[process.id] = process;
        promise = Promise.resolve(process);
      } else {
        // A pre-built instance from the network options is used as-is; the
        // loader is not consulted, so the component factory runs exactly
        // once for embedding callers that introspected ports up front
        const preloaded = this.options.instances?.[node.entity_id];
        // Load the component for the process.
        promise = (
          preloaded
            ? Promise.resolve(preloaded)
            : this.load(node.component, node.metadata)
        ).then((instance) => {
          instance.nodeId = node.entity_id;
          process.component = instance;
          process.componentName = node.component;
          // Inform the ports of the node name
          const inPorts = process.component.inPorts.ports;
          const outPorts = process.component.outPorts.ports;
          Object.keys(inPorts).forEach((name) => {
            const port = inPorts[name];
            port.node = node.entity_id;
            port.nodeInstance = instance;
            port.name = name;
          });
          Object.keys(outPorts).forEach((name) => {
            const port = outPorts[name];
            port.node = node.entity_id;
            port.nodeInstance = instance;
            port.name = name;
          });

          // The per-instance port-behavior overrides (work document #44):
          // the noflo.* metadata keys apply to this instance after
          // instantiation and before wiring, so edge wiring sees the
          // effective port semantics. Subgraph nodes are excluded: the
          // relay semantics for exported ports are not defined
          if (
            instance.isSubgraph?.() &&
            Object.keys(node.metadata ?? {}).some((key) =>
              key.startsWith("noflo."),
            )
          ) {
            throw new Error(
              `Node ${node.entity_id}: noflo.* overrides do not apply to subgraph nodes — place the override on the inner graph's node`,
            );
          }
          try {
            applyPortMetadata(instance, node.metadata);
          } catch (error) {
            throw new Error(
              `Node ${node.entity_id}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }

          if (instance.isSubgraph()) {
            this.subscribeSubgraph(process);
          }
          this.subscribeNode(process);

          // Store and return the process instance
          this.processes[process.id] = process;
          return process;
        });
      }
    }
    return promise.then((process) => {
      if (!options.initial && !this.graph.hasNode(node.entity_id)) {
        this.graph.addNode(node);
      }
      return process;
    });
  }

  /**
   * Remove a process from the network. The process is shut down and also
   * removed from the current graph.
   *
   * @param {import("@noflo/graph").GraphNode} node
   * @returns {Promise<void>}
   */
  removeNode(node) {
    const process = this.getNode(node.entity_id);
    if (!process) {
      return Promise.reject(new Error(`Node ${node.entity_id} not found`));
    }
    let promise;
    if (!process.component) {
      delete this.processes[node.entity_id];
      promise = Promise.resolve();
    } else {
      promise = process.component.shutdown().then(() => {
        delete this.processes[node.entity_id];
        return Promise.resolve();
      });
    }
    return promise.then(() => {
      this.graph.removeNode(node.entity_id);
    });
  }

  /**
   * Rename a process in the network. Renaming also rewrites the process's
   * entry in the current graph, informing the ports of the new name.
   *
   * @param {string} oldId
   * @param {string} newId
   * @returns {Promise<void>}
   */
  renameNode(oldId, newId) {
    const process = this.getNode(oldId);
    if (!process) {
      return Promise.reject(new Error(`Process ${oldId} not found`));
    }
    // Inform the process of its ID
    process.id = newId;
    if (process.component) {
      // Inform the ports of the node name
      const inPorts = process.component.inPorts.ports;
      const outPorts = process.component.outPorts.ports;
      Object.keys(inPorts).forEach((name) => {
        const port = inPorts[name];
        if (!port) {
          return;
        }
        port.node = newId;
      });
      Object.keys(outPorts).forEach((name) => {
        const port = outPorts[name];
        if (!port) {
          return;
        }
        port.node = newId;
      });
    }
    this.processes[newId] = process;
    delete this.processes[oldId];
    return Promise.resolve().then(() => {
      this.graph.renameNode(oldId, newId);
    });
  }

  /**
   * Get a process of this network by its node id.
   *
   * @param {string} id - Identifier of the process
   * @returns {NetworkProcess|void}
   */
  getNode(id) {
    return this.processes[id];
  }

  /**
   * Wire the network up: instantiate every node, edge, and IIP from the
   * current graph, then attach default-value sockets. This is the step that
   * turns a graph model into running processes and connected sockets.
   *
   * @returns {Promise<this>}
   */
  connect() {
    /**
     * @param {any[]} entities
     * @param {string} method
     * @returns {Promise<any>}
     */
    const handleAll = (entities, method) =>
      entities.reduce(
        (chain, entity) =>
          chain.then(() =>
            this[method](entity, {
              initial: true,
            }),
          ),
        Promise.resolve(),
      );

    const promise = Promise.resolve()
      .then(() => handleAll(this.graph.nodes(), "addNode"))
      .then(() => handleAll(this.graph.edges(), "addEdge"))
      .then(() => handleAll(this.graph.iips(), "addInitial"))
      .then(() => this);
    return promise;
  }

  /**
   * Subscribe to a subgraph component's internal network, re-emitting its
   * `ip` and `process-error` events with the subgraph path prepended.
   *
   * @private
   * @param {NetworkProcess} node
   */
  subscribeSubgraph(node) {
    if (!node.component) {
      return;
    }
    if (!node.component.isReady()) {
      /** @param {Event} _event */ const onReady = (_event) => {
        node.component.removeEventListener("ready", onReady);
        this.subscribeSubgraph(node);
      };
      node.component.addEventListener("ready", onReady);
      return;
    }

    const instance =
      /** @type {import("../components/Subgraph.js").Subgraph} */ (
        node.component
      );
    if (!instance.network) {
      return;
    }

    instance.network.setDebug(this.debug);
    instance.network.asyncDelivery = this.asyncDelivery;
    instance.network.connections.forEach((socket) => {
      socket.async = this.asyncDelivery;
    });
    if (this.flowtrace) {
      instance.network.setFlowtrace(this.flowtrace, node.componentName, false);
    }

    /**
     * @param {string} type
     * @param {any} data
     */
    const emitSub = (type, data) => {
      if (
        type === "process-error" &&
        this.listeners("process-error").length === 0
      ) {
        if (data.id && data.metadata && data.error) {
          throw data.error;
        }
        throw data;
      }
      if (!data) {
        data = {};
      }
      if (data.subgraph) {
        if (!data.subgraph.unshift) {
          data.subgraph = [data.subgraph];
        }
        data.subgraph.unshift(node.id);
      } else {
        data.subgraph = [node.id];
      }
      this.bufferedEmit(type, data);
    };

    /**
     * @type {IP} data
     */
    instance.network.addEventListener("ip", (event) => {
      emitSub("ip", event.detail);
    });
    /**
     * @type {Error} data
     */
    instance.network.addEventListener("process-error", (event) => {
      emitSub("process-error", event.detail);
    });
    instance.network.addEventListener("activation", (event) => {
      emitSub("activation", event.detail);
    });
  }

  /**
   * Subscribe to events from a socket: forward packet traffic to the edge
   * observers and the network `ip` event, and escalate process errors when
   * nobody listens.
   *
   * @param {internalSocket.InternalSocket} socket
   */
  subscribeSocket(socket) {
    // Transport-level observation: one stable dispatcher per edge that
    // forwards to the CURRENT network observer list at event time, so
    // observer registration can never drift out of sync with wired edges
    // (and future removal stays trivial). The dispatcher always calls
    // next() exactly once — also when there are no observers — so the
    // Edge delivery chain can never stall.
    socket.edge.observe((ip, next) => {
      let advanced = false;
      const advance = () => {
        if (advanced) {
          return;
        }
        advanced = true;
        next();
      };
      for (const observer of this.edgeObservers) {
        observer(ip, socket, advance);
      }
      advance();
    });
    socket.addEventListener("ip", (event) => {
      const ip = event.detail;
      this.bufferedEmit("ip", {
        id: socket.getId(),
        type: ip.type,
        socket,
        data: ip.data,
        metadata: socket.metadata,
      });
      // A delivery (or the consumption of the last buffered packet) can
      // complete network quiescence
      this.scheduleClosingCheck();
    });
    socket.addEventListener("error", (event) => {
      const errEvent = event.detail;
      if (this.listeners("process-error").length === 0) {
        if (errEvent.id && errEvent.metadata && errEvent.error) {
          throw errEvent.error;
        }
        throw errEvent;
      }
      this.bufferedEmit("process-error", errEvent);
    });
    // Boundary stream lifecycle: only sockets with no in-graph sender are
    // boundary connections (driver-attached and IIP); internal edges
    // connect once at wire time and their lifecycle is not stream state
    // (work documents #40, #45)
    socket.addEventListener("connect", () => {
      if (socket.from) {
        return;
      }
      this.bufferedEmit("connection", { socket, open: true });
    });
    socket.addEventListener("disconnect", () => {
      if (socket.from) {
        return;
      }
      this.bufferedEmit("connection", { socket, open: false });
    });
  }

  /**
   * Subscribe to a component's lifecycle events: activation counts for
   * end-detection, activation state for trace recording, and icon changes.
   *
   * @param {NetworkProcess} node
   */
  /**
   * When a port's last attached socket terminally disconnects, any bracket
   * framing still buffered on the port can never pair with arriving data:
   * the future is known. Surface the residue as a per-port, per-scope
   * diagnostic — logged at debug level and recorded to Flowtrace as a
   * `0x0f STRANDED` event — instead of it surfacing only in the shutdown
   * buffer dump (work document #40 update #13). Reporting, not
   * consumption: a component may legitimately decline a closeBracket now
   * and consume it after its other input arrives.
   *
   * @param {NetworkProcess} node
   * @param {string} portName
   * @returns {void}
   */
  #reportStrandedFraming(node, portName) {
    const instance = this.processes[node.id]?.component;
    if (!instance) {
      return;
    }
    const port = instance.inPorts.ports[portName];
    if (!port) {
      return;
    }
    const sockets =
      /** @type {import("./InternalSocket.js").InternalSocket[]} */ (
        port.sockets ?? []
      );
    if (!sockets.length || !sockets.every((socket) => socket?.isTerminal())) {
      return;
    }
    const residue = port.strandedFraming();
    for (const entry of residue) {
      debugNetwork(
        `${node.id} port '${portName}' holds stranded bracket framing at end of transmission (scope ${entry.scope ?? "unscoped"}${entry.index != null ? `[${entry.index}]` : ""}: ${entry.open} open, ${entry.close} close) — the framing can never pair with arriving data`,
      );
      this.bufferedEmit("stranded", {
        id: node.id,
        port: portName,
        scope: entry.scope,
        index: entry.index,
        open: entry.open,
        close: entry.close,
      });
    }
  }

  subscribeNode(node) {
    if (!node.component) {
      return;
    }
    const instance = /** @type {import("./Component.js").Component} */ (
      node.component
    );
    instance.addEventListener("activate", () => {
      this.bufferedEmit("activation", {
        id: node.id,
        load: instance.load,
        ended: false,
      });
    });
    instance.addEventListener("closedown", () => {
      this.scheduleClosingCheck();
    });
    // The component's stranded surface (work document #48): closedown
    // residue censuses, control-stream replacement clobbers, and dropped
    // error messages — forwarded onto the network event bus. The
    // bracket-shaped entries record to Flowtrace under the existing
    // `0x0f STRANDED` encoding; the data-shaped entries stay on the JS
    // event surface (their wire encoding is a freeze-discussion item)
    instance.addEventListener("stranded", (event) => {
      const detail = /** @type {any} */ (event).detail ?? {};
      if (detail.reason === "closedown" && Array.isArray(detail.residue)) {
        for (const entry of detail.residue) {
          this.bufferedEmit("stranded", {
            id: node.id,
            port: entry.port,
            scope: entry.scope,
            index: entry.index,
            data: entry.data,
          });
        }
        return;
      }
      this.bufferedEmit("stranded", { id: node.id, ...detail });
    });
    instance.addEventListener(
      "deactivate",
      /** @param {Event & { detail: number }} event */ (event) => {
        this.bufferedEmit("activation", {
          id: node.id,
          load: instance.load,
          ended: true,
        });
        // The last deactivation can complete quiescence
        this.scheduleClosingCheck();
      },
    );
    Object.keys(instance.inPorts.ports).forEach((portName) => {
      instance.inPorts.ports[portName].addEventListener("disconnect", () => {
        // A boundary input reaching end of transmission (the sender's terminal
        // disconnect) can complete the network's end predicate
        this.#reportStrandedFraming(node, portName);
        this.scheduleClosingCheck();
      });
    });
    if (!instance.getIcon) {
      return;
    }
    instance.addEventListener("icon", () => {
      this.bufferedEmit("icon", {
        id: node.id,
        icon: instance.getIcon(),
      });
    });
  }

  /**
   * Wait until a node's component is ready to be wired up, rejecting when
   * the node or its component is missing.
   *
   * @protected
   * @param {string} node
   * @param {string} direction
   * @returns Promise<NetworkProcess>
   */
  ensureNode(node, direction) {
    const instance = this.getNode(node);
    if (!instance) {
      return Promise.reject(
        new Error(`No process defined for ${direction} node ${node}`),
      );
    }
    if (!instance.component) {
      return Promise.reject(
        new Error(`No component defined for ${direction} node ${node}`),
      );
    }
    const comp = /** @type {import("./Component.js").Component} */ (
      instance.component
    );
    if (!comp.isReady()) {
      return new Promise((resolve) => {
        /** @param {Event} _event */ const onReady = (_event) => {
          comp.removeEventListener("ready", onReady);
          resolve(instance);
        };
        comp.addEventListener("ready", onReady);
      });
    }
    return Promise.resolve(instance);
  }

  /**
   * Register a transport-level observer for every edge in this network:
   * the middleware sees each Information Packet on each edge before it is
   * delivered, as `(ip, socket, next)`. Call `next()` to continue delivery.
   * Applies to edges wired before and after registration. This is the
   * observability hook for fbp-protocol and Flowtrace; packet tracing via
   * network events is unaffected.
   *
   * @param {(ip: any, socket: internalSocket.InternalSocket, next: () => void) => void} callback
   * @returns {this}
   */
  observe(callback) {
    this.edgeObservers.push(callback);
    return this;
  }

  /**
   * Add a connection to the network: create the socket, attach it between
   * the two ports, and register the edge with the current graph.
   *
   * @param {import("@noflo/graph").GraphEdge} edge
   * @param {Object} [options]
   * @returns {Promise<internalSocket.InternalSocket>}
   */
  addEdge(edge, options = {}) {
    const promise = this.ensureNode(edge.from.node, "outbound").then((from) => {
      // Hierarchical high-water mark resolution: edge metadata wins over
      // the source port's component default, which wins over the network
      // runtime default. The socket applies its metadata on top of the
      // pre-resolved default.
      const sourcePort = /** @type {any} */ (from.component.outPorts.ports)[
        edge.from.port
      ];
      const portDefault = sourcePort?.options?.highWaterMark;
      const socket = internalSocket.createSocket(edge.metadata, {
        debug: this.debug,
        async: this.asyncDelivery,
        highWaterMark: resolveHighWaterMark(
          undefined,
          portDefault,
          this.options.highWaterMark,
        ),
      });
      return this.ensureNode(edge.to.node, "inbound")
        .then((to) => {
          // Port-contract subsumption at build time (work document #50):
          // the source guard's guarantees must cover the target guard's
          // demands. Checked before any connection attaches, so a
          // violation fails the build loudly — the same doctrine as the
          // case-collision rejection at graph import. The resolved
          // policy rides on the socket for the admission surfaces.
          const targetPort = to.component?.inPorts?.ports?.[edge.to.port];
          // Either endpoint's declaration elevates the edge; an explicit
          // edge metadata policy wins outright
          const policy =
            /** @type {any} */ (edge.metadata)?.contract ??
            strictestContractPolicy(
              targetPort?.getContractPolicy?.(),
              sourcePort?.getContractPolicy?.(),
              this.options.contract,
            );
          socket.contract = policy;
          if (policy !== "off" && targetPort && sourcePort) {
            const sourceGuard = sourcePort.getGuard?.() ?? null;
            const targetGuard = targetPort.getGuard?.() ?? null;
            if (!guardSubsumes(sourceGuard, targetGuard)) {
              const message = `Port-contract subsumption violation on ${edge.from.node}.${edge.from.port} -> ${edge.to.node}.${edge.to.port}: the source guard does not guarantee the target's demands`;
              if (policy === "strict") {
                throw new PortContractError(message, {
                  policy,
                  surface: "edge-add",
                  port: `${edge.from.node}.${edge.from.port}`,
                });
              }
              debugNetwork(`PortContract (diagnostic): ${message}`);
            }
          }

          // Subscribe to events from the socket
          this.subscribeSocket(socket);

          return connectPort(socket, to, edge.to.port, edge.to.index, true);
        })
        .then(() =>
          connectPort(socket, from, edge.from.port, edge.from.index, false),
        )
        .then(() => {
          this.connections.push(socket);
          return socket;
        });
    });
    return promise.then((socket) => {
      if (!options.initial) {
        this.graph.addEdge({
          from: edge.from,
          to: edge.to,
          ...(edge.metadata === undefined ? {} : { metadata: edge.metadata }),
        });
      }
      return socket;
    });
  }

  /**
   * Remove a connection from the network: detach the socket from both of
   * its ports and remove the edge from the current graph.
   *
   * @param {import("@noflo/graph").GraphEdge} edge
   * @returns {Promise<void>}
   */
  removeEdge(edge) {
    this.connections.forEach((connection) => {
      if (!connection) {
        return;
      }
      if (
        edge.to.node !== connection.to.process.id ||
        edge.to.port !== connection.to.port
      ) {
        return;
      }
      connection.to.process.component.inPorts[connection.to.port].detach(
        connection,
      );
      if (edge.from.node) {
        if (
          connection.from &&
          edge.from.node === connection.from.process.id &&
          edge.from.port === connection.from.port
        ) {
          connection.from.process.component.outPorts[
            connection.from.port
          ].detach(connection);
        }
      }
      this.connections.splice(this.connections.indexOf(connection), 1);
    });
    return Promise.resolve().then(() => {
      this.removeGraphEdge(edge);
    });
  }

  /**
   * Add an initial Information Packet to the network: create and attach its
   * socket, queue the packet, and register the IIP with the current graph.
   * When the network is running, the IIP is sent immediately.
   *
   * @param {import("@noflo/graph").GraphIIP} initializer
   * @param {Object} [options]
   * @returns {Promise<internalSocket.InternalSocket>}
   */
  addInitial(initializer, options = {}) {
    const promise = this.ensureNode(initializer.to.node, "inbound")
      .then((to) => {
        const socket = internalSocket.createSocket(initializer.metadata, {
          debug: this.debug,
          async: this.asyncDelivery,
        });

        // Subscribe to events from the socket
        this.subscribeSocket(socket);

        return connectPort(
          socket,
          to,
          initializer.to.port,
          initializer.to.index,
          true,
        );
      })
      .then((socket) => {
        // IIP admission (work document #50): the initial data must
        // satisfy the target port's guard. The policy resolves from the
        // initializer's metadata through the target port to the network
        // default; strict makes a violation a loud build failure, and
        // the socket carries the policy for the delivery surface.
        const targetPort =
          socket.to?.process?.component?.inPorts?.ports?.[socket.to.port];
        const policy = resolveContractPolicy(
          /** @type {any} */ (initializer.metadata)?.contract,
          targetPort?.getContractPolicy?.(),
          this.options.contract,
        );
        socket.contract = policy;
        if (policy !== "off" && targetPort) {
          const guard = targetPort.getGuard?.() ?? null;
          const violation =
            guard === null
              ? ""
              : (() => {
                  if (guardAccepts(guard, initializer.from.data)) {
                    return "";
                  }
                  return describeGuardViolation(guard, initializer.from.data);
                })();
          if (violation) {
            const message = `IIP for ${initializer.to.node}.${initializer.to.port} violates the port guard: ${violation}`;
            if (policy === "strict") {
              throw new PortContractError(message, {
                policy,
                surface: "iip-add",
                port: `${initializer.to.node}.${initializer.to.port}`,
              });
            }
            debugNetwork(`PortContract (diagnostic): ${message}`);
          }
        }
        this.connections.push(socket);
        const init = {
          socket,
          data: initializer.from.data,
        };
        this.initials.push(init);
        this.nextInitials.push(init);
        if (this.isRunning()) {
          // Network is running now, send initials immediately
          this.sendInitials();
        } else if (!this.isStopped()) {
          // Network has finished but hasn't been stopped, set
          // started and set
          this.setStarted(true);
          this.sendInitials();
        }
        return socket;
      });
    return promise.then((socket) => {
      if (!options.initial) {
        this.graph.addIIP({
          data: initializer.from.data,
          to: initializer.to,
          ...(initializer.metadata === undefined
            ? {}
            : { metadata: initializer.metadata }),
        });
      }
      return socket;
    });
  }

  /**
   * Send one transient packet into a process inport without changing the
   * graph: the packet rides a temporary boundary socket — attach, send,
   * sender-side disconnect — and leaves no IIP in the graph, nothing in
   * the restart replay queue, and no connection behind. This is the
   * injection lever for runtimes that receive single packets from the
   * wire (`0x47 CMD_PACKET_SEND`): unlike the IIP path — where every
   * injection is graph state that converges to clients and survives a
   * restart — thousands of transient invocations leave no residue.
   *
   * @param {{ to: { node: string, port: string, index?: number }, data: any, metadata?: Object<string, any> }} initializer
   *   The target port ref and the packet value, in the edge-ref shape the
   *   graph model uses.
   * @returns {Promise<void>} Resolves when the packet has been delivered
   *   and the boundary has reached end of transmission.
   */
  sendBoundaryPacket(initializer) {
    return this.ensureNode(initializer.to.node, "inbound")
      .then((to) => {
        const socket = internalSocket.createSocket(initializer.metadata, {
          debug: this.debug,
          async: this.asyncDelivery,
        });
        // Subscribe to events from the socket: the boundary open/close
        // pair is stream state (work documents #40, #45) and observable
        // like any other boundary connection
        this.subscribeSocket(socket);
        return connectPort(
          socket,
          to,
          initializer.to.port,
          initializer.to.index,
          true,
        ).then(() => socket);
      })
      .then((socket) => {
        this.connections.push(socket);
        const sent = socket.post(new IP("data", initializer.data));
        // A transient boundary is a single-packet stream: the sender is
        // done after its packet — disconnect so the receiving port reaches
        // EOT (work document #45: the runtime performs the sender's
        // disconnect on exhausted edges). The disconnect drains first, so
        // the packet never overtakes its own EOT; a send error disconnects
        // too, then propagates.
        return Promise.resolve(sent)
          .catch((error) =>
            socket.disconnect().then(() => Promise.reject(error)),
          )
          .then(() => socket.disconnect())
          .then(() => {
            const index = this.connections.indexOf(socket);
            if (index !== -1) {
              this.connections.splice(index, 1);
            }
          });
      });
  }

  /**
   * Attach a persistent external driver socket to a process inport,
   * without sending anything. Unlike the IIP path — where each injection
   * is a self-contained single-packet stream that disconnects after its
   * packet — the driver socket stays connected: each `send()`/`post()` on
   * the returned socket delivers through the normal edge path with back
   * pressure respected, the receiving port stays connected (not at EOT),
   * and `disconnect()` marks the port at end of transmission, driving the
   * drain-based network closing cascade. This is the embedder and runtime
   * lever for boundary end-of-transmission: the boundary owns EOT, and a
   * driver is how an outside sender exercises it across multiple packets
   * (work documents #40, #45).
   *
   * The caller keeps the returned socket and is responsible for
   * disconnecting it; a driver left open keeps the network from ending.
   * Attaching does not change the network's run state.
   *
   * @param {{ node: string, port: string, index?: number }} initializer
   * @param {Object} [options]
   * @param {Object} [options.metadata]
   * @returns {Promise<internalSocket.InternalSocket>} The attached driver
   *   socket
   */
  addDriver(initializer, options = {}) {
    return this.ensureNode(initializer.node, "inbound").then((to) => {
      const socket = internalSocket.createSocket(options.metadata, {
        debug: this.debug,
        async: this.asyncDelivery,
      });

      // Subscribe to events from the socket
      this.subscribeSocket(socket);

      return connectPort(
        socket,
        to,
        initializer.port,
        initializer.index,
        true,
      ).then((attached) => {
        this.connections.push(attached);
        return attached;
      });
    });
  }

  /**
   * Remove an initial Information Packet from the network and the current
   * graph.
   *
   * @param {import("@noflo/graph").GraphIIP} initializer
   * @returns {Promise<void>}
   */
  removeInitial(initializer) {
    this.connections.forEach((connection) => {
      if (!connection) {
        return;
      }
      if (
        initializer.to.node !== connection.to.process.id ||
        initializer.to.port !== connection.to.port
      ) {
        return;
      }
      connection.to.process.component.inPorts[connection.to.port].detach(
        connection,
      );
      this.connections.splice(this.connections.indexOf(connection), 1);

      for (let i = 0; i < this.initials.length; i += 1) {
        const init = this.initials[i];
        if (!init) {
          return;
        }
        if (init.socket !== connection) {
          return;
        }
        this.initials.splice(this.initials.indexOf(init), 1);
      }
      for (let i = 0; i < this.nextInitials.length; i += 1) {
        const init = this.nextInitials[i];
        if (!init) {
          return;
        }
        if (init.socket !== connection) {
          return;
        }
        this.nextInitials.splice(this.nextInitials.indexOf(init), 1);
      }
    });

    return Promise.resolve().then(() => {
      this.removeGraphIIP(initializer);
    });
  }

  /**
   * Remove the edge matching the given connection from the graph.
   *
   * @param {import("@noflo/graph").GraphEdge} edge
   * @returns {void}
   */
  removeGraphEdge(edge) {
    const match = this.graph
      .edges()
      .find(
        (candidate) =>
          sameRef(candidate.from, edge.from) && sameRef(candidate.to, edge.to),
      );
    if (!match) {
      throw new Error(
        `No edge from ${edge.from.node}:${edge.from.port} to ${edge.to.node}:${edge.to.port} to remove`,
      );
    }
    this.graph.removeEdge(match.entity_id);
  }

  /**
   * Remove the IIP matching the given initializer from the graph.
   *
   * @param {import("@noflo/graph").GraphIIP} iip
   * @returns {void}
   */
  removeGraphIIP(iip) {
    const match = this.graph
      .iips()
      .find((candidate) => sameRef(candidate.to, iip.to));
    if (!match) {
      throw new Error(
        `No IIP targeting ${iip.to.node}:${iip.to.port} to remove`,
      );
    }
    this.graph.removeIIP(match.entity_id);
  }

  /**
   * Send all queued initial Information Packets and clear the queue.
   *
   * @returns Promise<void>
   */
  sendInitials() {
    return new Promise((resolve) => {
      makeAsync(resolve, true);
    })
      .then(() =>
        this.initials.reduce(
          (chain, initial) =>
            chain.then(() => {
              initial.socket.post(
                new IP("data", initial.data, {
                  initial: true,
                }),
              );
              // An IIP edge is a single-packet stream: once the packet
              // has been delivered, the sender is done — disconnect so
              // the receiving port reaches EOT (work document #45:
              // the runtime performs the sender's disconnect on exhausted
              // IIP edges). The disconnect drains first, so the packet
              // never overtakes its own EOT.
              return initial.socket.disconnect();
            }),
          Promise.resolve(),
        ),
      )
      .then(() => {
        // Clear the list of initials to still be sent
        this.initials = [];
        return Promise.resolve();
      });
  }

  /**
   * Check whether the network is currently started.
   *
   * @returns {boolean}
   */
  isStarted() {
    return this.started;
  }

  /**
   * Check whether the network is currently stopped.
   *
   * @returns {boolean}
   */
  isStopped() {
    return this.stopped;
  }

  /**
   * Check whether the network has any actively processing components.
   *
   * @returns {boolean}
   */
  isRunning() {
    return this.getActiveProcesses().length > 0;
  }

  /**
   * Start every component in the network, in parallel.
   *
   * @protected
   * @returns Promise<void>
   */
  startComponents() {
    if (!this.processes || !Object.keys(this.processes).length) {
      return Promise.resolve();
    }
    // Perform any startup routines necessary for every component.
    return Promise.all(
      Object.keys(this.processes).map((id) => {
        const process = this.processes[id];
        if (!process.component) {
          return Promise.resolve();
        }
        return process.component.start();
      }),
    ).then(() => {});
  }

  /**
   * Start the network: start all components, send the initial Information
   * Packets. Starting an already-started
   * network stops it first.
   *
   * @returns {Promise<this>}
   */
  start() {
    if (this.started) {
      return this.stop().then(() => this.start());
    }
    this.initials = this.nextInitials.slice(0);
    this.eventBuffer = [];
    return this.startComponents()
      .then(() => this.sendInitials())
      .then(() => {
        this.setStarted(true);
        return Promise.resolve(this);
      });
  }

  /**
   * Stop the network: disconnect all connections and shut every component
   * down. Stopping an already-stopped network resolves immediately.
   *
   * @returns {Promise<this>}
   */
  stop() {
    if (!this.started) {
      this.stopped = true;
      return Promise.resolve(this);
    }
    // Disconnect all connections
    this.connections.forEach((connection) => {
      if (!connection.isConnected()) {
        return;
      }
      connection.disconnect();
    });

    if (!this.processes || !Object.keys(this.processes).length) {
      // No processes to stop
      this.setStarted(false);
      this.stopped = true;
      return Promise.resolve(this);
    }
    // Emit stop event when all processes are stopped
    return Promise.all(
      Object.keys(this.processes).map((id) => {
        if (!this.processes[id].component) {
          return Promise.resolve();
        }
        // eslint-disable-next-line max-len
        const comp = /** @type {import("./Component.js").Component} */ (
          this.processes[id].component
        );
        return comp.shutdown();
      }),
    ).then(() => {
      this.setStarted(false);
      this.stopped = true;
      return Promise.resolve(this);
    });
  }

  /**
   * Mark the network started or ended, emitting the corresponding lifecycle
   * event and maintaining the start-up timestamp.
   *
   * @param {boolean} started
   */
  setStarted(started) {
    if (this.started === started) {
      return;
    }
    if (!started) {
      // Ending the execution
      this.started = false;
      this.bufferedEmit("end", {
        start: this.startupDate,
        end: new Date(),
        uptime: this.uptime(),
      });
      return;
    }

    // Starting the execution
    if (!this.startupDate) {
      this.startupDate = new Date();
    }
    this.started = true;
    this.stopped = false;
    this.bufferedEmit("start", {
      start: this.startupDate,
    });
  }

  /**
   * End the network when its boundary inputs are all at end of transmission and
   * the network is quiescent (work document #45): no open activation, no
   * buffered deliverable data, no packet in flight on any edge. The
   * boundary owns end-of-transmission — a network's own inports (exported
   * ports and IIP feeds) are what can reach EOT; internal edges and cycles
   * need no closedown, because a quiescent network with all sources
   * finished is absorbing: no future event can occur inside it. A network
   * whose boundary inputs never terminate (long-running graphs, remote
   * subgraphs, generators) never ends.
   *
   * The evaluation is a pure predicate over state transitions — boundary
   * EOT arrivals, activation closes, buffer consumption, edge delivery —
   * with no quiet-window timer.
   *
   * @protected
   * @returns {void}
   */
  scheduleClosingCheck() {
    // Scheduling, not semantics: state transitions mark the closing
    // predicate dirty, and one debounced evaluation runs per window. The
    // predicate itself is the deterministic end condition — the window
    // only coalesces the evaluation on busy networks (work document #45)
    if (this.closingCheckScheduled) {
      return;
    }
    this.closingCheckScheduled = true;
    // The timer is intentionally ref'd: the closing evaluation is the
    // pending work keeping the event loop alive while the network drains —
    // unref'ing it (a no-op under Node's test runner, effective under
    // Deno) would let the loop drain before the evaluation runs
    setTimeout(() => {
      this.closingCheckScheduled = false;
      this.#evaluateClosing();
    }, this.closingDebounceMs);
  }

  /**
   * Evaluate the drain-based closing predicate.
   *
   * @returns {void}
   */
  #evaluateClosing() {
    if (this.isRunning()) {
      return;
    }
    // Boundary inputs: the targets of the graph's inport exports. A
    // boundary input is at EOT when it has at least one external socket
    // (a driver-attached or IIP socket — this network's sources) and every
    // external socket is terminally closed. Internal edges targeting the
    // same port are skipped: an edge whose both endpoints belong to this
    // network's processes is cycle territory, and its terminal state is
    // already covered by the quiescence check below — requiring it would
    // deadlock feedback graphs through the boundary check (work document
    // #45 review, PR #1092). A boundary input with no external sockets has
    // not spoken yet (its driver may still attach and transmit), so the
    // network stays open.
    const exports = this.graph
      .exports()
      .filter((exp) => exp.direction === "inport");
    for (const exp of exports) {
      const port =
        this.processes[exp.internal.node]?.component?.inPorts.ports[
          exp.internal.port
        ];
      if (!port) {
        return;
      }
      let external = 0;
      let terminal = 0;
      for (const socket of port.sockets) {
        if (!socket) {
          continue;
        }
        // Internal edge: both endpoints are this network's processes.
        // An IIP socket has no source process; a driver socket has no
        // source at all — both are this network's boundary sources and
        // gate the end.
        const fromInternal =
          socket.from?.process && this.processes[socket.from.process.id];
        const toInternal =
          socket.to?.process && this.processes[socket.to.process.id];
        if (fromInternal && toInternal) {
          continue;
        }
        external += 1;
        if (socket.isTerminal()) {
          terminal += 1;
        }
      }
      // A boundary input is at EOT when it has external sockets and every
      // one of them is terminally closed
      if (external === 0 || terminal !== external) {
        return;
      }
    }
    // Quiescence: no open activations, no packet in flight on any edge.
    // Buffered data is not gated: once every boundary input is at EOT, a
    // buffered IP is stranded by definition (no arrival can complete a
    // waiting context), and it surfaces loudly — the trace shows the last
    // activation, and the shutdown diagnostics report unconsumed buffers
    // (work document #45)
    for (const name of Object.keys(this.processes)) {
      const component = this.processes[name]?.component;
      if (!component || component.load !== 0) {
        return;
      }
    }
    for (const connection of this.connections) {
      if ((connection.edge?.pendingDeliveries ?? 0) > 0) {
        return;
      }
    }
    this.setStarted(false);
  }

  /**
   * Get the current debug mode of the network.
   *
   * @returns {boolean}
   */
  getDebug() {
    return this.debug;
  }

  /**
   * Enable or disable debug mode, propagating the setting to all sockets and
   * subgraph networks.
   *
   * @param {boolean} active
   */
  setDebug(active) {
    if (active === this.debug) {
      return;
    }
    this.debug = active;

    this.connections.forEach((socket) => {
      socket.setDebug(active);
    });
    Object.keys(this.processes).forEach((processId) => {
      const process = this.processes[processId];
      if (!process.component) {
        return;
      }
      const instance = process.component;
      if (instance.isSubgraph()) {
        const inst =
          /** @type {import("../components/Subgraph.js").Subgraph} */ (
            instance
          );
        inst.network.setDebug(active);
      }
    });
  }

  /**
   * Enable Flowtrace recording for this network, registering the graph and
   * all existing subgraph networks under the given name. Passing a falsy
   * value disables tracing.
   *
   * @param {import("./Flowtrace.js").Flowtrace|null} flowtrace
   * @param {string|null} [name]
   * @param {boolean} [main]
   */
  setFlowtrace(flowtrace, name = null, main = true) {
    if (!flowtrace) {
      this.flowtraceName = null;
      this.flowtrace = null;
      return;
    }
    if (this.flowtrace) {
      // We already have a tracer
      return;
    }
    this.flowtrace = flowtrace;
    this.flowtraceName = name || this.graph.name;
    this.flowtrace.addGraph(
      this.flowtraceName,
      exportFbpJson(this.graph),
      main,
    );
    Object.keys(this.processes).forEach((nodeId) => {
      // Register existing subgraphs
      const node = this.processes[nodeId];
      const inst = /** @type {import("../components/Subgraph.js").Subgraph} */ (
        node.component
      );
      if (!inst.isSubgraph() || !inst.network) {
        return;
      }
      inst.network.setFlowtrace(this.flowtrace, node.componentName, false);
    });
  }
}
