/**
 * (c) 2021-2026 Henri Bergius
 * SPDX-License-Identifier: EUPL-1.2
 * @file compiler module
 * @description Compile fbp-spec suites into `node:test` describe/it blocks.
 */
/* @ts-self-types="./compiler.d.ts" */

import { describe, it } from "node:test";
import { createNodeModulesRegistry } from "@noflo/loader-node";
import * as noflo from "@noflo/noflo";
import { loadSuitesFromFile } from "./loader.js";
import { executeTestCase } from "./network.js";

/**
 * Compile one suite into a `node:test` describe block.
 *
 * Honors fbp-spec's `skip` (suite and case level, string reason) and
 * `timeout` (suite default, per-case override; fbp-spec default 2000ms).
 * Case names combine the case `name` with its required `assertion`
 * description.
 *
 * The execution backend is pluggable (work document #56): `context.execute`
 * defaults to the in-process `executeTestCase` and receives the same
 * `(loader, suite, testCase, timeout)` shape — a remote backend binds its
 * session instead of the loader.
 *
 * @param {Record<string, any>} suite
 * @param {{ loader: import("@noflo/noflo").ComponentLoader, execute?: (loader: any, suite: Record<string, any>, testCase: Record<string, any>, timeout: number) => Promise<void> }} context
 */
export function compileSuite(suite, context) {
  const execute = context.execute ?? executeTestCase;
  const describeOptions = suite.skip ? { skip: suite.skip } : {};
  describe(suite.name || suite.topic, describeOptions, () => {
    for (const testCase of suite.cases || []) {
      const timeout = testCase.timeout ?? suite.timeout ?? 2000;
      const testOptions = /** @type {{ timeout: number, skip?: string }} */ ({
        timeout,
      });
      if (testCase.skip) testOptions.skip = testCase.skip;
      const label = testCase.assertion
        ? `${testCase.name} — ${testCase.assertion}`
        : testCase.name;
      it(label, testOptions, () =>
        execute(context.loader, suite, testCase, timeout),
      );
    }
  });
}

/**
 * Compile suites loaded from files, sharing one ComponentLoader. The
 * loader consumes a Node.js component registry discovering the project
 * under test (work document #16).
 *
 * @param {string[]} files - Spec file paths
 * @param {{ baseDir?: string }} [options]
 */
export async function compileSpecFiles(files, options = {}) {
  const registry = await createNodeModulesRegistry(
    options.baseDir ?? process.cwd(),
  );
  const loader = new noflo.ComponentLoader({ registry });
  for (const file of files) {
    const suites = await loadSuitesFromFile(file);
    for (const suite of suites) {
      compileSuite(suite, { loader });
    }
  }
}
