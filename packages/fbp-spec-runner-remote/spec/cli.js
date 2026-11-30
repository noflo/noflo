//     @noflo/fbp-spec-runner-remote - Remote fbp-spec runner over FBP Protocol 2.0
//     SPDX-License-Identifier: EUPL-1.2

/**
 * @file cli spec
 * @description Argument parsing and suite registration for the remote
 *   runner CLI. The protocol/session behavior is covered by the driver
 *   spec against an in-process runtime; the Reticulum transport wiring is
 *   exercised end-to-end by the fbp-client interop suite's topology, not
 *   here.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseArgs } from "../src/cli.js";

describe("remote runner CLI arguments", () => {
  it("applies the documented defaults", () => {
    const state = parseArgs(["spec/suite.yaml"]);
    assert.equal(state.code, 0);
    assert.deepEqual(state.targets, ["spec/suite.yaml"]);
    assert.equal(state.iface, "127.0.0.1:4242");
    assert.match(state.identity, /\.fbp-spec-runner\/identity\.key$/);
  });

  it("parses the runtime, interface, and quiet-window flags", () => {
    const state = parseArgs([
      "--runtime",
      "my-runtime",
      "--interface",
      "10.0.0.1:4242",
      "--quiet-ms",
      "500",
      "--dest",
      "aabb",
      "spec/",
    ]);
    assert.equal(state.runtime, "my-runtime");
    assert.equal(state.iface, "10.0.0.1:4242");
    assert.equal(state.quietMs, 500);
    assert.equal(state.dest, "aabb");
  });

  it("short-circuits on --help", () => {
    const state = parseArgs(["--help"]);
    assert.equal(state.code, -1);
  });

  it("rejects unknown options and missing values", () => {
    assert.throws(() => parseArgs(["--frobnicate"]), /Unknown option/);
    assert.throws(() => parseArgs(["--runtime"]), /requires a value/);
  });
});
