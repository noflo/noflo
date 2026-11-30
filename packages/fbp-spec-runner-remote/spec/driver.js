//     @noflo/fbp-spec-runner-remote - Remote fbp-spec runner over FBP Protocol 2.0
//     SPDX-License-Identifier: EUPL-1.2

/**
 * @file driver spec
 * @description The remote execution backend driven against an in-process
 *   `@noflo/runtime` over a fake link (work document #56): the runtime's
 *   server handles frames from the client's link, and the server's
 *   send/broadcast fan out as link data events. No Reticulum transport —
 *   the wire-format behavior is pinned by the runtime package's own specs,
 *   this spec pins the runner semantics on top of them.
 */

import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { GraphModel } from "@noflo/graph";
import { Component, ComponentLoader } from "@noflo/noflo";
import { assembleRuntime } from "@noflo/runtime";
import { RuntimeClient } from "@noflo/runtime-client";
import { executeRemoteTestCase } from "../src/driver.js";
import { finalizeSession } from "../src/session.js";

/**
 * A passthrough component: `in` -> `out`.
 *
 * @returns {Component}
 */
function makeRepeat() {
  const c = new Component({
    inPorts: { in: { datatype: "all" } },
    outPorts: { out: { datatype: "all" } },
    process(input, output) {
      if (!input.hasData("in")) {
        return;
      }
      output.sendDone({ out: input.getData("in") });
    },
  });
  return c;
}

/**
 * An error-envelope component: emits the standard 3-element envelope on
 * `error` for non-string input.
 *
 * @returns {Component}
 */
function makeEnveloper() {
  const c = new Component({
    description: "Emits an error envelope for non-string input",
    inPorts: { in: { datatype: "all" } },
    outPorts: { error: { datatype: "all" } },
    process(input, output) {
      if (!input.hasData("in")) {
        return;
      }
      const value = input.getData("in");
      if (typeof value === "string") {
        output.done();
        return;
      }
      output.sendDone({ error: [2, "test/Enveloper", "not a string"] });
    },
  });
  return c;
}

/**
 * An accumulating component for stateful sequences.
 *
 * @returns {Component}
 */
function makeAccumulate() {
  const c = new Component({
    inPorts: { in: { datatype: "int" } },
    outPorts: { out: { datatype: "int" } },
    process(input, output) {
      if (!input.hasData("in")) {
        return;
      }
      this.sum ??= 0;
      this.sum += input.getData("in");
      output.sendDone({ out: this.sum });
    },
  });
  return c;
}

/**
 * A sink-only component whose outport stays silent: consumes and completes.
 *
 * @returns {Component}
 */
function makeSilent() {
  const c = new Component({
    inPorts: { in: { datatype: "all" } },
    outPorts: { out: { datatype: "all" } },
    process(input, output) {
      if (!input.hasData("in")) {
        return;
      }
      input.getData("in");
      output.done();
    },
  });
  return c;
}

/**
 * The test component catalog served by the runtime's registry.
 *
 * @returns {Record<string, any>}
 */
function catalogSignatures() {
  const port = (id) => ({ id, type: "all" });
  return {
    "test/Repeat": {
      type: "elementary",
      in: [port("in")],
      out: [port("out")],
    },
    "test/Enveloper": {
      type: "elementary",
      in: [port("in")],
      out: [port("error")],
    },
    "test/Accumulate": {
      type: "elementary",
      in: [port("in")],
      out: [port("out")],
    },
    "test/Silent": {
      type: "elementary",
      in: [port("in")],
      out: [port("out")],
    },
  };
}

/**
 * A fake link: the client's frames go to the runtime server, the server's
 * replies and broadcasts fan out as link data events.
 *
 * @param {any} server
 * @param {string} linkId
 * @returns {{ link: any, delivered: Uint8Array[] }}
 */
function fakeLink(server, linkId) {
  /** @type {Uint8Array[]} */
  const delivered = [];
  const listeners =
    /** @type {Record<string, ((event: any) => void)[]>} */ ({});
  const link = {
    addEventListener(type, handler) {
      if (!listeners[type]) {
        listeners[type] = [];
      }
      listeners[type].push(handler);
    },
    removeEventListener(type, handler) {
      listeners[type] = (listeners[type] ?? []).filter((h) => h !== handler);
    },
    async send(packet) {
      await server.handleFrame(packet.payload, linkId);
    },
    async teardown() {
      /* noop */
    },
    dispatch(payload) {
      delivered.push(payload);
      const event = { detail: { packet: { payload } } };
      for (const handler of listeners.data ?? []) {
        handler(event);
      }
    },
  };
  return { link, delivered };
}

