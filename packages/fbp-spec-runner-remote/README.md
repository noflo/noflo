# fbp-spec-runner-remote

`@noflo/fbp-spec-runner-remote` runs [fbp-spec](https://github.com/noflo/fbp-spec) suites against a running FBP Protocol 2.0 runtime over Reticulum, producing standard TAP output via `node:test`. It is the remote counterpart of [`@noflo/fbp-spec-runner`](../fbp-spec-runner/) (work document #56). The in-process runner instantiates components and graphs directly in memory, while this runner drives a runtime over the wire. Same suite files, same compiler, same expectation semantics, and no local component loading.

## Writing suites: recfile datasheets

Suites load through the shared `@noflo/fbp-spec-runner/loader`, so the supported formats are exactly the in-process runner's:

- Recfile datasheet suites (`.rec`) are the canonical authoring form: a Volvelle Recfile whose `Case` records describe one component's behavior. See the [datasheet format documentation](../fbp-spec-runner/README.md#writing-suites-recfile-datasheets) for the grammar, the expectation vocabulary, and the compiled-model contract. Compiled cases always use the pairwise step-array form. `inputs` and `expect` are arrays of step objects, single-step cases included, so array values are unambiguously packet payloads
- JSON suites (`.json`), including legacy bare-object single-step cases, which the loader accepts and the runner treats as one step
- Legacy YAML suites are not executed. Convert them with `fbp-spec-to-rec`

Directory arguments discover `.rec` and `.json` files. Explicit file paths load as given.

## Running suites

```
npx fbp-spec-runner-remote [options] <file-or-dir> [...]
```

The CLI resolves spec files, then re-executes itself under `node --test` so failures produce a non-zero exit code and standard reporting. One Reticulum session is shared by the whole run. It opens before the first case and closes after the last.

Options:

- `--runtime <name>`. Discover the runtime by its announce name
- `--dest <hex>`. Address a known runtime destination hash directly (skips discovery)
- `--interface <h:p>`. rnsd TCP interface to attach to (default `127.0.0.1:4242`)
- `--identity <file>`. Client identity key (default `~/.fbp-spec-runner/identity.key`, env `FBP_SPEC_IDENTITY`). Generated on first run
- `--quiet-ms <n>`. Telemetry-quiet window for silence assertions (default `300`)

## Runtime requirements

The runtime's granted capabilities must cover `GRAPH_READ`, `GRAPH_EDIT`, `LIFECYCLE_CTRL`, `TELEMETRY_READ`, and `COMPONENT_READ`. Discovery uses the runtime's announce. The authenticated link and capability check happen once per session (see `./session`).

## Execution semantics

Each case runs on its own ephemeral plane of the runtime, so cases are isolated and order-independent. The fixture graph is built through `0x14` ops. The network is started with `0x40`. Case inputs are sent as `0x47` packets through client streams held open across steps. Results are observed as flowtrace DATA events on the `0x32` telemetry stream. The plane is dropped with `0x15`. As in the in-process runner, a data packet arriving on a port named `error` fails the case unless that port is expected.

Remote divergences from the in-process backend are documented in the driver. They cover wall-clock case timeouts, telemetry-flush send latency, and a telemetry-quiet window as the quiescence drain for silence assertions.

## Modules

- `./session`. A runner session: discovery, the authenticated link, the capability check, and the telemetry subscription every case observes. One link, one subscription, and cases get ephemeral planes on top
- `./driver`. `executeRemoteTestCase` runs one test case against the runtime on its own ephemeral plane, same contract as the in-process `executeTestCase`

Suites compile through `@noflo/fbp-spec-runner/compiler`, so alternate execution backends can plug into the same `context.execute` seam.
