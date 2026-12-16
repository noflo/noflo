# The published manifest recfile: `fbp-manifest.rec`

The canonical published form of a component manifest (work document #60), amending the publish-time manifest model of work document #25 on the serialization axis only. The manifest is a Volvelle Recfile per `../volvelle/docs/file_formats.md` §4.2 — the same file format stack that carries fbp-spec datasheets (work document #58) — replacing `noflo.json` as the artifact that ships, gets committed, gets diffed in review, and gets read by on-device tooling. `noflo.json` is legacy and read-only: no tooling emits it, and consumers keep reading existing JSON bytes from trees that have not regenerated.

## File layout

One file per package, named `fbp-manifest.rec` at the package root, descriptor `%rec: FbpManifest`. UTF-8 without BOM, LF line endings, trailing newline. `#` prefix lines are comments; blank lines separate records; field keys match `[A-Za-z][A-Za-z0-9_-]*` and values extend to end of line with no continuations — every value is single-line.

The first record is the library record: `Format` (`noflo-manifest`), `Version` (`1`), `Id` (the library namespace; omitted when empty, as for the core `noflo` package), `Npm`, `Description`, `Icon`, `Jsr`, `Source`, `Revision`, `Loader`. After it, one record per map entry and component, each opened by its opener field:

- `Namespace: <id>` records carry the namespaces map — one per providing package for a referenced library namespace, with `Npm:`.
- `Schema: <id>` records carry the named schemas table: `Digest:` (64-character lowercase hex SHA-256 over the published body), `Path:` (in-package body path), `Implements:` (the computed interface-closure ids, `; `-separated, omitted when absent), `Examples:` (the revision-acceptance backstop data, one-line JSON array, omitted when absent).
- `AnonymousSchema: <digest>` records carry hoisted inline schemas, keyed by content digest, with `Path:`.
- `ForeignSchema: <id>` records carry foreign schema references: `Digest:` and `ProvidedBy:` (omitted when null; the field is read as null when absent).
- `Component: <name>` records carry every component and graph entry: `Path:`, `Type:` (`elementary | subgraph | stub` — the one declared kind vocabulary shared with the wire and the signature sidecars), `Description:`, `Icon:`, `Spec:`, `Assembly:`, `Platforms:` (`; `-separated), `References:` (subgraphs only; `[]` when the graph wires nothing), and one `In-<Port>:` / `Out-<Port>:` field per signature port.

Unknown fields and unknown record types are ignored on read (additive evolution); known structural mistakes — duplicate fields, duplicate records, missing required fields, values outside a field's vocabulary — fail loudly with `source:line:` prefixes.

## Values

The value grammar is the #58 fbp-spec datasheet profile: a value is JSON when it parses as JSON, else a bareword string; `NaN`, `Infinity` and `-Infinity` are explicit literals; JSON-shaped values (starting with `{`, `[` or `"`) must parse as JSON — a malformed payload is a parse error naming the JSON fault, never a silent string. List-valued fields use `; ` as the statement separator (recfile values are single-line); a `; `-joined bareword list and a JSON array are both read, and the canonical serialization emits the bareword form whenever every entry survives the round-trip as the identical string.

Scalar string fields serialize as barewords when unambiguous and as JSON strings otherwise — a description that reads as JSON when parsed (`true`, `123`, `null`, a quoted form), starts with `%` or `#`, or carries surrounding whitespace is JSON-quoted, so the bareword/JSON distinction never changes what a value means.

Port fields reserve the `In-`/`Out-` prefixes. A port whose only non-default field is its datatype serializes as the datatype bareword (`In-Search: string`); any port carrying an addressable flag, description, requirement, control marking, schema reference, or guard serializes as a one-line JSON object with the full port field set minus the name (`In-Data: {"datatype":"all","addressable":true,"description":"Data in",...}`) — the name lives in the field key, and the parsed object expands with model defaults for absent fields, so both spellings produce the identical model entry. Port names must be expressible in a field key (`[A-Za-z0-9_-]+`); the serializer fails loudly on anything else rather than silently corrupting the record.

## Determinism

The serialization is a pure function of the manifest model: one spelling per construct, map-derived records (`Namespace`, `Schema`, `AnonymousSchema`, `ForeignSchema`) in sorted key order, component records in model order (the generator sorts them), fields in a fixed per-record order. Regeneration is byte-stable — double generation diffs to empty — and the golden conformance vectors are exact `rec → model → rec` round-trips over the grammar's full field matrix. Parsing is lossless for everything the parser reads; comments are not part of the model and are not preserved by a round-trip.

## Hash basis

`sig_hash` and the schemas-table digests are computed over the canonical model — the canonical signature serialization and the published schema bodies — never over the manifest file's bytes. The recfile and the legacy JSON form are two serializations of the same model and hash identically; the digest pins on `schemas/` documents are untouched. This is decision point 5 of work document #60, verified by test: every fixture's digests and per-component `sig_hash` values are asserted equal across the two serializations.

## Consumers

The grammar (parse and serialize) lives in `@noflo/loader-node` (`src/fbp-manifest-rec.js`), the loader substrate every consumer already depends on; the emitter in `@noflo/manifest` serializes the generated model through the same module. Consumers read the recfile by descriptor or fixed name with the legacy JSON form as fallback: graph signature derivation and foreign-schema resolution in `@noflo/manifest`, schema-table loading in `@noflo/nodejs`. A manifest unreadable in the legacy form contributes nothing on read paths that tolerate absence (schema-table loading, the revision-acceptance prior-manifest read); recfile parse errors on bytes that claim to be current publish contract fail loudly.

## Formatter exemption

`fbp-manifest.rec` joins the bytes-ownership exemption (`!**/fbp-manifest.rec` beside `!**/noflo.json` in the biome config): the published bytes are contract, and a formatter that reflowed them would fight the next regeneration. The `!**/noflo.json` exemption stays for legacy committed bytes and ages out as libraries regenerate. The record grammar itself is stated in this document and implemented once, in `@noflo/loader-node`; a change to either is a format change and needs both.
