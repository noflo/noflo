import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { loadSuitesFromFile } from "@noflo/fbp-spec-runner/loader";
import { executeTestCase } from "@noflo/fbp-spec-runner/network";
import { createNodeModulesRegistry } from "@noflo/loader-node";
import noflo from "@noflo/noflo";

// The package root is the discovery base: the local walker registers the
// components/ directory under the package's own namespace
const baseDir = fileURLToPath(new URL("../", import.meta.url));

// fbp-spec is the preferred test format for components (work document
// #36); the recfile datasheet suites (work document #58) run through the
// monorepo runner in-process
const registry = await createNodeModulesRegistry(baseDir, {});
const loader = new noflo.ComponentLoader({ registry });

// Discover the YAML suites so new ones are picked up without edits
const suiteDir = fileURLToPath(new URL("../spec/", import.meta.url));
const suiteNames = readdirSync(suiteDir)
  .filter((name) => name.endsWith(".rec"))
  .sort();

// Load every suite before registering: node:test drops describes that are
// registered after an async gap once the module body has completed
const suites = [];
for (const suiteName of suiteNames) {
  const file = join(suiteDir, suiteName);
  suites.push(...(await loadSuitesFromFile(file)));
}

for (const suite of suites) {
  describe(suite.name || suite.topic, () => {
    for (const testCase of suite.cases ?? []) {
      const label = testCase.assertion
        ? `${testCase.name} — ${testCase.assertion}`
        : testCase.name;
      const timeout = testCase.timeout ?? suite.timeout ?? 2000;
      it(label, { timeout }, async () => {
        await executeTestCase(loader, suite, testCase, timeout);
      });
    }
  });
}
