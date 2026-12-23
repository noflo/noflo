# Migrating a NoFlo component library to NoFlo 2.x

This is a self-contained execution protocol for migrating a NoFlo component library (for example `noflo-strings`, `noflo-webserver`) to be compatible with `@noflo/noflo` 2.x. It is written to be handed to an LLM coding agent together with a path to the library repository, with no other context required.

Execute the phases in order. Do not skip the audit (phase 0). The rest of the protocol depends on the inventory it produces. When this protocol conflicts with observable behavior of the installed `@noflo/noflo` 2.x version, the installed package wins. Verify against its actual source before deviating, and record the deviation as an amendment (see below).

## Amending this document

This is living documentation. When you encounter an edge case, failure mode, or discovery rule not covered here, you are expected to contribute the finding back:

- Add a bullet to the [pitfall quick reference](#8-pitfall-quick-reference) with a minimal reproduction description and the fix.
- If the finding generalizes beyond one library, extend the relevant normative section as well. General findings include a new discovery rule, a new Process API constraint, or a new test pattern.
- Keep amendments factual and minimal: state the observed behavior and the correct pattern, not the debugging journey.
- Reference concrete evidence (file and line in the installed `@noflo/noflo`, `@noflo/loader-node`, or `@noflo/fbp-spec-runner` source) where possible.

Amendments from real migrations are the primary way this guide stays correct. Prefer amending over working around silently.

## 1. Target state: what "NoFlo 2.x compatible" means

A library is 2.x-compatible when all of the following hold. Treat these as the definition of done. The final verification checklist in section 7 mirrors them.

**Terminology:** the opening and closing packets that structure a stream are **brackets** (`openBracket` and `closeBracket`), and a bracket-delimited sequence of IPs is a **stream**. The 0.x-era term "groups" is retired. Prose, descriptions, and error messages say brackets. Components or ports whose legacy names contain "group" (for example `groups/ReadGroup` or its `group` port) keep those names for graph compatibility, while their documentation speaks of brackets.

**Runtime and packaging:**

- The library is plain ESM (`"type": "module"` in `package.json`), zero build step: no Babel, Webpack, Grunt, Gulp, or CoffeeScript compiler in the pipeline.
- Components are `.js` files (ESM because of the package `type`) in a `components/` directory at the package root.
- It declares `"@noflo/noflo"` as a dependency (see the namespace mapping in section 5.2). It never depends on the unscoped `noflo` 1.x package.
- Supported runtime is Node.js >= 22 (`"engines": { "node": ">=22" }`). Cross-runtime compatibility with Deno and Bun comes for free if the Web-standards rules in section 3.8 are followed.

**Component contract:**

- Every component is implemented with the Process API (`component.process((input, output, context) => {...})`). Legacy styles (direct `outPorts.send`, `input.on("data")`, manual `beginGroup` handling) are not part of the migration target.
- Every component module exports a named `getComponent` function returning a component instance.
- Components honor the correctness rules in section 3: typed ports, control ports, bracket forwarding, error routing, statelessness, and 2.x backpressure semantics.

**Test contract:**

- Component behavior is covered by fbp-spec suites in `spec/`, executed with `@noflo/fbp-spec-runner`.
- Behavior the fbp-spec runner cannot express (server lifecycles, error-path assertions, timing) is covered by `node:test` files in `test/`.

**Base-class libraries:** a package whose public surface is a `Component` subclass or message helpers for other libraries to build on. Such a package follows the packaging, tooling, and license rules above. It ships no `components/` directory. `@noflo/assembly` in the core monorepo is the in-tree example. The Component contract and the fbp-spec floor do not apply to it. Cover the class API (hook wiring through `process()`, validation, message helpers) with `node:test` suites. Exercise any embedded example graphs through `@noflo/loader-node` discovery instead of publishing them.

### 1.1 Component discovery in 2.x

NoFlo 2.x core does not discover anything. Applications supply a component registry. On Node.js the registry is provided by `@noflo/loader-node` (`createNodeModulesRegistry(baseDir)`), which discovers components via `fbp-manifest`. Library authors do not instantiate the registry, but the library layout must satisfy what it scans:

- Scanned directories: `components/` for components, `graphs/` for graph files (`.fbp`, `.json`) which register as pre-parsed subgraph components, `spec/` for fbp-spec files associated to components by file basename.
- Scanned file extensions for components: `.js`, `.coffee`, `.ts`, `.litcoffee`. **`.mjs` is NOT discovered**. Never use the `.mjs` extension for components. Use `.js` and rely on `"type": "module"`.
- The component name is the file basename (`components/Replace.js` → `Replace`), overridable with an `@name Foo` comment in the source. Keep names equal to filenames.
- The library identifier is the npm package name minus any `@scope/` prefix and minus a leading `noflo-`. `noflo-strings` components are addressed as `strings/Replace`. `@noflo/noflo` itself uses bare names like `Repeat`.
- Graphs and code may reference components by the bare component name even when they register under a library prefix. `NodeModulesRegistry.get()` and `ComponentLoader.load()` both fall back to a basename match across the catalog. 1.x-era graphs that address local components unprefixed keep resolving unchanged.
- `noflo.icon` (a Font Awesome icon name without prefix) and `noflo.loader` are read from `package.json`. Keep the `noflo.icon` key.
- **`noflo.loader` plugin modules are Promise-based in 2.x.** A plugin is a module whose default export is a function receiving a registration shim (`registerComponent`, `registerGraph`, `setLibraryIcon`) and **returning a Promise** (or nothing). The promise settles when its registration work is done. The 1.x `(loader, callback)` completion-callback contract is gone. Do async registration work inside the function and return the promise. Throwing or rejecting fails loading.
- Components are imported eagerly at discovery. Component modules must be side-effect free at import time: no server starts, no file writes, no timers.
- TypeScript components (`.ts`) are only loadable when a TypeScript compiler is installed in the consuming project (they go through a transpile-and-evaluate path). Migrated libraries should ship plain ESM JavaScript regardless.
- The generated `fbp.json` manifest cache is an application concern: never commit it to a library repository.

### 1.2 Loading shape

The loader accepts platform-neutral definitions: an ESM module object with a `getComponent` function, a bare factory function, or a `GraphModel`. The canonical library export is the named export:

```js
export function getComponent() {
  // build and return the component instance
}
```

CommonJS `exports.getComponent` modules are only reachable through CJS and ESM interop. Do not rely on it. The target is ESM everywhere.

## 2. Execution protocol

### Phase 0: Audit

Before changing anything, produce a migration plan and store it in the working notes. Inventory:

- Every component file: language, module system, Process API compared with legacy, ports and their datatypes, presence of error ports, instance state, side effects.
- Every dependency: what it is used for, its `@noflo`-namespaced or native replacement.
- Test setup: framework, what each existing test asserts (these become the fbp-spec cases. Do not lose coverage in translation).
- Build and CI artifacts: Grunt, Gulp, webpack, and karma configs, `.travis.yml`, `.github/workflows/*`, `coffeelint` and `eslint` configs.
- Application-specific surface, when migrating an application rather than a library: audit `.fbp` graphs for duplicate identical edges. 1.x deduplicates them silently, but 2.x raises a hard `GraphModel.addEdge` error (see the pitfall reference). Note that programmatic graph building and graph introspection use the new `GraphModel` API shapes (see pitfalls).
- License situation: run `git shortlog -sne` and inspect the LICENSE file and `package.json`. Existing component libraries keep their original license unchanged (see section 5.6). Flag anything ambiguous to the user.
- README claims and examples that will need updating.

Deliverable: a checklist mapping each component and test to its migration action. Flag anything ambiguous (semantic changes, components that should be redesigned rather than translated) to the user before proceeding.

### Phase 1: Package and tooling

See section 5 for the normative rules. Apply them: `package.json` (type, engines, exports, scripts, dependencies), `.editorconfig`, Biome, `tsconfig.json` with `checkJs`, GitHub Actions workflows including OIDC publishing, license, `CHANGELOG.md`.

Do this phase before touching component code, so that formatting and type checking are in place to validate phases 2 to 4.

### Phase 2: Component source conversion

Mechanical conversion of every source file to the target shape (section 1). This covers CoffeeScript to idiomatic JavaScript, CommonJS to ESM, `node:` prefixes for builtins, removal of `coffeescript`, `grunt`, `karma`, and `webpack` artifacts and the original `.coffee` files. Do not change behavior in this phase beyond what the module conversion requires. Semantic fixes are phase 3.

Delete converted `.coffee` files with `git mv`-equivalent history preservation where renaming applies. For CoffeeScript-to-JS this is a rewrite, not a rename. New `.js` files replace them.

### Phase 3: Component correctness

Walk every component against the normative rules in section 3 and fix violations. Look for missing datatypes, missing error routing, manual default handling, and dead early-return branches. Also look for un-awaited fan-out sends, instance state that is not generator resource, and sync APIs that native async ones should replace.

### Phase 4: Tests

Migrate tests per section 4: one fbp-spec YAML suite per component in `spec/` (primary), and `node:test` files in `test/` for what the runner cannot express (fallback). Every component must have at least one fbp-spec case. That is the smoketest floor.

### Phase 5: Documentation and verification

- Update README: ESM and `@noflo/noflo` examples, correct install and usage instructions, removed badges, removed stale "Changes" sections (moved to CHANGELOG.md in phase 1).
- Update the `CHANGELOG.md` Unreleased segment with the migration summary.
- Run the full verification checklist in section 7 and report the result to the user. Leave changes uncommitted for review.

## 3. Component authoring rules (normative)

### 3.1 File and export shape

```js
// components/DoThing.js
import { Component } from "@noflo/noflo";

/**
 * @returns {import("@noflo/noflo").Component} The configured component
 */
export function getComponent() {
  const c = new Component({
    description: "One-line description of what the component does",
    inPorts: { /* ... */ },
    outPorts: { /* ... */ },
  });
  c.process((input, output) => {
    // ...
  });
  return c;
}
```

- One component per file, filename equals component name.
- Component names are verbs (`SplitStr`, `SendResponse`), not nouns. Do not rename existing components during migration (that breaks consumer graphs). Apply the naming rule to new components only.
- The options-object constructor form shown above is preferred. Imperative `c.inPorts.add(...)` after construction is equivalent and also supported.
- Set `c.icon` on components where a component-specific icon helps. The library default comes from `noflo.icon` in `package.json`.
- Component modules are side-effect free at import time (discovery imports them eagerly).

### 3.2 Ports

- **Per-instance port behavior via node metadata** (work document #44): a component's port knobs (`control`, `scoped`, `forwardBrackets`) are declared per component. A graph can override them per node instance through the core-owned `noflo.*` metadata keys. `noflo.control: string[]` declares the instance's complete gate-inport set, replacing the declaration: listed names are gates, and unlisted former gates become firing edges. `noflo.scoped: object` maps port-name → boolean. `noflo.forwardBrackets: object` replaces per-inport rules, including the framing-termination empty rule. The network applies the overrides after instantiation and before wiring. Overrides are per-instance (other instances of the component keep their declarations). They are validated loudly (unknown keys, nonexistent ports, and mistyped values are build errors). A node without `noflo.*` metadata is untouched. The component declares the opt-in commitment publish-time by composing the keys into the component's config schema (work documents #37 and #25). The commitment says its process function tolerates the override family. The runtime applies what the metadata says.
- **Port names are case-significant** (work document #15): declare ports with their true casing. `outString` and `outstring` are distinct ports, and author casing is preserved end to end (DSL, FBP JSON, network ports). The 1.x lowercase-only naming convention is retired: a component port named `Foo` is now legal. Legacy graphs authored against case-normalized names carry `caseSensitive: false` in FBP JSON and import with port names normalized to lowercase. Graphs without the flag (or with `caseSensitive: true`) preserve casing and match references exactly. A case-mismatched reference then fails loudly at network build instead of silently resolving.
- Every port declares a `datatype`. Valid values: `all`, `string`, `number`, `int`, `object`, `array`, `boolean`, `color`, `date`, `function`, `buffer`, `stream`, plus the inport-only `bang`. `bang` is not a payload statement. It marks an inport whose IPs cause an activation and are eaten regardless of their contents (inport-only datatype, port-contract vocabulary, proposed work document #50). Outports cannot declare it, because the port classes reject the declaration. Where an outport emits a bare signal, declare `boolean`: that is almost always what a "bang outport" actually wants. Use `all` only when the component genuinely accepts anything. Routing-type components pass the IP forward regardless of its contents.
- A port may declare a `schema` (work document #37 §3.1). The schema takes one of two forms. It is a `ns/name` schema artifact id as a string, where the document lives in the package's `schemas/` directory. Or it is an inline JSON Schema object, which the manifest generator hoists into a content-addressed entry at publish. The `datatype` remains the coarse floor. The schema refines it, never replaces it. URL-based and MIME-type schemas are not valid. The publish pipeline derives each port's in-band `guard` from the schema automatically. An explicitly declared `guard` must equal that projection, or the manifest generation fails. The division of labor: schemas guard **structure** (fields, types, staging completeness, envelope shape, that is what a generic validator can check without knowing the domain). The component's code owns **business logic** (value correctness, cross-field invariants, failure handling). Do not encode business rules as schema combinators. See `documents/port-schemas.md` for the doctrine and the car-factory reference implementation.
- The 1.x port options `values` and `default` are retired (work document #37 §3.4). The one-pass rewrite replaces them at component-source level:
  - `values: ['a', 'b']` becomes `schema: { "enum": ['a', 'b'] }`. The publish pipeline derives the in-band enum guard from it automatically, so the runtime keeps a cheap diagnostic check for exactly the case `values` covered. What is lost is the throw, honestly. A component that must enforce its inputs validates in its process function, as it needed to for everything `values` could not express.
  - `default` becomes a graph IIP, semantically an initial information packet, visible, convergent, and wire-carried. The editor prefills the IIP editor from schema `default`. State the consumption gap honestly: a 1.x default was re-readable on every activation (a data delegate), while an IIP is consumed by its first read. Components whose logic re-reads the default on every activation migrate to one of three shapes. Shape one is a control inport plus an IIP, where configuration redelivers at each network start and never fires the process. Shape two is internal state initialized at start. Shape three is an explicit process-function fallback.
- Every port gets a `description` where the role is not obvious from the name.
- **Control ports are gates** (noflo issue #607, work document #1 Phase 2). A control port (`control: true`) carries standing configuration. It reads non-consumingly. It never fires a scopeless activation on its own. Its arrival re-fires the process once per scope that holds data on the component's other ports. The control value is readable in that firing and left buffered. This makes the arrival-order question disappear: configuration arriving after scoped messages re-fires the waiting processes instead of stranding them. If an arrival should itself be the trigger (a command, not configuration), that is a regular firing port, not a control port. **The engine's firing rule is one rule for all ports** (work document #47, delivering the semantics trustmaster articulated in the #607 discussion). An arrival on any port re-fires the process once per scope holding unprocessed input on any non-control port. Control buffers are standing state, and forwarding inports follow the forwarding machinery. Arrival order across ports therefore changes only *when* activations run, never *what* they see. The `triggering` port option is removed from the typed and documented option set. A source still declaring it passes it through as an unknown key, and it does nothing. Reading a control port does not consume the packet. The per-instance overrides carry three rejections. Subgraph nodes are excluded (the relay semantics for exported ports are not defined, so override the inner graph's node instead). `noflo.scoped` is inports-only (the outport-side flip needs its own design pass). Addressable inports cannot be promoted to gates (the gate walk does not scan addressable buffers). Control ports buffer the latest stream. Brackets are kept. A new stream (openBracket or unbracketed data IP) discards the previously buffered one. `has()` and `hasData()` report whether a data IP is present in the buffered stream, and `getStream()` reads the buffered stream. Multi-value configuration streams can therefore be read from control ports. Because delivery timing of IIPs versus data is not guaranteed within one activation, guard reads: check `input.hasData("pattern")` before `input.getData("pattern")` and keep a local fallback.
- Mark ports the component cannot work without as `required: true`.
- Declare an `error` outport (`datatype: "object"`) on every component that can fail (see 3.5).
- **IP ownership and fan-out** (work document #38 §3.2): an IP is owned by exactly one process at a time. The receiving buffer stamps `ip.owner`. Ownership moves onto the consuming component when it reads, and releases on send. On fan-out (one outport, several attached edges) every edge receives its own IP envelope. IP identities are never shared between edges. The payload reference is declared per IP with `clonable` (default `true`): fan-out deep-copies the payload per edge via `structuredClone`. Mark a payload that must not be copied (a shared canvas, a function, a resource handle) with `clonable: false`. Sending such an IP to a port with several attached edges throws unless the outport declares `fanoutRefs: true`. With that declaration each edge receives a fresh envelope carrying the same payload reference (the pattern `core/Split`-style pass-throughs adopt). Components that forwarded IPs to several edges while relying on the 1.x shared-reference fan-out either declare their payloads' true clonability or enable `fanoutRefs` on the outport.

### 3.3 Process function

- Preconditions first: `if (!input.hasData("in")) return;` and, for multi-port components, batch the check: `if (!input.hasData("in", "options")) return;`.
- **The Process API contract is: check preconditions with `has`, then activate and start processing with `get`.** Reading a port with `getData()` or `get()` while an activation is still waiting for more data is a footgun. That pending activation never re-invokes: `load` never drains and `shutdown()` hangs (verified against 2.0.0-alpha.1). `has` and `hasData` are safe while waiting. So: check everything with `has` first. Only once the firing pattern is confirmed, `get` the values and process to completion. On control ports `has()` means a data IP is present in the buffered stream, buffered brackets alone do not satisfy it. Note the distinction matters for buffer introspection too. Decide the component's mode (which branch to take) from `has`-level checks and raw buffer inspection *before* any `get`.
- **The process function fires on data IPs only.** Brackets never fire it. 1.x components that read every IP with `input.get()` and handled bracket types manually (to forward bracket structure) translate to plain data-only processes plus `forwardBrackets`. The 2.x machinery forwards brackets around the data sends automatically. Consequence: a bracket-only stream (brackets without any data packet) produces nothing on the outputs. Forwarded brackets attach to actual sends (see below). 1.x advanced APIs still exist where genuinely needed: `input.get()` for raw buffered IPs, `output.sendIP()`, the `autoOrdering` component option, and `InPort.getBuffer(scope)`.
- `getData` consumes the packet from the firing port. Reads on control ports are non-consuming.
- Streams: `hasStream` and `getStream` handle complete bracketed streams. Brackets arriving on an inport are forwarded by default to `out` and `error` (`forwardBrackets` defaults to `{ in: ["out", "error"] }`). With multiple data outports, declare `c.forwardBrackets` explicitly, listing every port that should carry the bracket structure through. Set `c.forwardBrackets = {}` for components where bracketing is meaningless (generators, sinks). A per-port empty rule (`c.forwardBrackets = { msg: [] }`) declares that framing *terminates* on that port. Brackets are consumed at arrival, never fire, never buffer, and never strand. The component reads pure data. This is the fix for per-packet readers of bracketed streams. Such readers otherwise strand the trailing closeBracket their `getData` cannot consume. The leading brackets are silently eaten by `getData`. The trailing one arrives after the last data and matches no data-read pattern. Forwarded brackets attach to actual sends. An outport listed in `forwardBrackets` that receives no send during the activation stays completely silent. For example, on an error path only the `error` port receives the brackets, and data outports get nothing (not even empty brackets).
- **`hasStream` validators are framing-aware, `has`/`hasData` validators are stateless per-IP checks.** A validator passed to `hasStream` receives the bracket payload stack accumulated up to each data IP as its second argument. A data IP inside one open bracket sees `brackets.length === 1`, and a bare data IP sees an empty stack. This lets a component decide its firing pattern from the buffer's framing without reaching into `InPort.getBuffer` internals. The check "fire when the framed token stream has completed and holds N packets" is `input.hasStream("token", (_ip, brackets) => brackets.length > 0)` plus a validator-side count of the packets the walk visited. Plain `has` and `hasData` validators must not depend on framing state. The engine's walks hand them one IP at a time, with no stack. A validator that relies on one would read garbage across the regular and IIP buffer walks. Counting side effects belong in the `hasStream` validator only. The per-walk framing state is fresh, so a count accumulated during a single port's `hasStream` walk is trustworthy. The user's validator closure is shared across walks and across the ports of a multi-port `hasStream` call. A counting validator must therefore not carry state between them. The stream is consumed only after the firing pattern is confirmed.
- Addressable ports (`addressable: true`): check availability with `input.hasData(["port", idx])` over `input.attached("port")`, and send with `new IP("data", value, { index: idx })`.
- Scopes: packets carry a `scope`, and downstream propagation is automatic. Components that mix unscoped background data into scoped flows set `scoped: false` on the inport receiving the unscoped stream. Components creating new isolation contexts (one per request or per job) assign `scope` on the `IP` they emit.

### 3.4 Async-await trap

A Promise returned from the `process` function is interpreted by NoFlo as an implicit `output.sendDone(resolvedValue)`. A rejection becomes `done(err)`. A void resolution (the process already sent its output) completes the activation without a packet. Therefore:

- Never declare `process` itself `async`.
- Pick one style per component:
  - **Promise-pure**: perform async work and return the Promise. Resolve with the output map, or with nothing (`undefined`) when the component produces no packet. A `null` resolution sends a null-payload data IP. `null` is a value, not the absence of one. The `output` parameter is then unused and can be omitted from the callback signature.
  - **Explicit**: call `output.send`, `output.sendDone`, or `output.done` yourself and return nothing from `process`. `sendDone` always sends its argument. Finish without a packet with `done()`.
  - Mixing the two styles corrupts the activation lifecycle.
- For multi-packet fan-out with backpressure (below) the explicit style with an inner async function is the pattern. Call it fire-and-forget with a `.catch((err) => output.done(err))` and do not return its Promise.

### 3.5 Errors

- Processing failures are reported on the `error` outport: `output.done(err)` after a partial send, or `output.error(err)` followed by `output.done()` when nothing was sent yet. `output.sendDone(err)` also routes an Error (or Error array) to the error port.
- Declare the `error` outport explicitly. If it is absent, a processing error is thrown into the network instead of routed.
- Wrap fallible operations (`new RegExp`, `JSON.parse`) and route the caught error. Do not let exceptions escape the process function except through the error port convention.

### 3.6 Statelessness, generators, and resources

- Processing state lives in packets, not on the component instance. No instance variables that accumulate per-activation data.
- The one exception is generator components, long-lived components that emit over time (servers, timers, stream readers). Their held resources (sockets, intervals, contexts) may be stored on the instance or in the `getComponent` closure, with these rules:
  - Key resource maps by scope where the generator is per-scope (one timer or server per scoped flow).
  - Keep the activation context open (do not call `done`) for as long as the resource lives. Deactivate it when the resource is released.
  - Register a `tearDown` (it may be `async` or return a Promise) that releases every held resource. The network calls it at shutdown. A network that cannot shut down cleanly is a migration bug.
  - Emit from event handlers with `component.outPorts.<port>.sendIP(new IP("data", data, { scope }))` rather than through a stale `output` handle from a past activation.
- Replace instance-state patterns from 1.x (`c.servers = {}`) with closure-scoped structures. They are private per instance and cannot collide across nodes.

### 3.7 Backpressure

2.x edges apply consumer-paced backpressure via high-water marks. `output.send` and `sendDone` return Promises that resolve when the receiving edges admitted the packet(s). Fire-and-forget is safe for single packets. Sending errors escalate through the socket error path.

- **Bounded by default** (work document #38 §3.3). An edge whose high-water mark is absent at every level resolves to the bounded default (`DEFAULT_HIGH_WATER_MARK`, 16). That replaces the 1.x unbounded behavior. To keep 1.x fire-and-forget semantics for a specific edge, port, or whole network, set `highWaterMark: null` explicitly at that level (edge metadata, port option, or network option). Timing shifts with the flip. Bounded edges deliver one microtask after the write call, while unbounded edges deliver synchronously inside it. Code that assumes same-tick delivery after a send must await the admission Promise (or the microtask) instead. `disconnect` events follow the same rule. On bounded edges a disconnect is emitted only after every packet written before it has been delivered. It never overtakes data, including the auto-disconnect of an unbracketed send. It therefore fires asynchronously relative to the send call. Unbounded edges keep the synchronous 1.x emission.

- For fan-out loops (splitting one input into many outputs), await admission inside an inner async function:

```js
c.process((input, output) => {
  if (!input.hasData("in")) return;
  const data = input.getData("in");
  const sendAll = async () => {
    for (const part of data.split("\n")) {
      await output.send({ out: part }); // respects the edge high-water mark
    }
    output.done();
  };
  sendAll().catch((err) => output.done(err));
});
```

- Do not return the inner Promise from `process` (see 3.4).
- `await output.send(...)` (without `done`) is also the correct way to pace output inside long-running generator bodies.

### 3.8 Dependency modernization inside components

Dependency resolution follows a strict ladder. Resolve each need at the highest-priority level that covers it:

1. **Web platform standards**. These APIs are shared by evergreen browsers and WinterTC (Web-interoperable Runtimes Community Group) server-side runtimes: `fetch`, `URL` and `URLSearchParams`, `TextEncoder` and `TextDecoder`, `structuredClone`, Web streams, `console`, `crypto.randomUUID`, `crypto.subtle.digest` (SHA-1, SHA-256, SHA-384, SHA-512), `atob` and `btoa`, `setTimeout` and `AbortSignal`. These make components multiplatform (Node, Deno, Bun, browser) at zero dependency cost
2. **`node:` standard library**. Use it for platform needs the Web standards do not cover: `node:fs`, `node:http` and `node:https` servers, `node:child_process`, `node:net`, and hashes outside the WebCrypto set (for example MD5). It is acceptable for components that are inherently server-side. A component using only level-1 plus level-2 APIs still runs on all server-side runtimes
3. **Third-party dependencies**. Use them only when neither level covers the need. Prefer small, dependency-free packages. For tiny needs (a few dozen lines), an inline implementation in the component may beat adding a dependency

Rules:

- Replace `underscore` and `lodash` with native `Array`, `Object`, and `String` methods (level 1).
- Replace `uuid` with the global `crypto.randomUUID()`. That is a Web standard, not `node:crypto` (level 1).
- Replace `btoa` and `atob` packages with the globals. For binary work use `Uint8Array` (Web standard) over `Buffer` where Web APIs are unavailable (level 1).
- Replace `request`, `node-fetch`, and `axios` with native `fetch` (level 1).
- Replace callback-style async APIs with Promise or async-await versions. Node builtins have Promises APIs (`node:fs/promises`, `node:timers/promises`) (level 2).
- **WebCrypto has no MD5**: `crypto.subtle.digest` only supports SHA-1, SHA-256, SHA-384, and SHA-512. Gravatar-style MD5 hashing needs `node:crypto` `createHash("md5")` (server-only) or an inline pure-JS implementation (multiplatform). When a service offers a SHA-256 alternative (Gravatar does), prefer it, because it is level-1 native. Record the choice and its platform implications in the migration notes.
- When choosing between Web-standard and `node:` APIs that both cover a need (for example `URL` compared with `node:url`), the Web standard wins.

## 4. Testing rules

### 4.1 fbp-spec suites (primary)

One YAML file per component at `spec/<ComponentName>.yaml` (basename matches the component name so tooling can associate tests). The runner discovers `.yaml`, `.yml`, and `.json` recursively and executes them in-process against the project's discovered components.

```yaml
topic: strings/Replace
cases:
  - name: no pattern
    assertion: should pass the string through unchanged
    inputs:
      in: abc123
    expect:
      out:
        equals: abc123
  - name: simple replacement
    assertion: should replace all occurrences
    inputs:
      pattern: abc
      replacement: xyz
      in: abc123abc
    expect:
      out:
        equals: xyz123xyz
```

- `topic` is the fully qualified component name (`libraryId/Name`).
- `inputs` maps port names to data, and `expect` maps outport names to an expectation object. One operator applies per expectation: `equals` (deep), `above`, `below`, `type` (Chai-style names: `string`, `number`, `object`, `array`, `null`, and more), `haveKeys`, `includeKeys`, `contains`, `noterror`, `path`. The `path` operator is a JSONPath selector applied to the data before the operator. Every match must satisfy it, and zero matches fails.
- **Ordering pitfall**: inputs are posted in map order, and data on a firing port triggers the component immediately. List control ports before the firing port, as in the example above. Naive ordering (firing port first) fails deterministically, because the component fires before the configuration arrives.
- **Per-step expectation semantics**: one step may emit multiple data packets on the same outport (fan-out). The expectation is then evaluated against the last data IP received on that port in that step. Asserting intermediate packets of a fan-out is not possible in fbp-spec v1. Cover it with a node:test fallback when that matters.
- **Error ports**: to assert error behavior, include `error` in `expect`. The runner then attaches a socket to the error port. The expectation evaluates against the error value (an `Error` instance. Use `path: $.message` with `contains` or `equals` to assert on the message). An error emitted to an error port that is not in `expect` goes nowhere. The case then times out on the missing `out` packet instead of failing fast. Always assert the error port when a case exercises a failure path, or cover it in node:test.
- Stateful components: give `inputs` and `expect` as arrays. They are zipped pairwise and executed in series (send step i, assert step i, proceed).

```yaml
name: Accumulate
topic: core/Accumulate
cases:
  - name: running total
    assertion: should accumulate across steps
    inputs:
      - in: 1
      - in: 2
    expect:
      - out: { equals: 1 }
      - out: { equals: 3 }
```

- Optional per-suite and per-case `timeout` (ms, default 2000) and `skip` (string reason).
- Suites may be combined multiple-per-file using `---` YAML document separators.
- Errors escalate to a case failure in two ways only. One is a socket-level error event (for example a processing error thrown with no error port attached). The other is an `expect` on the error port as described above. The runner asserts data IPs only. Positive-path behavior belongs in fbp-spec. Complex error-path and lifecycle assertions belong in node:test files.
- Quote regex-like strings with single quotes in YAML to avoid escape surprises.

Runner invocation (devDependency `@noflo/fbp-spec-runner`):

```
fbp-spec-runner [--base-dir <dir>] spec/
```

**Invocation caveat**: in current runner versions the CLI's self-detection compares `process.argv[1]` against the module's real path. It fails when Node is invoked through the npm `.bin` symlink: the run silently exits 0 having tested nothing. Until that is fixed, invoke through the resolved real path in test scripts:

```
"test:spec": "node \"$(node -p \"require.resolve('@noflo/fbp-spec-runner/src/cli.js')\")\" spec/"
```

Guard against the silent-no-op failure mode. A green run that prints no suite output has tested nothing. CI should fail on empty runner output.

### 4.2 node:test fallback

Use `node:test` files under `test/` (plain `.js`, ESM via the package `"type": "module"`) when a test needs:

- Server or generator lifecycle (start server, make a real request, shut down).
- Asserting error-port output, packet types, scopes, or bracket structure (fbp-spec v1 asserts data payloads only).
- Timing behavior or anything the suite vocabulary cannot express.

Pattern: instantiate the component directly via `getComponent()` (or through a `ComponentLoader` built on `createNodeModulesRegistry`), drive it with `noflo.internalSocket.createSocket()` sockets, and use `node:assert/strict`. Name files with the `.test.js` suffix (for example `test/Server.test.js`). Bun's runner only discovers files with `.test` or `.spec` in the filename, and `node --test` works with either naming:

```js
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as noflo from "@noflo/noflo";
import { getComponent } from "../components/Server.js";

describe("Server component", () => {
  it("emits a scoped request pair per HTTP request", async () => {
    const c = getComponent();
    const listen = noflo.internalSocket.createSocket();
    const request = noflo.internalSocket.createSocket();
    const listening = noflo.internalSocket.createSocket();
    c.inPorts.listen.attach(listen);
    c.outPorts.request.attach(request);
    c.outPorts.listening.attach(listening);

    try {
      listen.post(new noflo.IP("data", 0)); // port 0 = OS-assigned, test-safe
      const port = await new Promise((resolve, reject) => {
        listening.addEventListener("data", (event) => resolve(event.detail));
        request.addEventListener("error", (event) => reject(event.detail));
      });

      const ip = await new Promise((resolve, reject) => {
        request.addEventListener("ip", (event) => resolve(event.detail));
        request.addEventListener("error", (event) => reject(event.detail));
        fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) })
          .catch(reject);
      });
      assert.equal(ip.type, "data");
      assert.ok(typeof ip.scope === "string" && ip.scope.length > 0);
      ip.data.res.end();
    } finally {
      // Must close all servers via tearDown, also on assertion failure —
      // a leaked server keeps the test process alive forever
      await c.shutdown();
    }
  });
});
```

- Use the EventTarget API (`addEventListener`) on internal sockets. The legacy EventEmitter surface (`on`, `once`, `emit`) was removed in 2.0 (work document #8). Native listeners receive a CustomEvent whose payload is in `.detail`.
- Integration tests that build a Network pass the registry explicitly, as in `createNetwork(graph, { registry, delay: true })`. There is no baseDir-based default anymore, and the 1.x `subscribeGraph`, `componentLoader`, and `baseDir` options are gone. The Network-constructed `ComponentLoader` seeds its catalog from `registry.list()` at construction. Its `load()` checks that catalog first (with a basename alias walk) before `registry.get()`. Overriding `loader.components[name] = { getComponent: factory }` with bare names therefore remains the working seam for graph-test mocks (see `@noflo/noflo` `ComponentLoader.js` constructor and `load()`).
- A directly driven component has no Network, so there is no `process-error` surface. Capture failures through the socket's `error` EventTarget event, whose detail (`{ id, error, metadata }`) matches the Network `process-error` payload. Re-emit it on a plain `EventTarget` when assertions want that shape.
- Always clean up generator components in a `finally` (`await c.shutdown()` must resolve). Leaked servers fail CI runs nondeterministically.
- Prefer OS-assigned ports (0) over fixed ports to avoid flakiness. Have the component emit the assigned port (see 6.3).
- Bound every async wait with a timeout (`AbortSignal.timeout`, `node:assert/strict`'s `rejects` with timers, or a test-level `timeout`). A hanging test is a migration bug to fix, not to mask with long timeouts.

### 4.3 Test scripts

```json
{
  "scripts": {
    "test": "npm run types && npm run lint && npm run test:spec && npm run test:node",
    "test:spec": "node \"$(node -p \"require.resolve('@noflo/fbp-spec-runner/src/cli.js')\")\" spec/",
    "test:node": "node --test test/*.test.js"
  }
}
```

- Pass the files as an unquoted shell glob. Do not pass a directory (`node --test test/` is unreliable across Node versions). Do not quote the glob (glob arguments to the runner require newer Node than the supported floor of 22). The glob needs at least one file to exist.
- The `test:spec` invocation goes through `require.resolve` because of the runner CLI symlink caveat described in 4.1. Simplify to `fbp-spec-runner spec/` once that is fixed.
- Cross-runtime verification: libraries whose components stay on levels 1 to 2 of the dependency ladder (3.8) should run under Deno and Bun as well. Provide opt-in `test:deno` (`deno test --allow-all --no-check test/*.test.js`) and `test:bun` (`bun test test/*.test.js`) scripts outside the default `test` chain, and run them locally. Whether they join the CI matrix is a per-library decision. As of this writing the `@noflo/fbp-spec-runner` CLI runs on Node and Deno but not Bun (Bun's `node:test` shim does not support the runner's dynamic suite registration). The `node:test` fallback covers all three runtimes.
- The `test:node` leg requires at least one file in `test/` to exist. A library with no fallback tests yet should omit that leg from `test` until the first one lands.
- Do not add Mocha, Chai, Karma, or assertion libraries.

### 4.4 Convention: prefer fbp-spec, reserve node:test

**fbp-spec is always preferred over `node:test` for component behavior tests when feasible.** The YAML suites are runtime-agnostic data, exercisable through `@noflo/fbp-spec-runner`'s in-process runner. See `packages/assembly-utils/spec/assembly-utils.js` for the harness pattern. The pattern discovers the suite files and loads them with `loadSuitesFromFile`. It registers one `it()` per case against `executeTestCase`, with the discovery base directory pointing at the package root. Reserve `node:test` for what fbp-spec cannot express. That covers class and module-level APIs, error-path plumbing, and runner harnesses themselves.

## 5. Package, tooling, CI, and publishing

### 5.1 package.json

```json
{
  "name": "noflo-strings",
  "description": "...",
  "type": "module",
  "engines": { "node": ">=22" },
  "noflo": { "icon": "font" },
  "dependencies": {
    "@noflo/noflo": "^2.0.0"
  },
  "devDependencies": {
    "@noflo/fbp-spec-runner": "^2.0.0",
    "@noflo/loader-node": "^2.0.0",
    "@types/node": "^24.0.0",
    "@biomejs/biome": "^2.0.0",
    "typescript": "^5.0.0"
  },
  "scripts": {
    "lint": "npx @biomejs/biome check --use-editorconfig=true components/ spec/ test/",
    "format": "npx @biomejs/biome check --use-editorconfig=true --write components/ spec/ test/",
    "types": "tsc -p tsconfig.json",
    "test": "npm run types && npm run lint && npm run test:spec && npm run test:node",
    "test:spec": "node \"$(node -p \"require.resolve('@noflo/fbp-spec-runner/src/cli.js')\")\" spec/",
    "test:node": "node --test test/*.test.js"
  }
}
```

- `@noflo/loader-node` is a devDependency even though the library never imports it in production code. It powers the discovery smoke test in section 7 (and would otherwise rely on undefined transitive resolution).
- An `exports` map is only needed if the package has a programmatic entry point (`index.js`). Component discovery is filesystem-based and does not use it.
- Add `files` including at least `components/`, `graphs/` (if present), `spec/`, `test/` (if present), `README.md`, `CHANGELOG.md`, `LICENSE`.
- Do not commit a generated `fbp.json`.

### 5.2 Migrate dependencies to the @noflo namespace

NoFlo 2.x ecosystem packages are published under the `@noflo` npm scope. Map every NoFlo-ecosystem dependency to its namespaced equivalent and require the 2.x line:

| Legacy dependency | 2.x replacement | Role |
|---|---|---|
| `noflo` | `@noflo/noflo` | Core library (runtime dependency) |
| `fbp-graph` / `noflo-graph` | `@noflo/graph` | Native graph model, if the library manipulates graphs |
| `fbp-spec` (as runner) | `@noflo/fbp-spec-runner` | Test runner (devDependency) |
| `noflo-component-loader` and webpack loader plugins | not needed | 2.x is zero-build. Browser apps use static registry literals |
| `noflo-nodejs` (as a library dependency) | remove | It is a CLI for running graphs, not a library dependency. Tests use `@noflo/fbp-spec-runner` |
| `as-component` | `@noflo/as-component` | Function-to-component generation, if used |
| `noflo-assembly` | `@noflo/assembly` | Message-relay conventions and the Assembly Line `Component` base class, if used |
| `noflo-wrapper` | no replacement | Dev-only test helper: replicate its direct-drive Tester per section 4.2 against `@noflo/loader-node` discovery, or move the coverage to fbp-spec |

Rules:

- The core dependency is exactly `"@noflo/noflo": "^2.0.0"` in `dependencies`. A library depending on unscoped `noflo` 1.x alongside `@noflo/noflo` 2.x mixes generations and is not a valid end state.
- For any other NoFlo-related package in the dependency tree, check npm for an `@noflo`-scoped 2.x version before keeping the legacy one. If none exists, either inline the small amount of needed functionality or stop and ask the user.
- Component imports use the named surface of `@noflo/noflo`: `Component`, `InPort`, `OutPort`, `IP`, `InPorts`, `OutPorts`, `ComponentLoader`, `internalSocket`, `createNetwork`, `asPromise`.

### 5.3 Lint, format, types

- `.editorconfig` at root:

```
root = true

[*]
end_of_line = lf
insert_final_newline = true
charset = utf-8
indent_style = space
indent_size = 2
trim_trailing_whitespace = true
```

- Biome replaces ESLint, JSHint, and coffeelint. Run it through the `lint` and `format` scripts above.
- TypeScript checking without conversion, enforced by the `types` script:

```json
{
  "compilerOptions": {
    "allowJs": true,
    "checkJs": true,
    "noEmit": true,
    "strict": true,
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "target": "ES2022",
    "skipLibCheck": true
  },
  "include": ["components/", "test/"]
}
```

- Add JSDoc types to exported functions and component typedefs. Run the formatter and the type check after every source change.
- The check resolves types through the dependencies' declarations. When `@noflo/noflo` comes from a workspace checkout rather than npm, run that checkout's `npm run types` first. Otherwise every symbol imported from it (and every callback parameter typed through it) reports TS7016 or TS7006, see the pitfalls section. Do not weaken `strict` or `checkJs` to silence that cascade.

### 5.4 CI

- Delete legacy automation (`.travis.yml`, `appveyor.yml`, old CircleCI config, `.github/dependabot.yml`).
- **Deactivate the external CI services themselves**: deleting `.travis.yml` or `appveyor.yml` does not remove the project from Travis CI or AppVeyor. Those services keep building on push and fail (emailing maintainers) once the config file is gone. After each library migration, disable or remove the corresponding project in the service's settings. This is a maintainer account action, not a repository change. Track it per library (the config file's presence in the old HEAD is the indicator that a service integration exists).
- `.github/workflows/test.yml`: checkout + `setup-node`, run `npm ci` and `npm test` on the supported Node lines (22.x, 24.x).
- Keep workflows minimal. No release steps belong in the test workflow.

### 5.5 Publishing (OIDC)

Publishing uses npm trusted publishing with OpenID Connect. There is no `NPM_TOKEN` secret and no legacy `.npmrc` auth tokens. `.github/workflows/publish.yml`:

```yaml
name: Publish to npm

on:
  push:
    tags:
      - "v*"

permissions:
  id-token: write  # Required for OIDC trusted publishing
  contents: read

concurrency:
  group: npm-publish-${{ github.ref }}
  cancel-in-progress: false

jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6

      - name: Set up Node.js
        uses: actions/setup-node@v4
        with:
          node-version: "24.x"
          cache: npm
          registry-url: https://registry.npmjs.org

      - run: npm ci

      - name: Verify the tag matches the package version
        run: |
          set -euo pipefail
          TAG="${GITHUB_REF_NAME#v}"
          VERSION=$(node -p "require('./package.json').version")
          if [ "$TAG" != "$VERSION" ]; then
            echo "::error::Tag 'v$TAG' does not match package version '$VERSION'"
            exit 1
          fi

      - name: Test
        run: npm test

      - name: Publish
        run: |
          NAME=$(node -p "require('./package.json').name")
          VERSION=$(node -p "require('./package.json').version")
          # Skip versions already on the registry (the first publish of each
          # package is done manually before its tag exists)
          if npm view "$NAME@$VERSION" version >/dev/null 2>&1; then
            echo "Version $NAME@$VERSION already published, skipping"
            exit 0
          fi
          # npm requires an explicit tag for prerelease versions
          case "$VERSION" in
            *-*) npm publish --tag next ;;
            *) npm publish ;;
          esac
```

- The package must be configured for trusted publishing on npmjs.com (package settings → publishing access → GitHub Actions). Note this in the PR description if it has not been done.
- Never reintroduce secret-token publishing.
- Publishes a component manifest (`noflo.json`, generated by `@noflo/manifest generate`) covering every `components/` and `graphs/` entry, with signatures. The generation step runs in the publish workflow before `npm publish`, and `noflo.json` is in the package's `files` list. Verification: the published package contains a manifest covering every component and graph, with signatures.
- Ships the package's own schema artifacts in a `schemas/` directory (work document #37 §4). The directory holds one JSON Schema 2020-12 document per `ns/name` id, with `$id` set to the bare id, alongside `components/` and `graphs/` in the package `files` list. The manifest generation enforces the publish gate. Every schema reference in a port signature must resolve within the closure (own `schemas/` or a declared dependency's manifest). Reserved namespaces (`std`, `ui`, `runtime`, `noflo`, `assembly`) are rejected outside their owners. Cross-document reference cycles and closed interfaces fail loudly. A schema revision that no longer accepts the prior revision's `examples` fails publish (additive-only under one id, and breaking changes mint a new id). Inline port schemas hoist into content-addressed `schemas/<digest>.json` entries automatically. Add `schemas/` to the package `files` list so the hoisted documents ship. Model structure only (fields, types, staging completeness, envelope shape). Business rules stay in component code. Verification: `noflo-manifest generate` succeeds and the published package contains the `schemas/` directory. Doctrine and worked reference: `documents/port-schemas.md` and the car-factory example in `@noflo/assembly` (`packages/assembly/example/`).
- Releases are cut with the maintainer's `release-npm` tool. The tool stamps version and changelog `[Unreleased]`, makes one `Release v<version>` commit, tags, and pushes. npm publishing is not part of the tool. The first publish of each `@noflo/*` package is manual (OIDC trusted publishing cannot create packages). Later versions publish from the `v*` tag, and the workflow skips versions already on the registry. Prerelease versions publish under the `next` dist-tag (npm requires an explicit tag for prereleases). Deprecating the legacy `noflo-*` names is deferred until 2.x stable.
- JSR publishing for libraries (a `jsr.json` plus the doc-coverage gate, mirroring the core monorepo's JSR steps) is planned but not yet part of the per-repo template.

### 5.6 License and changelog

- License: existing component libraries keep their original license unchanged (product decision 2026-10-08, so for example MIT stays MIT regardless of contributor count). EUPL-1.2 relicensing applies only to genuinely new libraries, when single-author. When in doubt, ask the user.
- `CHANGELOG.md` in Keep a Changelog format with an `Unreleased` segment describing the migration (2.x compatibility, ESM, test runner switch, dependency changes, license change if any). If the README had a hand-rolled changes section, move it into the changelog.
- README: rewrite examples for ESM and `@noflo/noflo`, drop badges, drop stale claims. Flag (do not silently fix) content that needs product decisions.

## 6. Worked examples

### 6.1 Simple Process API component: `strings/Replace`

Before (1.x, CJS, manual default handling, dead branch on falsy data):

```js
const noflo = require('noflo');

exports.getComponent = function () {
  const c = new noflo.Component();
  c.description = 'Given a fixed pattern and its replacement, replace all occurrences in the incoming template.';

  c.inPorts.add('in', {
    datatype: 'string',
    description: 'String to replace pattern in',
  });
  c.inPorts.add('pattern', {
    datatype: 'string',
    description: 'Pattern to replace',
    control: true,
  });
  c.inPorts.add('replacement', {
    datatype: 'string',
    description: 'Replacement for the pattern',
    control: true,
  });
  c.outPorts.add('out',
    { datatype: 'string' });

  return c.process((input, output) => {
    let pattern;
    if (!input.has('in')) { return; }

    if (input.has('pattern')) {
      pattern = new RegExp(input.getData('pattern'), 'g');
    }
    let replacement = '';
    if (input.has('replacement')) {
      replacement = input.getData('replacement').replace('\\\\n', '\n');
    }

    const data = input.getData('in');
    if (!data) { return; }
    if (!pattern) {
      output.sendDone({ out: data });
      return;
    }
    output.sendDone({ out: `${data}`.replace(pattern, replacement) });
  });
};
```

After (2.x, ESM, declared defaults, error routing, no dead branch, and empty strings are valid data):

```js
import { Component } from "@noflo/noflo";

/**
 * Replaces all occurrences of a pattern in the incoming string.
 * @returns {import("@noflo/noflo").Component} The configured component
 */
export function getComponent() {
  const c = new Component({
    description: "Given a fixed pattern and its replacement, replace all occurrences in the incoming string",
    inPorts: {
      in: {
        datatype: "string",
        description: "String to replace pattern in",
      },
      pattern: {
        datatype: "string",
        description: "Regular expression pattern to replace",
        control: true,
      },
      replacement: {
        datatype: "string",
        description: "Replacement for the pattern",
        control: true,
        default: "",
      },
    },
    outPorts: {
      out: {
        datatype: "string",
      },
      error: {
        datatype: "object",
        description: "Invalid regular expression errors",
      },
    },
  });

  c.process((input, output) => {
    if (!input.hasData("in")) {
      return;
    }
    const data = input.getData("in");
    if (!input.hasData("pattern")) {
      // No pattern received: pass through unchanged
      output.sendDone({ out: data });
      return;
    }
    const replacement = input.hasData("replacement")
      ? input.getData("replacement")
      : "";
    let regex;
    try {
      regex = new RegExp(input.getData("pattern"), "g");
    } catch (err) {
      output.done(err instanceof Error ? err : new Error(String(err)));
      return;
    }
    output.sendDone({ out: data.replace(regex, replacement) });
  });

  return c;
}
```

### 6.2 Fan-out component with backpressure: `strings/SplitStr`

The 1.x version sends each part with `output.send` in a `forEach` and never observes admission. The 2.x version awaits each send (see 3.7):

```js
import { Component } from "@noflo/noflo";

/**
 * Splits the incoming string on a delimiter, emitting one packet per part.
 * @returns {import("@noflo/noflo").Component} The configured component
 */
export function getComponent() {
  const c = new Component({
    description: "Split a string into multiple packets using a delimiter",
    inPorts: {
      in: {
        datatype: "string",
        description: "String to split",
      },
      delimiter: {
        datatype: "string",
        description: "Delimiter used to split; /re/ form is treated as a regular expression",
        control: true,
        default: "\n",
      },
    },
    outPorts: {
      out: {
        datatype: "string",
        description: "One packet per split part",
      },
    },
  });

  c.process((input, output) => {
    if (!input.hasData("in")) {
      return;
    }
    const data = input.getData("in");
    const delimiter = input.hasData("delimiter")
      ? input.getData("delimiter")
      : "\n";
    let splitter = delimiter;
    if (delimiter.length > 1 && delimiter.startsWith("/") && delimiter.endsWith("/")) {
      splitter = new RegExp(delimiter.slice(1, -1));
    }
    const sendAll = async () => {
      for (const part of data.split(splitter)) {
        await output.send({ out: part }); // backpressure-aware
      }
      output.done();
    };
    sendAll().catch((err) => output.done(err));
  });

  return c;
}
```

### 6.3 Generator component: `webserver/Server`

Before: CoffeeScript, `connect`-era callback APIs, servers stored on the component instance, no `tearDown` return-Promise form, manual `uuid` dependency. After: native `node:http`, closure-scoped resource map, scoped request IPs, async `tearDown`, error routing. This is the reference shape for any component that holds long-lived resources:

```js
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { Component, IP } from "@noflo/noflo";

/**
 * Starts an HTTP server per received port number, emitting one scoped
 * request/resolution pair per incoming HTTP request.
 * @returns {import("@noflo/noflo").Component} The configured component
 */
export function getComponent() {
  const c = new Component({
    description: "This component receives a port, starts an HTTP server on it, and sends out a request/response pair for each HTTP request it receives",
    icon: "globe",
    inPorts: {
      listen: {
        datatype: "int",
        description: "Port to listen on; triggers server startup",
      },
      close: {
        datatype: "int",
        description: "Port to shut down a listening server; triggers shutdown",
      },
    },
    outPorts: {
      request: {
        datatype: "object",
        description: "req/res pair for each HTTP request, one scope per request",
      },
      listening: {
        datatype: "int",
        description: "Assigned port number once the server is listening",
      },
      error: {
        datatype: "object",
      },
    },
  });

  /** @type {Map<number, { server: import("node:http").Server, context: { deactivated?: boolean, deactivate(): void } }>} */
  const servers = new Map();

  /**
   * @param {number} port
   * @returns {Promise<void>}
   */
  const closeServer = (port) =>
    new Promise((resolve, reject) => {
      const entry = servers.get(port);
      if (!entry) {
        resolve();
        return;
      }
      entry.server.close((err) => {
        servers.delete(port);
        // End the activation that started this server
        if (entry.context && !entry.context.deactivated) {
          entry.context.deactivate();
        }
        if (err) reject(err);
        else resolve();
      });
      // Don't let keep-alive connections stall shutdown
      entry.server.closeAllConnections();
    });

  c.tearDown = async () => {
    await Promise.all([...servers.keys()].map((port) => closeServer(port)));
  };

  c.process((input, output, context) => {
    if (input.hasData("close")) {
      const port = input.getData("close");
      closeServer(port)
        .then(() => output.done())
        .catch((err) => output.done(err));
      return;
    }
    if (!input.hasData("listen")) {
      return;
    }
    const port = input.getData("listen");
    if (servers.has(port)) {
      // Already listening on this port
      output.done();
      return;
    }
    const server = createServer();
    let failed = false;
    server.on("error", (err) => {
      failed = true;
      servers.delete(port);
      output.done(err instanceof Error ? err : new Error(String(err)));
    });
    server.listen(port, () => {
      if (failed) return;
      servers.set(port, { server, context });
      // Emit the assigned port, so port 0 (OS-assigned) is usable
      const address = /** @type {import("node:net").AddressInfo} */ (
        server.address()
      );
      output.send({ listening: address.port });
      // Keep this activation open for the lifetime of the server;
      // closeServer deactivates it when the server closes
      server.on("request", (req, res) => {
        c.outPorts.request.sendIP(
          new IP("data", { req, res, port }, { scope: randomUUID() }),
        );
      });
    });
  });

  return c;
}
```

Its lifecycle test belongs in `test/Server.js` per section 4.2.

### 6.4 Converting a Mocha and Chai spec to fbp-spec

The 1.x `spec/Replace.js` style (component loader, `internalSocket` wiring, packet arrays shifted in `data` handlers, `disconnect` as completion signal) translates to the declarative suite in 4.1. Preserve every asserted scenario as a case. A scenario that cannot be expressed (for example asserting that nothing was sent) has two options. It either becomes a `node:test` case or is recorded as intentionally dropped coverage in the migration notes.

## 7. Final verification checklist

Run all of these. The migration is done when every line holds:

- [ ] `npm ci && npm test` passes from a clean checkout (types, lint, fbp-spec suites, node:test).
- [ ] No `.coffee`, no Grunt, Gulp, webpack, or karma configs, no `coffeescript`, `mocha`, `chai`, `underscore`, `uuid`, or `request` in the tree.
- [ ] `grep -r "require(" components/` finds nothing. All component files are ESM `.js`.
- [ ] No component uses the `.mjs` extension. `components/` and `graphs/` are the only source locations.
- [ ] Every component: named `getComponent` export, all ports typed, error outport where failures are possible, no instance processing state, no top-level side effects.
- [ ] Every component has at least one fbp-spec case. Server and generator behavior plus error-path behavior are covered in `test/`.
- [ ] Dependency on `@noflo/noflo` ^2.0.0. devDependencies include `@noflo/fbp-spec-runner` and `@noflo/loader-node`. No unscoped `noflo` 1.x anywhere. No `noflo-nodejs` as a library dependency.
- [ ] A quick smoke: `node -e "import('@noflo/loader-node').then(async (m) => { const r = await m.createNodeModulesRegistry(process.cwd()); await r.discover(); console.log(Object.keys(r.components)); })"` lists every expected component name.
- [ ] `package.json`: `type: module`, engines >= 22, scripts, files, license per 5.6. `CHANGELOG.md` Unreleased updated. README current.
- [ ] CI: `test.yml` on Node 22 and 24. `publish.yml` uses OIDC trusted publishing. No legacy CI files or auth tokens remain. Travis and AppVeyor projects deactivated in their service settings.
- [ ] Published package contains a component manifest (`noflo.json`) covering every component and graph, with signatures (see 5.5).
- [ ] Package ships its `schemas/` directory and the publish gate passes: every port schema reference resolves within the closure (see 5.5, 3.2).
- [ ] Fixture and data files are not lint targets: Biome parses everything matched by the lint globs, including for example HTML fixtures under `spec/fixtures/`. Narrow the `lint` and `format` globs (for example `'spec/**/*.yaml'`) or exclude fixture paths.
- [ ] Changes left uncommitted for review, with a summary of semantic changes and any dropped coverage called out explicitly.

## 8. Pitfall quick reference

- **Parallel positional streams must frame the stream whose completion matters.** Two bare streams paired positionally (a token stream and a value stream, say) cannot be made order-independent. Connections deliver independently, so the interleave is arbitrary. A bare packet is a complete single-packet stream on its own. Whether more tokens are coming is unknowable from it. A component that renders when `valueCount >= tokenCount` renders an intermediate state as the final one under one interleave and the full state under another. The fix is a bracket frame around the completion-critical stream. Gate on `hasStream` with a framing-aware validator (see 3.3). Pair after the frame closes. Let a later arrival on the other connection re-fire the incomplete render. Real case: `strings/TemplateReplace`'s stream mode paired bare tokens and strings and rendered mid-stream under the bounded-edge interleave. The token stream is now a framed stream, and the render is a function of the buffered state alone.
- **The Process API contract is: check preconditions with `has`, then activate and start processing with `get`.** Reading a port with `getData` or `get` while the activation is still waiting for more data means that pending activation never re-invokes: `load` never drains and `shutdown()` hangs. `has` and `hasData` are safe while waiting. Decide any branching (for example which processing mode to use) from `has`-level checks and raw buffer inspection before the first `get` (see 3.3).
- **The has-first rule covers every port the activation will consume, not just the firing ports.** A collector waiting for complete streams on several ports must has-check every one of them before consuming the message with `getData`. The check includes per-connection `hasStream(["data", idx])` completeness. An activation that consumes the message while a data leg is still incomplete and early-returns without `done()` stays activated. A synchronous handler that activated and returned is not auto-deactivated. The late-arriving stream data cannot re-fire the process while `load > 0`. The message is lost to the waiting activation, and the network hangs at shutdown. Real case: `assembly-utils/CollectFields` fired on `msg` arrival, found the inner output streams incomplete, and returned. The wrapper subgraph's `load` stuck at 1, `network.end` never fired, and `network.stop()` hung in `shutdown()` waiting for the load to drain.
- **Decline before any read. A read-then-decline process function leaks its activation.** Reading one input (including a non-consuming control-port `getStream`) activates the context. Declining afterwards on another input's absence leaves `load` stuck at 1 forever, the component never closes down, and the network hangs. Order decline-first: `has` and `hasStream` (with validator functions for buffer inspection) decide the firing pattern before the first `get`.
- **Fire-and-forget async work strands packets in an ended network.** A `void` process function that kicks off asynchronous sends without returning the promise lets the network close while the work is in flight. Return the promise. The activation holds until the sends complete (see 3.3).
- **Scoped messages strand behind their scope in collector-style components**: a scopeless activation cannot see scoped buffers. Collector inputs declare `scoped: false`. Outputs re-scope explicitly (see 3.3).
- **`core/Merge` is an all-inputs barrier**: it fires only when every attached input has data. An upstream leg that errors (a `ReadDir` on a missing directory) delivers nothing. The Merge then blocks forever with the other edge's marker stranded behind it. Fan into the consuming port directly, or put the marker on its own edge that bypasses the leg's loaders. A loader reading the marker as a path fails and drops it.
- **Error ports deliver data-typed IPs with the `Error` as payload**: `ProcessOutput` wraps a non-IP error in `new IP("data", error)`. Completion gates and markers checking an error leg test `ip.data instanceof Error`, not `ip.type === "error"`.
- **Collectors must has-check every port they will consume, including per-connection stream completeness, before the first `get`.** Firing on `hasData("msg")` alone opens an activation that then waits for `hasStream(["data", idx])` legs. The early return without `done()` leaves the activation open. Late arrivals cannot re-fire while `load > 0`, and the network never shuts down. Has-check all data connections (or the error leg) before consuming the message (see 3.3). Diagnose with the Flowtrace activation walk: an `ACTIVATION_BEGIN` with no matching `ACTIVATION_END` on the collector node is the tell.
- **`.mjs` is not discovered** by `fbp-manifest`. Use `.js` with `"type": "module"`.
- **Leftover `.coffee` files in `components/` are fatal, not just dead weight**: 2.x discovery eagerly imports every discovered file with the native ESM loader. An uncompiled CoffeeScript file crashes registry construction with `ERR_UNKNOWN_FILE_EXTENSION`. Delete each converted `.coffee` file in the same pass as the `.js` replacement. This includes components being dropped entirely (a deleted component's `.coffee` must still go).
- **Component name ≠ export name**: discovery uses the file basename. A `@name Foo` comment overrides. Do not rely on it.
- **`process` must not be `async`**, and it must not both return a Promise and call `send` or `done`. The Promise resolution becomes an implicit `sendDone`.
- **Fan-out loops that ignore `await`** can overflow an edge's high-water mark silently. Await `output.send` in the loop.
- **`if (!data) return;` style dead branches** from 1.x leave activations unresolved and swallow empty strings. Empty string is valid data, so send it.
- **Input order in fbp-spec `inputs` matters**: post control ports before firing ports, or the component fires with configuration missing.
- **Control ports do not trigger firing**: a `required` control port does not make the component wait for it at runtime. Order IIPs and data correctly or handle absence explicitly. Control ports buffer the latest stream. Bracketed configuration streams can be read with `getStream`, but a newer incoming stream discards the buffered one.
- **Error outports are not optional** for fallible components: without one, `output.done(err)` throws into the network instead of routing.
- **Instance state on 1.x components** (`c.servers = {}`): move it into the `getComponent` closure. Add `tearDown` cleanup and keep activations open only while the resource lives.
- **Eager discovery imports**: side effects at component module top level run for every component of every dependency at registry construction. Keep component modules pure.
- **Fan-out expectations assert the last packet**: the runner records the most recent data IP per port per step. Intermediate packets of a fan-out cannot be asserted in fbp-spec v1.
- **Error ports must be in `expect` to be observed.** An error IP sent to an unasserted error port vanishes. The case times out instead of failing fast. Assert with `path: $.message` and `contains`.
- **Forwarded brackets attach to actual sends, not to ports**: a data outport listed in `forwardBrackets` that receives no send during an activation stays completely silent. On an error path, only the `error` port gets the brackets, and data outports receive nothing, not even empty brackets (see 3.3). Do not expect `forwardBrackets` ports to mirror brackets unconditionally.
- **IPs of one activation arrive on an edge as a single synchronous burst. An activation can also complete synchronously inside the post that completes its preconditions.** When driving sockets directly in tests, attach all waiters and collectors *before* sending any IPs. Wait for the terminating event (for example the closing bracket), and then assert on the collected sequence. Listeners attached after the sends, even synchronously after, miss packets.
- **fbp-spec-runner CLI silently no-ops when invoked via the npm bin symlink** (its direct-invocation check compares the symlink path against the module real path). Invoke through `require.resolve` (see 4.1) until fixed. Treat silent zero-output runs as failures.
- **`node --test` arguments**: pass files via an unquoted shell glob (`node --test test/*.test.js`). The directory form fails on current Node, and quoted globs need newer Node than the supported floor.
- **Keep-alive connections stall `server.close()`**: a `node:http` server with open keep-alive sockets never fires its close callback. Call `closeAllConnections()` when shutting a server down, and deactivate the activation that started it (see 6.3). Otherwise `shutdown()` hangs.
- **Port 0 (OS-assigned) tests need the assigned port echoed back**: have server components emit `server.address().port`, not the requested port.
- **Type checking against a workspace checkout of `@noflo/noflo`**: declarations are build artifacts (`lib/NoFlo.d.ts`). npm-installed packages ship them. Checkouts need their `npm run types` run first. Flag TS7016 on `@noflo/noflo` as an environment issue. Do not disable `checkJs` to work around it.
- **WebCrypto has no MD5**: hashing needs outside the SHA-1 and SHA-2 families require `node:crypto` (server-only) or an inline pure-JS implementation (multiplatform). Prefer a SHA-256 service alternative where one exists (see 3.8).
- **Legacy `@runtime noflo-nodejs` comments** in component sources are unnecessary in 2.x. Drop them during conversion (discovery defaults to the `noflo` runtime).
- **Do not commit `fbp.json`**. It is a generated consumer-side cache.
- **Decline before any get. A context opened by a read must complete.** Every `get`, `getData`, and `getStream` activates the processing context, including a non-consuming control-port read. A process function that reads one input to decide its firing pattern and then declines on another input's absence leaks that context permanently. `load` never drains, the component never closes down, and the network cannot end. Order the process function decline-first. Every firing-pattern decision, including buffer inspection through `has` with a validator function, happens before the first `get`. Every code path past the gates reads and runs to completion. The register-then-render shape (read standing configuration, then gate on the render's other inputs) is the natural trap: gate first, read second. The engine diagnoses the violation shape. A synchronous return that opened the context but consumed nothing and sent nothing logs a debug-level warning naming the component. The legal deferred-completion shapes (consuming data or sending before the synchronous return) keep the activation open and are unaffected.
- **Asynchronous work holds the activation: return the promise.** A process function that runs asynchronous work (file reads, network calls, directory walks) and sends outside the synchronous return must return the work's promise. The activation then stays open until the in-activation sends complete. A `void` return with fire-and-forget async work lets the network observe quiescence while packets are still in flight. Under drain-based closing the work lands in an already-ended network, silently dropping output (work document #45). The §3.4 rules cover the promise semantics. Under drain-based closing the hold is load-bearing, not stylistic. The engine enforces the boundary. A data send on a deactivated context is a process error naming the component, not a silent delivery. Error escalations are exempt: the engine's own catch path reports failures after the activation closed.
- **A collector-style component whose inputs carry per-message scopes must not read its queue through a scoped port.** A scopeless activation (a configuration or template re-fire) cannot see scoped buffers, so messages arriving under per-message scopes strand behind their scope forever. Collector-style inputs are queues drained head-first across arrivals. They declare `scoped: false` and hold their queue in component state, re-scoping their outputs explicitly where downstream correlation needs it. Single-message components keep the default scoping and pair per scope.
- **`core/Merge` is an all-inputs barrier, not a fan-in mux**: it fires only when every attached input port has a data IP. An upstream leg that errors instead of delivering never puts data on its edge. Examples are a `ReadDir` on a missing directory or a loader whose source is absent. The Merge then blocks forever with the other edge's packet stranded behind it. Fan into the consuming port directly (multiple edges into one inport is legal NoFlo), or ensure every leg always delivers something. Do not place a Merge where a leg can legitimately go silent.
- **An erroring upstream leg delivers nothing on its data edge.** The error surfaces on the component's `error` port, not as a data packet downstream. Any marker or completion signal meant to travel with the leg's data must have its own path that bypasses the leg's loaders. Wiring a marker through a loader that reads its payload as a path fails the read and drops the marker on an unwired `fail` port.
- **Duplicate identical edges in a `.fbp` graph are fatal, not deduplicated**: 1.x loading silently dropped the duplicate. 2.x `GraphModel.addEdge` throws (`Edge "eN" already connects A:out to B:in`). Registry discovery imports `graphs/` eagerly as pre-parsed components. One duplicate edge therefore fails the whole application's `discover()` (evidence: `@noflo/graph` `GraphModel.js` `addEdge` and `edgeKey`. Observed in an application migration where a doubly-added `ReplyDispatcher SMTP -> IN ErrorLogger` edge blocked discovery).
- **1.x tests that settle on socket `disconnect` after a `sendDone` hang**: per-burst auto-disconnect is removed. `sendDone` no longer disconnects the outport edge, so the `disconnect` event never fires and the test times out. Settle on the first data IP (`addEventListener("ip")` filtered to `type === "data"`), reserving `disconnect` for explicit sender-side `disconnect()` calls (evidence: `@noflo/noflo` `InternalSocket.js` disconnect semantics).
- **Graph entities are frozen and accessors are methods**: `graph.nodes`, `graph.edges`, and `graph.initializers` became `nodes()`, `edges()`, and `iips()`. IIP data lives at `iip.from.data` with `iip.to.node` and `iip.to.port`, and node ids are `entity_id`, not `id`. In-place mutation (`iip.data = …`) fails silently in sloppy mode and throws in strict ESM. Replace the entity instead (`removeIIP` and `addIIP` reusing the same `entity_id`) (evidence: `@noflo/graph` `GraphModel.js` `#freezeIip`, `iips()`, `removeIIP`).
- **1.x programmatic graph-builder signatures are gone**: `addNode(id, component)`, `addEdge(from, fromPort, to, toPort)`, `addEdgeIndex(from, fromPort, index, to, toPort, meta)`, and `addInitial(value, node, port)` become definition objects. The new forms are `addNode({ entity_id, component })`, `addEdge({ from: { node, port, index? }, to: { node, port } })`, and `addIIP({ to: { node, port }, data })` (evidence: `GraphModel.js` `addNode`, `addEdge`, `addIIP`).
- **`require(esm)` turns guarded UMD fixtures into empty namespaces**: once the package is `"type": "module"`, `createRequire()` of a `.js` file guarded by `typeof module !== "undefined"` loads it as ESM. This applies to browser and UMD sources. The guard fails, and the result exports nothing. Load such sources in a `node:vm` sandbox with a fake `module.exports`, or ship them as `.cjs`.
- **CJS-host entry points can stay ESM, minus top-level await**: require-of-ESM (Node 20.19 and later, including 22) exposes named exports and `mod.default`. Hosts doing `mod.default ?? mod` (for example Signal K's `importOrRequire`) therefore load an ESM default-export constructor unchanged. The entry module must avoid top-level await (`ERR_REQUIRE_ASYNC_MODULE`).
