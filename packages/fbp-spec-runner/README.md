# @noflo/fbp-spec-runner

In-process test runner for [fbp-spec](https://github.com/noflo/fbp-spec) testsuites, built for NoFlo components and graphs on top of the Node.js `node:test` runner.

Unlike the reference `fbp-spec` runner, which drives a running FBP runtime over the runtime protocol, this runner instantiates components and graphs directly in memory. There is no external runtime to start, no network overhead, and no dependency on Mocha, Chai, or the registry-based tooling chain. Suites produce standard TAP output via `node:test`.

## Writing suites: recfile datasheets

The canonical suite format is the **recfile datasheet** (`.rec`), a [Volvelle Recfile](https://github.com/noflo/noflo) whose `Case` records describe one component's behavior. A datasheet is a component's data sheet. The `Fixture` line is the pinout, each case is a behavior-table row, and `Topic` is the catalog entry. The specification is the test, so it cannot rot.

```rec
%rec: FbpSpec
Topic: math/LowPass

Case: Smooths noisy voltage spikes
Send-alpha: 0.5
Send-in: 12.0
Send-in: 16.0
Expect-out: approx 14.0 +/- 0.01

Case: Rejects NaN samples
Send-in: NaN
Expect-Error: invalid_number
```

The grammar is one page:

- The file starts with the `%rec: FbpSpec` descriptor, then file-level fields inherited by every case: `Topic` (required, the component under test), `Fixture`, `Skip`, and `Timeout`. Lines starting with `#` are comments. Blank lines separate records.
- `Case: <name>` opens a case.
- `Send-<Port>: <value>` sends a packet to a port (name verbatim). Consecutive `Send-` lines form one step's port map. Repeating a port, or sending after an expectation, starts the next step. Successive packets to a port are successive steps, which is what makes testing stateful components possible.
- `Expect-<Port>: [predicate] <value>` asserts on the step's packet on that port. The predicate is `equals` when omitted. The vocabulary is `equals`, `approx <value> +/- <epsilon>`, `above`, `below`, `type`, `contains`, `haveKeys`, `includeKeys`, `noterror`, `envelope <code>`, and `path <jsonpath> <predicate> <value>`. Multiple `Expect-` lines on the same port AND, applying to the same packet. A bare `[]` is the silence expectation: the port must receive no data during the step.
- `Expect-Error: <code>` expects the error port to carry the standard 3-element error envelope with that code.
- `Skip: <reason>` and `Timeout: <ms>` work at file and case level.

Values are JSON when they parse as JSON, else bareword strings. `NaN`, `Infinity` and `-Infinity` are explicit literals. The `Fixture` field is one-line `.fbp` with `;` as the statement separator. A bare single-process fixture like `Fixture: Testee(Repeat)` expands with default exports `Testee.in:in` and `Testee.out:out`:

```rec
%rec: FbpSpec
Topic: Repeat
Fixture: Testee(Repeat)

Case: Passes a string through unchanged
Send-in: hello world
Expect-out: hello world
```

Semantically, a case is the projection of one fixture execution's event stream to the fixture boundary, grouped into steps. It uses the same telemetry vocabulary Flowtrace records, filtered to intent. Port names are case-sensitive. With no `Fixture` field, sends and expectations address the `Topic` component's own ports.

Datasheets parse with no dependencies beyond the language core. The same vectors pin the rec→JSON compilation for cross-implementation readers such as MicroFlo's native evaluator. Compiled cases always use the pairwise step-array form. `inputs` (and `expect`, when the case asserts) are arrays of step objects, one entry per step, single-step cases included. An array value is therefore unambiguously a packet payload and can never be misread as the legacy packet-list deviation. The loader remains permissive for legacy bare-object JSON suites.

## Running suites

```shell
npx @noflo/fbp-spec-runner --base-dir . spec
```

The runner discovers components from the project under test using the [Node.js component registry](../loader-node/) (the `noflo` metadata in `package.json` and component sources under `components/`). `--base-dir` sets the project root. Positional arguments are suite files or directories (`.rec`, `.json`).

Exit code is non-zero when any test case fails, and the output is plain `node:test` TAP. It therefore integrates with any test reporter or CI system.

## Supported fbp-spec features

- Recfile datasheet suites (`.rec`) and JSON suites. Legacy YAML suites are not executed by the runner. Convert them with `fbp-spec-to-rec`
- Suites with no `fixture`, running against the `topic` component directly
- Explicit fixture graphs, both `type: json` (FBP graph JSON) and `type: fbp` (FBP DSL source)
- Pairwise input and expect sequences for testing stateful components
- The full expectation operator vocabulary: `equals`, `approx`, `above`, `below`, `type`, `haveKeys`, `includeKeys`, `contains`, `noterror`, the volvelle `envelope` operator, silence expectations, with JSONPath targeting via `path`
- Suite- and case-level `skip` and `timeout` (default 2000ms)

As in the reference runner, a data packet arriving on a port named `error` fails the case unless the case expects data on that port.

Not supported (yet): bracket-stream assertions.

## Converting legacy YAML suites

YAML remains the interchange format of the wider fbp-spec ecosystem. The `fbp-spec-to-rec` converter is the one-way bridge:

```shell
npx fbp-spec-to-rec spec/*.yaml
```

It writes `.rec` datasheets next to their sources (one suite per file. Multi-suite YAML produces `name.rec`, `name-2.rec`, and more). It verifies each output parses back. It reports the descriptions the datasheet format deliberately does not carry (suite names, case assertions). Existing outputs are refused unless `--force` is set.

## Differences from the reference runner

- Tests execute in-process against NoFlo's own engine instead of a runtime speaking the FBP runtime protocol. This means browser-only components and non-NoFlo runtimes are not supported.
- Each test case runs against a freshly instantiated fixture, giving deterministic, order-independent isolation. State carries between sequence steps within a case, but not between cases.

## Programmatic use

The modules are published to [JSR](https://jsr.io/@noflo/fbp-spec-runner) and can be used separately:

```js
import { compileSpecFiles } from "@noflo/fbp-spec-runner/compiler";

compileSpecFiles(["spec"], { baseDir: "." });
```

- `./compiler`. Compiles suites into `node:test` suites
- `./network`. Deterministic in-process test case execution
- `./fixture`. Fixture graph resolution for explicit `json` and `fbp` fixtures
- `./loader`. Datasheet, YAML and JSON suite loading and validation
- `./datasheet`. Recfile datasheet parsing (`parseDatasheet`) and canonical serialization (`serializeDatasheet`)
- `./convert`. Legacy YAML and JSON suite to datasheet conversion (`fbp-spec-to-rec`)
- `./assertions`. Expectation operator evaluation

## Vendored dependencies

To keep the runner durable against upstream registry changes, the JSONPath (`jsonpath-plus`) and YAML parsers are committed as version-pinned single-file bundles under [`vendor/`](./vendor/), with their licenses. They can be regenerated with `node utils/generate-vendors.mjs`. The YAML parser is a legacy concern used only by the `fbp-spec-to-rec` converter. The runner's suite loader is datasheet and JSON only, and YAML never enters a runtime path.
