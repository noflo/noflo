//     NoFlo - Flow-Based Programming for JavaScript
//     (c) 2021-2026 Henri Bergius
//     (c) 2014-2017 Flowhub UG
//     NoFlo may be freely distributed under the MIT license
/* @ts-self-types="./BasePort.d.ts" */
import { EventBase } from "./EventBase.js";
import { createDebug } from "./logger.js";

const debugPort = createDebug("noflo:ports");

// ## NoFlo Port Base class
//
// Base port type used for options normalization. Both inports and outports extend this class.

// The list of valid datatypes for ports.
const validTypes = [
  "all",
  "string",
  "number",
  "int",
  "object",
  "array",
  "boolean",
  "color",
  "date",
  "function",
  "buffer",
  "stream",
];

// Datatypes that are valid on inports only. `bang` is not a statement about
// the IP payload but about the consuming side: an inport of this type causes
// an activation, and the IP is eaten regardless of its contents. That makes
// no sense on the sending side, so outports cannot declare it. Ports that
// route an IP forward regardless of its contents use `all`
const inportOnlyTypes = ["bang"];

/**
 * @typedef {Object} BaseOptions - Options for configuring all types of ports
 * @property {string} [description='']
 * @property {boolean} [addressable=false]
 * @property {string} [datatype='all']
 * @property {string|Object|null} [schema=null] - Schema artifact reference: a
 *   `ns/name` id string or an inline JSON Schema object (work document #37
 *   §3.1). URL and MIME schemas are retired.
 * @property {boolean} [required=false]
 * @property {boolean} [scoped=true]
 * @property {import("./PortContract.js").Guard} [guard] - The port's
 *   projected in-band structural guard (work document #50): declared
 *   inline or propagated from the published manifest signature
 * @property {import("./PortContract.js").ContractPolicy} [contract] - The
 *   port's declared port-contract enforcement policy
 * @property {number|null} [highWaterMark] - Backpressure buffer size for edges from this port; null = unbounded
 */

/**
 * @template {BaseOptions} BaseportOptions
 * @param {BaseportOptions} options
 * @param {"in"|"out"} direction - The port direction the options are applied
 *   to; some datatypes are direction-specific (the inport-only `bang`;
 *   port-contract vocabulary, proposed work document #50)
 * @return {BaseportOptions}
 */
