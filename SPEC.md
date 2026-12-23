NoFlo Specification
===================

## Objective

NoFlo is a JavaScript implementation of the Flow-Based Programming paradigm for both browsers and server-based JavaScript engines (Node.js and others). NoFlo is meant to be usable as a library that can define and run a full program. It can also be used for a smaller part of an existing system.

Flow-Based Programming as implemented in NoFlo is a general purpose programming paradigm.

In Carkci's Dataflow book terms, NoFlo can be described as:

* Asynchronous activations
* Dynamic program structure
* Pushed data
* Immutable data is encouraged
* Nodes may be stateful or functional
* Multiple inputs and outputs
* Cycles allowed
* Recursion is not supported
* Uses per-node firing patterns
* Arc capacity: multiple tokens (IPs) can exist on an arc at any one time
* Arcs may join and split
* Multi-rate token production and consumption is allowed

The library is meant to be a durable piece of software that can be run and maintained for years or decades to come. Because of this, reliance on the standard web stack and minimization of technology dependencies outside of that is crucial.

## Tech stack

- Standard JavaScript following the EcmaScript specification as supported in evergreen browsers and Node.js. Limiting dependencies to WinterTC _Minimum common web API_ is preferred
- JsDoc annotations are used to document all library functions and to define TypeScript type safety
- TypeScript compiler is used to verify type safety and to extract type definitions to their own files
- Testing is done using Node.js native test runner and assertion functionality
- Linting and formatting is done using Biome (default settings)

In NoFlo 1.x series:
- Dataflow and network lifecycle events are implemented using Node.js EventEmitter
- Library is published as both CommonJS and ES Modules
- Library methods support callback arguments and return Promises when this is not supplied
- Component loading and registration is done inside the NoFlo library
- Components may be written using CommonJS or ES Modules
- In addition to JavaScript, components can be written in CoffeeScript or TypeScript

NoFlo 2.x series goals:
- Dataflow is implemented using Web Streams API, adding backpressure support
- Lifecycle events are implemented using eventTarget API
- Library is published only as ES Modules
- Library methods use Promises, not callbacks
- Component loading and registration is done by the application calling NoFlo library
- Components must be written using ES Modules
- In addition to JavaScript, components can be written in TypeScript

## Commands

- Type check: `npm run types --workspaces` (extract TypeScript definitions from source code and verify type safety), with `npm run check:types` guarding against uncommitted declaration drift
- Test: `npm test` (run unit tests)
- Lint: `npm run lint` (check code for lint and formatting errors)

## Project structure

NoFlo is developed as a monorepo managed with npm workspaces. The commands above are run from the repository root and apply to all workspace packages. New workspace packages are published under the `@noflo` npm and JSR namespace. The NoFlo core package remains MIT licensed. New packages are licensed under EUPL-1.2.

- `packages/noflo/`: the NoFlo npm package
  - `src/`: library source code
  - `spec/`: unit and integration tests
  - `examples/`: example graphs and components
- `scripts/`: monorepo release and tooling scripts (version bumping, changelog compilation, JSR publishing helpers)
- `documents/`: living architecture documentation in Markdown format (component loading, port schemas, flowtrace, the component-library migration protocol)
- `packages/assembly/docs/`: the Assembly Line design-pattern documentation

Technical work is planned using work documents (in Markdown) that are managed [using rngit](https://reticulum.network/manual/git.html#work-documents) in `rns://3ea5aad068a337670f5bb8073226adb4/public/noflo`.

## Boundaries

- ✅ **Always**: create a branch for any major change set, run tests after every change set
- ✅ **Always:** Defer deep implementation mechanics (for example internal stream queue management, backpressure hand-offs, and exact loader interfaces) to dedicated Work Documents managed in `rngit`. The `SPEC.md` defines the architectural contract. Work Documents dictate the execution.
- ⚠️ **Ask first**: changes to public API, adding dependencies, modify CI config
- 🚫 **Never**: AI agents may not make commits on their own
