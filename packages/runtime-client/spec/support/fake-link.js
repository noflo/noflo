/**
 * A link double: records sends, delivers injected frames to data
 * listeners, and serves resource requests from a hash map.
 */
export class FakeLink {
  constructor() {
    /** @type {Uint8Array[]} */
    this.sent = [];
    /** @type {Map<string, Uint8Array>} */
    this.resources = new Map();
    /** @type {Array<(payload: Uint8Array) => void>} */
    this.dataListeners = [];
    this.teardownCalls = 0;
    /** The peer link's MDU: tests set it to exercise the carriage. */
    this.mdu = 431;
    /** @type {Map<string, Uint8Array>} Uploads pushed via request(UPLOAD_PATH, bytes). */
    this.uploads = new Map();
    this.uploadCounter = 0;
    this.uploadHandler = null;
  }

  /**
   * @param {string} type
   * @param {(event: any) => void} listener
   */
  addEventListener(type, listener) {
    if (type === "data") {
      this.dataListeners.push(listener);
    }
  }

  removeEventListener(_type, listener) {
    const i = this.dataListeners.indexOf(listener);
    if (i !== -1) {
      this.dataListeners.splice(i, 1);
    }
  }

  /**
   * Deliver an inbound frame payload to data listeners.
   *
   * @param {Uint8Array} payload
   */
  deliver(payload) {
    for (const listener of [...this.dataListeners]) {
      listener({
        detail: { packet: { payload }, type: "data" },
      });
    }
  }

  /**
   * @param {{ packetType: number, payload: Uint8Array }} packet
   */
  async send(packet) {
    this.sent.push(packet.payload);
  }

  /**
   * The link REQUEST/RESPONSE API: a bare token fetch serves the
   * resource map; a call with a body pushes to the upload handler (the
   * runtime's UPLOAD_PATH), which answers the token.
   *
   * @param {string} hash
   * @param {Uint8Array|null} [data]
   * @returns {Promise<Uint8Array>}
   */
  async request(hash, data = null) {
    if (data !== null) {
      if (!this.uploadHandler) {
        throw new Error(`no upload handler registered for ${hash}`);
      }
      return this.uploadHandler(data);
    }
    const bytes = this.resources.get(hash);
    if (!bytes) {
      throw new Error(`resource not found: ${hash}`);
    }
    return bytes;
  }

  async teardown() {
    this.teardownCalls += 1;
  }
}