function handleOptions(options, direction) {
  // We default to the `all` type if no explicit datatype
  // was provided
  const datatype = options.datatype || "all";

  // By default ports are not required for graph execution
  const required = options.required || false;

  // Ensure datatype defined for the port is valid, respecting the
  // direction-specific vocabulary: `bang` is inport-only
  const validForDirection =
    direction === "in" ? validTypes.concat(inportOnlyTypes) : validTypes;
  if (validForDirection.indexOf(datatype) === -1) {
    if (direction === "out" && inportOnlyTypes.indexOf(datatype) !== -1) {
      throw new Error(
        `Invalid port datatype '${datatype}' specified for an outport: it is an inport-only datatype — its IPs cause an activation and are eaten regardless of their contents, which makes no sense on the sending side`,
      );
    }
    throw new Error(
      `Invalid port datatype '${datatype}' specified, valid are ${validForDirection.join(", ")}`,
    );
  }

  // Ensure the schema reference is in the 2.x vocabulary: a `ns/name`
  // schema artifact id or an inline JSON Schema object (work document #37
  // §3.1, §3.5 — URL and MIME schemas are retired)
  const schema = options.schema || null;
  if (/** @type {Record<string, any>} */ (options).type !== undefined) {
    // The 1.x-era `type` alias for schema is retired: using it now is
    // almost certainly a typo for `datatype` (its 0.x meaning) — warn so
    // the mistake is visible, and ignore the value
    debugPort(
      `port option 'type' is retired: use 'datatype' for the payload datatype or 'schema' for a schema artifact reference — the value is ignored`,
    );
  }

  if (schema !== null && schema !== undefined) {
    const validSchema =
      (typeof schema === "string" &&
        /^[a-z][a-z0-9_-]*\/[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(schema)) ||
      (typeof schema === "object" && !Array.isArray(schema));
    if (!validSchema) {
      throw new Error(
        `Invalid port schema '${typeof schema === "string" ? schema : "[complex]"}' specified. Use a ns/name schema artifact id or an inline JSON Schema object`,
      );
    }
  }

  // Scoping
  const scoped = typeof options.scoped === "boolean" ? options.scoped : true;

  // Description
  const description = options.description || "";

  /* eslint-disable prefer-object-spread */
  return Object.assign({}, options, {
    description,
    datatype,
    required,
    schema,
    scoped,
  });
}

export default class BasePort extends EventBase {
  /** The port direction this class represents, or null for the direction-agnostic base. Overridden by InPort and OutPort */
  static portDirection = /** @type {"in"|"out"|null} */ (null);

  /**
   * @param {BaseOptions} options
   * @param {"in"|"out"} direction - The port direction, passed in by the
   *   {@link import("./InPort.js").default|InPort} and
   *   {@link import("./OutPort.js").default|OutPort} subclasses for
   *   direction-specific option validation
   */
  constructor(options, direction) {
    super();
    // Options holds all options of the current port
    this.options = handleOptions(options, direction);
    // Sockets list contains all currently attached
    // connections to the port
    /** @type {Array<import("./InternalSocket.js").InternalSocket|void>} */
    this.sockets = [];
    // Name of the graph node this port is in
    /** @type {string|null} */
    this.node = null;
    /** @type {import("./Component.js").Component|null} */
    this.nodeInstance = null;
    // Name of the port
    /** @type {string|null} */
    this.name = null;
  }

  getId() {
    if (!this.node || !this.name) {
      return "Port";
    }
    // Case-significant naming (work document #15): render the name as
    // authored — uppercasing made case-differing ports ambiguous in
    // error messages
    return `${this.node} ${this.name}`;
  }

  /**
   * @returns {string}
   */
  getDataType() {
    return this.options.datatype || "all";
  }

  getSchema() {
    return this.options.schema || null;
  }

  /**
   * The port's projected in-band guard (work document #50): the
   * comparison-only structural contract admission checks apply. Declared
   * inline via the `guard` port option, or propagated at load time from
   * the package manifest's published signature.
   *
   * @returns {import("./PortContract.js").Guard|null}
   */
  getGuard() {
    return this.options.guard || null;
  }

  /**
   * The port's declared contract policy, when it declares one.
   *
   * @returns {import("./PortContract.js").ContractPolicy|undefined}
   */
  getContractPolicy() {
    return this.options.contract;
  }

  getDescription() {
    return this.options.description;
  }

  /**
   * @param {import("./InternalSocket.js").InternalSocket} socket
   * @param {number|null} [index]
   */
  attach(socket, index = null) {
    let idx = /** @type {number} */ (index);
    if (!this.isAddressable() || index === null) {
      idx = this.sockets.length;
    }
    this.sockets[idx] = socket;
    this.attachSocket(socket, idx);
    if (this.isAddressable()) {
      this.dispatchLifecycleEvent("attach", [socket, idx]);
      return;
    }
    this.dispatchLifecycleEvent("attach", socket);
  }

  /**
   * @param {import("./InternalSocket.js").InternalSocket} socket
   * @param {number|null} [index]
   */
  // biome-ignore lint/correctness/noUnusedFunctionParameters: Overridden in implementation class
  attachSocket(socket, index = null) {}

  /**
   * @param {import("./InternalSocket.js").InternalSocket} socket
   */
  detach(socket) {
    const index = this.sockets.indexOf(socket);
    if (index === -1) {
      return;
    }
    this.sockets[index] = undefined;
    if (this.isAddressable()) {
      this.dispatchLifecycleEvent("detach", [socket, index]);
      return;
    }
    this.dispatchLifecycleEvent("detach", socket);
  }

  isAddressable() {
    if (this.options.addressable) {
      return true;
    }
    return false;
  }

  isRequired() {
    if (this.options.required) {
      return true;
    }
    return false;
  }

  /**
   * @param {number|null} socketId
   * @returns {boolean}
   */
  isAttached(socketId = null) {
    if (this.isAddressable() && socketId !== null) {
      if (this.sockets[socketId]) {
        return true;
      }
      return false;
    }
    if (this.sockets.length) {
      return true;
    }
    return false;
  }

  listAttached() {
    const attached = [];
    for (let idx = 0; idx < this.sockets.length; idx += 1) {
      const socket = this.sockets[idx];
      if (socket) {
        attached.push(idx);
      }
    }
    return attached;
  }

  /**
   * @param {number|null} socketId
   * @returns {boolean}
   */
  isConnected(socketId = null) {
    if (this.isAddressable()) {
      if (socketId === null) {
        throw new Error(`${this.getId()}: Socket ID required`);
      }
      if (!this.sockets[socketId]) {
        throw new Error(`${this.getId()}: Socket ${socketId} not available`);
      }
      // eslint-disable-next-line max-len
      const socket =
        /** @type {import("./InternalSocket.js").InternalSocket} */ (
          this.sockets[socketId]
        );
      return socket.isConnected();
    }

    let connected = false;
    this.sockets.forEach((socket) => {
      if (!socket) {
        return;
      }
      if (socket.isConnected()) {
        connected = true;
      }
    });
    return connected;
  }

  /* eslint-disable class-methods-use-this */
  canAttach() {
    return true;
  }
}