describe("remote test case execution", () => {
  /** @type {any} */
  let session = null;
  /** @type {any} */
  let runtime = null;

  before(async () => {
    /** @type {((payload: Uint8Array) => void)|undefined} */
    let dispatch;
    const toClient = (/** @type {Uint8Array} */ bytes) => dispatch?.(bytes);
    const loader = new ComponentLoader({
      registry: {
        list: () => ({
          "test/Repeat": { getComponent: makeRepeat },
          "test/Enveloper": { getComponent: makeEnveloper },
          "test/Accumulate": { getComponent: makeAccumulate },
          "test/Silent": { getComponent: makeSilent },
        }),
        get: (name) => {
          const factories = {
            "test/Repeat": makeRepeat,
            "test/Enveloper": makeEnveloper,
            "test/Accumulate": makeAccumulate,
            "test/Silent": makeSilent,
          };
          return factories[name]
            ? Promise.resolve({ getComponent: factories[name] })
            : Promise.resolve(undefined);
        },
      },
    });
    runtime = await assembleRuntime({
      graph: new GraphModel({ name: "main" }),
      catalog: { signatures: catalogSignatures },
      componentLoader: loader,
      capabilityPolicy: () => 0xff,
      capabilities: [
        "GRAPH_READ",
        "GRAPH_EDIT",
        "TELEMETRY_READ",
        "LIFECYCLE_CTRL",
        "COMPONENT_READ",
      ],
      send: (bytes, context) => {
        if (context === "runner") toClient(bytes);
      },
      broadcast: (bytes, except) => {
        if (except !== "runner") toClient(bytes);
      },
      autostart: false,
    });
    const { link } = fakeLink(runtime.server, "runner");
    dispatch = (payload) => link.dispatch(payload);
    await runtime.server.authorize("runner", "test-identity");
    const client = new RuntimeClient({
      link,
      auth: { protocolVersion: 2, capabilityMask: 0xff },
      clientId: "fbp-spec-runner",
    });
    session = await finalizeSession({
      client,
      link,
      auth: { protocolVersion: 2, capabilityMask: 0xff },
      runtimeName: "test-runtime",
    });
  });

  it("runs a simple passing case against a registry component", async () => {
    await executeRemoteTestCase(
      session,
      { topic: "component", component: "test/Repeat" },
      {
        name: "simple",
        assertion: "should repeat",
        inputs: { in: 42 },
        expect: { out: { equals: 42 } },
      },
      2000,
    );
  });

  it("runs a case with an explicit JSON fixture graph", async () => {
    await executeRemoteTestCase(
      session,
      {
        topic: "test/Repeat",
        fixture: {
          type: "json",
          data: JSON.stringify({
            processes: { Testee: { component: "test/Repeat" } },
            inports: { in: { process: "Testee", port: "in" } },
            outports: { out: { process: "Testee", port: "out" } },
          }),
        },
      },
      {
        name: "fixture",
        assertion: "should repeat through the graph",
        inputs: { in: "hello" },
        expect: { out: { equals: "hello" } },
      },
      2000,
    );
  });

  it("matches the error envelope on the error port", async () => {
    await executeRemoteTestCase(
      session,
      { topic: "component", component: "test/Enveloper" },
      {
        name: "envelope",
        assertion: "should carry the standard error envelope",
        inputs: { in: 42 },
        expect: {
          error: { envelope: { code: 2, source: "test/Enveloper" } },
        },
      },
      2000,
    );
  });

  it("fails when the error port emits without being expected", async () => {
    await assert.rejects(
      executeRemoteTestCase(
        session,
        { topic: "component", component: "test/Enveloper" },
        {
          name: "unexpected error",
          assertion: "should fail on unexpected error",
          inputs: { in: 42 },
          expect: {},
        },
        2000,
      ),
      /unexpected error packet on port 'error'/,
    );
  });

  it("runs pairwise stateful sequences", async () => {
    await executeRemoteTestCase(
      session,
      { topic: "component", component: "test/Accumulate" },
      {
        name: "sequence",
        assertion: "should accumulate",
        inputs: [{ in: 1 }, { in: 2 }, { in: 10 }],
        expect: [
          { out: { equals: 1 } },
          { out: { equals: 3 } },
          { out: { equals: 13 } },
        ],
      },
      5000,
    );
  });

  it("asserts silence on an exported outport", async () => {
    await executeRemoteTestCase(
      session,
      { topic: "component", component: "test/Silent" },
      {
        name: "silence",
        assertion: "should stay silent",
        inputs: { in: 1 },
        expect: { out: [] },
      },
      5000,
      { quietMs: 200 },
    );
  });

  it("fails the silence expectation when data arrives", async () => {
    await assert.rejects(
      executeRemoteTestCase(
        session,
        { topic: "component", component: "test/Repeat" },
        {
          name: "unexpected packet",
          assertion: "should fail on silence",
          inputs: { in: 1 },
          expect: { out: [] },
        },
        5000,
        { quietMs: 200 },
      ),
      /Expected no packets on port out/,
    );
  });

  it("fails on a wrong expectation", async () => {
    await assert.rejects(
      executeRemoteTestCase(
        session,
        { topic: "component", component: "test/Repeat" },
        {
          name: "wrong",
          assertion: "should fail",
          inputs: { in: 1 },
          expect: { out: { equals: 2 } },
        },
        2000,
      ),
      /deep equality/,
    );
  });

  it("rejects an unknown component as a clear setup error", async () => {
    await assert.rejects(
      executeRemoteTestCase(
        session,
        { topic: "component", component: "test/Nope" },
        {
          name: "unknown",
          assertion: "should fail clearly",
          inputs: { in: 1 },
          expect: { out: { equals: 1 } },
        },
        2000,
      ),
      /not in the runtime's registry/,
    );
  });
});
