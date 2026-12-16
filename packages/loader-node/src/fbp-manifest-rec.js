/**
 * (c) 2021-2026 Henri Bergius
 * SPDX-License-Identifier: EUPL-1.2
 * @file fbp-manifest-rec module
 * @description Parse and serialize `fbp-manifest.rec`: the canonical
 *   published form of a component manifest (work document #60), a
 *   Volvelle Recfile per `file_formats.md` §4.2. One file per package,
 *   descriptor `%rec: FbpManifest`, the library-level fields first, then
 *   one record per namespace, schema-table entry, and component/graph.
 *
 *   Layout:
 *
 *   - `%rec: FbpManifest` descriptor, then the library record: `Format`,
 *     `Version`, `Id`, `Npm`, `Description`, `Icon`, `Jsr`, `Source`,
 *     `Revision`, `Loader`.
 *   - `Namespace: <id>` records carry the namespaces map (`Npm:`), one
 *     per providing package for a referenced library namespace.
 *   - `Schema: <id>` records carry the named schemas table (`Digest:`,
 *     `Path:`, `Implements:` as a `; `-separated id list, `Examples:` as
 *     one-line JSON), one per schema the package owns.
 *   - `AnonymousSchema: <digest>` records carry hoisted inline schemas
 *     (`Path:`), keyed by content digest.
 *   - `ForeignSchema: <id>` records carry foreign schema references
 *     (`Digest:`, `ProvidedBy:`).
 *   - `Component: <name>` records carry every component and graph entry:
 *     `Path`, `Type` (`elementary | subgraph | stub`), `Description`,
 *     `Icon`, `Spec`, `Assembly`, `Platforms` as a `; `-separated list,
 *     `References` (subgraphs only), and one `In-<Port>:` / `Out-<Port>:`
 *     field per signature port.
 *
 *   Port values are the datatype bareword when the port carries nothing
 *   beyond it (`In-Search: string`), otherwise a one-line JSON object
 *   with the full port field set minus the name (`In-Data: {"datatype":
 *   "all","addressable":true,...}`) — the name lives in the field key,
 *   the `In-`/`Out-` prefixes are reserved for ports.
 *
 *   Values follow the #58 fbp-spec datasheet grammar: JSON when they
 *   parse as JSON, else bareword strings; `NaN`, `Infinity` and
 *   `-Infinity` are explicit literals; JSON-shaped values (starting
 *   with `{`, `[` or `"`) must parse as JSON — malformed ones are parse
 *   errors with the JSON error reported, never silent strings. List
 *   values use `; ` as the statement separator (recfile values are
 *   single-line). Unknown fields and unknown record types are ignored
 *   (additive evolution); known structural mistakes fail loudly with
 *   `source:line:` prefixes.
 *
 *   `serializeFbpManifestRec` produces the canonical serialization of
 *   the manifest model: one spelling per construct, map-derived records
 *   in sorted key order, component records in model order, so that
 *   regeneration is byte-stable and the conformance vectors are exact
 *   `rec → model → rec` round-trips. Parsing is lossless for everything
 *   the parser reads (comments are not part of the model).
 *
 *   Hash basis (work document #60 decision point 5): `sig_hash` and the
 *   schemas-table digests are computed over the canonical model — the
 *   canonical signature serialization and the published schema bodies —
 *   never over the manifest file's bytes. The recfile and the legacy
 *   JSON form are two serializations of the same model and hash
 *   identically. `noflo.json` is legacy and read-only: tooling emits
 *   only the recfile; consumers keep reading existing `noflo.json` bytes
 *   from trees that have not regenerated.
 */
/* @ts-self-types="./fbp-manifest-rec.d.ts" */

/** Field-name grammar shared with Volvelle Recfiles §4.2. */
const KEY_PATTERN = /^([A-Za-z][A-Za-z0-9_-]*):(?:[ ](.*))?$/;

/** The record descriptor: `%rec: FbpManifest`. */
const DESCRIPTOR = "FbpManifest";

/** The manifest model's `format` discriminator. */
const MANIFEST_FORMAT = "noflo-manifest";

/** The manifest model version this grammar serializes. */
const MANIFEST_VERSION = 1;

/** Statement separator for list-valued fields (recfile values are single-line). */
const LIST_SEPARATOR = "; ";

/** Record openers after the library record. */
const RECORD_OPENERS = new Set([
  "Namespace",
  "Schema",
  "AnonymousSchema",
  "ForeignSchema",
  "Component",
]);

/** The library record's field vocabulary; these keys cannot float after records begin. */
const LIBRARY_FIELDS = new Set([
  "Format",
  "Version",
  "Id",
  "Npm",
  "Description",
  "Icon",
  "Jsr",
  "Source",
  "Revision",
  "Loader",
]);

/** The declared component-kind vocabulary (one enum on every surface). */
const COMPONENT_TYPES = ["elementary", "subgraph", "stub"];

/** SHA-256 hex digest shape shared by every digest-carrying field. */
const DIGEST_PATTERN = /^[0-9a-f]{64}$/;

/**
 * Fail with a `source:line:`-prefixed parse error.
 *
 * @param {string} source
 * @param {number} lineNo
 * @param {string} message
 * @returns {never}
 */
function fail(source, lineNo, message) {
  throw new Error(`${source}:${lineNo}: ${message}`);
}

/**
 * Parse a field value: JSON when it parses, else a bareword string.
 * `NaN`, `Infinity` and `-Infinity` are explicit literals. JSON-shaped
 * values are strict: a malformed payload is a parse error naming the
 * JSON fault, never a silent bareword string.
 *
 * @param {string} raw
 * @param {string} source
 * @param {number} lineNo
 * @returns {any}
 */
function parseValue(raw, source, lineNo) {
  const text = raw.trim();
  if (!text) fail(source, lineNo, "requires a value");
  if (text === "NaN") return Number.NaN;
  if (text === "Infinity") return Number.POSITIVE_INFINITY;
  if (text === "-Infinity") return Number.NEGATIVE_INFINITY;
  if (/^[[{"]/.test(text)) {
    try {
      return JSON.parse(text);
    } catch (error) {
      fail(
        source,
        lineNo,
        `invalid JSON value: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Whether a string value can be emitted as a bareword: it must survive
 * `parseValue` as the identical string, must not start with a comment
 * or directive marker, and must not carry surrounding whitespace.
 *
 * @param {string} text
 * @returns {boolean}
 */
function isBareSafe(text) {
  if (!text || text !== text.trim()) return false;
  if (/^[%#]/.test(text)) return false;
  if (text === "NaN" || text === "Infinity" || text === "-Infinity") {
    return false;
  }
  try {
    JSON.parse(text);
    return false;
  } catch {
    return true;
  }
}

/**
 * Serialize a scalar value: bareword when unambiguous, JSON otherwise.
 *
 * @param {any} value
 * @returns {string}
 */
function serializeValue(value) {
  if (typeof value === "string" && isBareSafe(value)) return value;
  return JSON.stringify(value);
}

/**
 * Validate and return a scalar string field value.
 *
 * @param {any} value
 * @param {string} source
 * @param {number} lineNo
 * @param {string} what - Field name, for the error message
 * @param {{ nullable?: boolean }} [options]
 * @returns {string|null}
 */
function scalarString(value, source, lineNo, what, options = {}) {
  const nullable = options.nullable ?? true;
  if (value === null && nullable) return null;
  if (typeof value === "string") return value;
  fail(source, lineNo, `'${what}' must be a string`);
}

/**
 * Validate and return a boolean field value.
 *
 * @param {any} value
 * @param {string} source
 * @param {number} lineNo
 * @param {string} what - Field name, for the error message
 * @returns {boolean}
 */
function scalarBoolean(value, source, lineNo, what) {
  if (typeof value === "boolean") return value;
  fail(source, lineNo, `'${what}' must be true or false`);
}

/**
 * Validate and return a 64-character lowercase hex SHA-256 digest.
 *
 * @param {any} value
 * @param {string} source
 * @param {number} lineNo
 * @param {string} what - Field name, for the error message
 * @returns {string}
 */
function scalarDigest(value, source, lineNo, what) {
  if (typeof value === "string" && DIGEST_PATTERN.test(value)) return value;
  fail(
    source,
    lineNo,
    `'${what}' must be a 64-character lowercase hex SHA-256 digest`,
  );
}

/**
 * Parse a `; `-separated list value (or its JSON array spelling).
 *
 * @param {string} raw
 * @param {string} source
 * @param {number} lineNo
 * @param {string} what - Field name, for the error message
 * @returns {string[]}
 */
function parseList(raw, source, lineNo, what) {
  const value = parseValue(raw, source, lineNo);
  if (typeof value === "string") {
    const parts = value.split(LIST_SEPARATOR).map((part) => part.trim());
    if (parts.some((part) => !part)) {
      fail(source, lineNo, `'${what}' has an empty entry`);
    }
    return parts;
  }
  if (Array.isArray(value)) {
    for (const part of value) {
      if (typeof part !== "string") {
        fail(source, lineNo, `'${what}' entries must be strings`);
      }
    }
    return /** @type {string[]} */ (value);
  }
  fail(
    source,
    lineNo,
    `'${what}' must be a '; '-separated list or a JSON array`,
  );
}

/**
 * Serialize a list value: `; `-joined barewords when every entry is
 * bare-safe, the JSON array spelling otherwise.
 *
 * @param {string[]} values
 * @param {string} what - Field name, for the error message
 * @returns {string}
 */
function serializeList(values, what) {
  if (!Array.isArray(values) || values.some((v) => typeof v !== "string")) {
    throw new Error(
      `Cannot serialize manifest: '${what}' must be a string array`,
    );
  }
  if (values.every((v) => isBareSafe(v))) {
    return values.join(LIST_SEPARATOR);
  }
  return JSON.stringify(values);
}

/**
 * A field occurrence collected while a record is open.
 *
 * @typedef {Object} RecField
 * @property {string} raw
 * @property {number} lineNo
 */

/**
 * A record collected between blank lines.
 *
 * @typedef {Object} RecRecord
 * @property {string} opener
 * @property {string} id
 * @property {number} lineNo
 * @property {Map<string, RecField>} fields
 * @property {Map<string, RecField>} ports
 * @property {boolean} unknown - An unknown record type, skipped at close
 */

/**
 * The published manifest model, as generated by `@noflo/manifest` and
 * consumed by loaders and runtimes.
 *
 * @typedef {Object} FbpManifestPort
 * @property {string} name
 * @property {string} datatype
 * @property {boolean} addressable
 * @property {string|null} description
 * @property {boolean} required
 * @property {boolean} control
 * @property {{ id?: string, digest: string }|null} schema
 * @property {Record<string, any>|null} guard
 */

/**
 * @typedef {Object} FbpManifestSignature
 * @property {FbpManifestPort[]} inports
 * @property {FbpManifestPort[]} outports
 */

/**
 * @typedef {Object} FbpManifestComponent
 * @property {string} name
 * @property {string} path
 * @property {"elementary"|"subgraph"|"stub"} type
 * @property {string|null} description
 * @property {string|null} icon
 * @property {FbpManifestSignature} signature
 * @property {string|null} spec
 * @property {boolean} assembly
 * @property {string[]} platforms
 * @property {string[]} [references]
 */

/**
 * @typedef {Object} FbpManifest
 * @property {"noflo-manifest"} format
 * @property {number} version
 * @property {string} id
 * @property {string|null} description
 * @property {string|null} icon
 * @property {string} npm
 * @property {string|null} jsr
 * @property {string|null} source
 * @property {string|null} revision
 * @property {boolean} loader
 * @property {Record<string, { npm: string }>} namespaces
 * @property {Record<string, { digest: string, path: string, implements?: string[], examples?: any[] }>} schemas
 * @property {Record<string, { path: string }>} anonymousSchemas
 * @property {Record<string, { digest: string, providedBy: string|null }>} foreignSchemas
 * @property {FbpManifestComponent[]} components
 */

/**
 * Parse a published manifest from its recfile form.
 *
 * @param {string} text The recfile source.
 * @param {string} [source] Source name for `source:line:` error prefixes.
 * @returns {FbpManifest}
 */
export function parseFbpManifestRec(text, source = "fbp-manifest.rec") {
  if (typeof text !== "string" || !text.trim()) {
    fail(source, 1, "requires recfile source text");
  }
  const body = text.replace(/^\uFEFF/, "");
  const lines = body.split("\n");
  /** @type {FbpManifest} */
  const manifest = {
    format: MANIFEST_FORMAT,
    version: MANIFEST_VERSION,
    id: "",
    description: null,
    icon: null,
    npm: "",
    jsr: null,
    source: null,
    revision: null,
    loader: false,
    namespaces: {},
    schemas: {},
    anonymousSchemas: {},
    foreignSchemas: {},
    components: [],
  };
  let sawDescriptor = false;
  let libraryOpen = false;
  let libraryClosed = false;
  let lastLineNo = lines.length;
  /** @type {RecRecord|null} */
  let record = null;
  /** @type {Set<string>} */
  const librarySeen = new Set();

  /**
   * Close the library record: the one always-required identity field is
   * the npm package name.
   * @returns {void}
   */
  const closeLibrary = () => {
    if (typeof manifest.npm !== "string" || !manifest.npm) {
      fail(source, lastLineNo, "missing required 'Npm' field");
    }
    libraryClosed = true;
  };

  /**
   * Apply one library-level field.
   * @param {string} key
   * @param {string} rawValue
   * @param {number} lineNo
   * @returns {void}
   */
  const libraryField = (key, rawValue, lineNo) => {
    if (librarySeen.has(key)) fail(source, lineNo, `duplicate '${key}' field`);
    librarySeen.add(key);
    libraryOpen = true;
    switch (key) {
      case "Format": {
        const value = parseValue(rawValue, source, lineNo);
        if (value !== MANIFEST_FORMAT) {
          fail(source, lineNo, `expected 'Format: ${MANIFEST_FORMAT}'`);
        }
        manifest.format = value;
        break;
      }
      case "Version": {
        const value = parseValue(rawValue, source, lineNo);
        if (value !== MANIFEST_VERSION) {
          fail(
            source,
            lineNo,
            `unsupported manifest version ${JSON.stringify(value)}`,
          );
        }
        manifest.version = value;
        break;
      }
      case "Id":
        manifest.id = scalarString(
          parseValue(rawValue, source, lineNo),
          source,
          lineNo,
          "Id",
          { nullable: false },
        );
        break;
      case "Npm":
        manifest.npm = scalarString(
          parseValue(rawValue, source, lineNo),
          source,
          lineNo,
          "Npm",
          { nullable: false },
        );
        break;
      case "Description":
        manifest.description = scalarString(
          parseValue(rawValue, source, lineNo),
          source,
          lineNo,
          "Description",
        );
        break;
      case "Icon":
        manifest.icon = scalarString(
          parseValue(rawValue, source, lineNo),
          source,
          lineNo,
          "Icon",
        );
        break;
      case "Jsr":
        manifest.jsr = scalarString(
          parseValue(rawValue, source, lineNo),
          source,
          lineNo,
          "Jsr",
        );
        break;
      case "Source":
        manifest.source = scalarString(
          parseValue(rawValue, source, lineNo),
          source,
          lineNo,
          "Source",
        );
        break;
      case "Revision":
        manifest.revision = scalarString(
          parseValue(rawValue, source, lineNo),
          source,
          lineNo,
          "Revision",
        );
        break;
      case "Loader":
        manifest.loader = scalarBoolean(
          parseValue(rawValue, source, lineNo),
          source,
          lineNo,
          "Loader",
        );
        break;
      default:
        // Unknown fields are ignored (additive evolution)
        break;
    }
  };

  /**
   * Open a record; unknown openers open a skip-record consumed at close.
   * @param {string} opener
   * @param {string} rawId
   * @param {number} lineNo
   * @returns {RecRecord}
   */
  const openRecord = (opener, rawId, lineNo) => {
    const id = rawId.trim();
    if (!id) fail(source, lineNo, `'${opener}' record requires a value`);
    return {
      opener,
      id,
      lineNo,
      fields: new Map(),
      ports: new Map(),
      unknown: !RECORD_OPENERS.has(opener),
    };
  };

  /**
   * Read one scalar field out of a closed record, failing when missing.
   * @param {RecRecord} rec
   * @param {string} name
   * @param {{ nullable?: boolean }} [options]
   * @returns {string|null}
   */
  const requiredScalar = (rec, name, options = {}) => {
    const field = rec.fields.get(name);
    if (!field) {
      fail(
        source,
        rec.lineNo,
        `'${rec.opener} ${rec.id}' is missing required '${name}' field`,
      );
    }
    return scalarString(
      parseValue(field.raw, source, field.lineNo),
      source,
      field.lineNo,
      name,
      options,
    );
  };

  /**
   * Read one optional scalar field out of a closed record: an absent
   * field parses as null (omission and null are the same state).
   * @param {RecRecord} rec
   * @param {string} name
   * @returns {string|null}
   */
  const optionalScalar = (rec, name) => {
    const field = rec.fields.get(name);
    if (!field) return null;
    return scalarString(
      parseValue(field.raw, source, field.lineNo),
      source,
      field.lineNo,
      name,
    );
  };

  /**
   * Build one port entry from an `In-`/`Out-` field value: a datatype
   * bareword expands to the default field set, a one-line JSON object
   * carries the full field set minus the name.
   * @param {string} name
   * @param {RecField} field
   * @returns {FbpManifestPort}
   */
  const buildPort = (name, field) => {
    const value = parseValue(field.raw, source, field.lineNo);
    if (typeof value === "string") {
      return {
        name,
        datatype: value,
        addressable: false,
        description: null,
        required: false,
        control: false,
        schema: null,
        guard: null,
      };
    }
    if (value && typeof value === "object" && !Array.isArray(value)) {
      if (typeof value.datatype !== "string") {
        fail(
          source,
          field.lineNo,
          `port '${name}' object requires a string 'datatype'`,
        );
      }
      return {
        name,
        datatype: value.datatype,
        addressable:
          typeof value.addressable === "boolean" ? value.addressable : false,
        description: value.description ?? null,
        required: typeof value.required === "boolean" ? value.required : false,
        control: typeof value.control === "boolean" ? value.control : false,
        schema: value.schema ?? null,
        guard: value.guard ?? null,
      };
    }
    fail(
      source,
      field.lineNo,
      `port '${name}' value must be a datatype bareword or a one-line JSON object`,
    );
  };

  /**
   * Dispatch one closed record into the manifest model.
   * @param {RecRecord} rec
   * @returns {void}
   */
  const closeRecord = (rec) => {
    if (rec.unknown) {
      // Unknown record types are skipped (additive evolution)
      return;
    }
    switch (rec.opener) {
      case "Namespace": {
        if (rec.id in manifest.namespaces) {
          fail(
            source,
            rec.lineNo,
            `duplicate 'Namespace' record for '${rec.id}'`,
          );
        }
        manifest.namespaces[rec.id] = {
          npm: requiredScalar(rec, "Npm", { nullable: false }) ?? "",
        };
        break;
      }
      case "Schema": {
        if (rec.id in manifest.schemas) {
          fail(source, rec.lineNo, `duplicate 'Schema' record for '${rec.id}'`);
        }
        const entry = {
          digest: scalarDigest(
            requiredScalar(rec, "Digest", { nullable: false }),
            source,
            rec.lineNo,
            "Digest",
          ),
          path: requiredScalar(rec, "Path", { nullable: false }) ?? "",
        };
        const implementsField = rec.fields.get("Implements");
        if (implementsField) {
          entry.implements = parseList(
            implementsField.raw,
            source,
            implementsField.lineNo,
            "Implements",
          );
        }
        const examplesField = rec.fields.get("Examples");
        if (examplesField) {
          const examples = parseValue(
            examplesField.raw,
            source,
            examplesField.lineNo,
          );
          if (!Array.isArray(examples)) {
            fail(
              source,
              examplesField.lineNo,
              "'Examples' must be a JSON array",
            );
          }
          entry.examples = examples;
        }
        manifest.schemas[rec.id] = entry;
        break;
      }
      case "AnonymousSchema": {
        if (rec.id in manifest.anonymousSchemas) {
          fail(
            source,
            rec.lineNo,
            `duplicate 'AnonymousSchema' record for '${rec.id}'`,
          );
        }
        scalarDigest(rec.id, source, rec.lineNo, "AnonymousSchema digest");
        manifest.anonymousSchemas[rec.id] = {
          path: requiredScalar(rec, "Path", { nullable: false }) ?? "",
        };
        break;
      }
      case "ForeignSchema": {
        if (rec.id in manifest.foreignSchemas) {
          fail(
            source,
            rec.lineNo,
            `duplicate 'ForeignSchema' record for '${rec.id}'`,
          );
        }
        const digest = scalarDigest(
          requiredScalar(rec, "Digest", { nullable: false }),
          source,
          rec.lineNo,
          "Digest",
        );
        const providedByField = rec.fields.get("ProvidedBy");
        manifest.foreignSchemas[rec.id] = {
          digest,
          providedBy: providedByField
            ? scalarString(
                parseValue(providedByField.raw, source, providedByField.lineNo),
                source,
                providedByField.lineNo,
                "ProvidedBy",
                { nullable: false },
              )
            : null,
        };
        break;
      }
      case "Component": {
        const existing = manifest.components.find((c) => c.name === rec.id);
        if (existing) {
          fail(
            source,
            rec.lineNo,
            `duplicate 'Component' record for '${rec.id}'`,
          );
        }
        const type = requiredScalar(rec, "Type", { nullable: false }) ?? "";
        if (!COMPONENT_TYPES.includes(type)) {
          fail(
            source,
            rec.lineNo,
            `'Type' must be one of ${COMPONENT_TYPES.join(", ")}`,
          );
        }
        const platformsField = rec.fields.get("Platforms");
        if (!platformsField) {
          fail(
            source,
            rec.lineNo,
            `'Component ${rec.id}' is missing required 'Platforms' field`,
          );
        }
        const platforms = parseList(
          platformsField.raw,
          source,
          platformsField.lineNo,
          "Platforms",
        );
        if (!platforms.length) {
          fail(
            source,
            platformsField.lineNo,
            "'Platforms' must list at least one platform",
          );
        }
        /** @type {string[]|undefined} */
        let references;
        if (type === "subgraph") {
          const referencesField = rec.fields.get("References");
          references = referencesField
            ? parseList(
                referencesField.raw,
                source,
                referencesField.lineNo,
                "References",
              )
            : [];
        } else if (rec.fields.has("References")) {
          fail(
            source,
            rec.lineNo,
            "'References' is only valid on a subgraph record",
          );
        }
        /** @type {FbpManifestComponent} */
        const component = {
          name: rec.id,
          path: requiredScalar(rec, "Path", { nullable: false }) ?? "",
          type: /** @type {"elementary"|"subgraph"|"stub"} */ (type),
          description: optionalScalar(rec, "Description"),
          icon: optionalScalar(rec, "Icon"),
          signature: { inports: [], outports: [] },
          spec: optionalScalar(rec, "Spec"),
          assembly: rec.fields.has("Assembly")
            ? scalarBoolean(
                parseValue(
                  /** @type {RecField} */ (rec.fields.get("Assembly")).raw,
                  source,
                  /** @type {RecField} */ (rec.fields.get("Assembly")).lineNo,
                ),
                source,
                /** @type {RecField} */ (rec.fields.get("Assembly")).lineNo,
                "Assembly",
              )
            : false,
          platforms,
        };
        if (type === "subgraph") {
          component.references = references;
        }
        for (const [portKey, field] of rec.ports) {
          const side = portKey.slice(0, portKey.indexOf(":"));
          const portName = portKey.slice(portKey.indexOf(":") + 1);
          const port = buildPort(portName, field);
          if (side === "in") {
            component.signature.inports.push(port);
          } else {
            component.signature.outports.push(port);
          }
        }
        manifest.components.push(component);
        break;
      }
      default:
        break;
    }
  };

  for (let index = 0; index < lines.length; index += 1) {
    const lineNo = index + 1;
    lastLineNo = lineNo;
    const line = lines[index].replace(/\r$/, "");
    const trimmed = line.trim();

    if (trimmed.startsWith("%")) {
      if (sawDescriptor || libraryOpen || record !== null) {
        fail(source, lineNo, "the %rec descriptor must precede all fields");
      }
      const match = /^%rec:[ \t]*(.+)$/.exec(trimmed);
      if (!match || match[1].trim() !== DESCRIPTOR) {
        fail(source, lineNo, `expected descriptor '%rec: ${DESCRIPTOR}'`);
      }
      sawDescriptor = true;
      continue;
    }
    if (!trimmed || trimmed.startsWith("#")) {
      // Blank line or comment: close the open record, if any
      if (record !== null) {
        closeRecord(record);
        record = null;
      } else if (libraryOpen && !libraryClosed) {
        closeLibrary();
      }
      continue;
    }
    if (!sawDescriptor) {
      fail(source, lineNo, `missing '%rec: ${DESCRIPTOR}' descriptor`);
    }
    const match = KEY_PATTERN.exec(line);
    if (!match) {
      fail(source, lineNo, "expected a 'Key: Value' field");
    }
    const key = /** @type {RegExpExecArray} */ (match)[1];
    const rawValue = /** @type {RegExpExecArray} */ (match)[2] ?? "";

    if (record === null && !libraryClosed) {
      if (RECORD_OPENERS.has(key)) {
        // The library record ends where the first record opens
        closeLibrary();
        record = openRecord(key, rawValue, lineNo);
      } else {
        libraryField(key, rawValue, lineNo);
      }
      continue;
    }
    if (record === null) {
      if (RECORD_OPENERS.has(key)) {
        record = openRecord(key, rawValue, lineNo);
      } else if (LIBRARY_FIELDS.has(key)) {
        fail(
          source,
          lineNo,
          `expected a record opener field (${[...RECORD_OPENERS].map((k) => `'${k}:'`).join(", ")})`,
        );
      } else {
        // An unknown record type from a newer generator: consume and skip it
        record = openRecord(key, rawValue, lineNo);
      }
      continue;
    }
    if (RECORD_OPENERS.has(key)) {
      fail(source, lineNo, "records must be separated by a blank line");
    }
    if (record.unknown) {
      // Fields of an unknown record type are skipped (additive evolution)
      continue;
    }
    if (key.startsWith("In-") || key.startsWith("Out-")) {
      const side = key.startsWith("In-") ? "in" : "out";
      const portName = key.slice(side === "in" ? 3 : 4);
      if (!portName) {
        fail(source, lineNo, `'${key}' requires a port name`);
      }
      const portKey = `${side}:${portName}`;
      if (record.ports.has(portKey)) {
        fail(source, lineNo, `duplicate port '${portName}' on ${side}ports`);
      }
      record.ports.set(portKey, { raw: rawValue, lineNo });
      continue;
    }
    if (record.fields.has(key)) {
      fail(source, lineNo, `duplicate '${key}' field`);
    }
    record.fields.set(key, { raw: rawValue, lineNo });
  }

  if (record !== null) {
    closeRecord(record);
    record = null;
  }
  if (!libraryClosed) {
    closeLibrary();
  }
  return manifest;
}

/**
 * Validate and return a required string for serialization.
 *
 * @param {any} value
 * @param {string} what - Field name, for the error message
 * @returns {string}
 */
function requireString(value, what) {
  if (typeof value !== "string" || !value) {
    throw new Error(
      `Cannot serialize manifest: '${what}' must be a non-empty string`,
    );
  }
  return value;
}

/**
 * Validate and return a scalar string for serialization.
 *
 * @param {any} value
 * @param {string} what - Field name, for the error message
 * @returns {string}
 */
function scalarOut(value, what) {
  if (typeof value !== "string") {
    throw new Error(`Cannot serialize manifest: '${what}' must be a string`);
  }
  return serializeValue(value);
}

/**
 * Validate and return a SHA-256 hex digest for serialization.
 *
 * @param {any} value
 * @param {string} what - Field name, for the error message
 * @returns {string}
 */
function requireDigest(value, what) {
  if (typeof value !== "string" || !DIGEST_PATTERN.test(value)) {
    throw new Error(
      `Cannot serialize manifest: '${what}' must be a 64-character lowercase hex SHA-256 digest`,
    );
  }
  return value;
}

/**
 * Whether a port carries nothing beyond its datatype, so the scalar
 * bareword spelling applies.
 *
 * @param {FbpManifestPort} port
 * @returns {boolean}
 */
function isPlainPort(port) {
  return (
    typeof port.datatype === "string" &&
    isBareSafe(port.datatype) &&
    port.addressable === false &&
    port.required === false &&
    port.control === false &&
    port.description == null &&
    port.schema == null &&
    port.guard == null
  );
}

/**
 * The full port field set minus the name, in model field order, for the
 * one-line JSON spelling.
 *
 * @param {FbpManifestPort} port
 * @returns {Record<string, any>}
 */
function portObject(port) {
  return {
    datatype: port.datatype,
    addressable: Boolean(port.addressable),
    description: port.description ?? null,
    required: Boolean(port.required),
    control: Boolean(port.control),
    schema: port.schema ?? null,
    guard: port.guard ?? null,
  };
}

/**
 * Serialize one port field value.
 *
 * @param {FbpManifestPort} port
 * @returns {string}
 */
function serializePortValue(port) {
  if (isPlainPort(port)) {
    return serializeValue(port.datatype);
  }
  return JSON.stringify(portObject(port));
}

/**
 * Validate a port name: field keys cannot carry every character a port
 * name could, so names outside the key vocabulary fail loudly instead
 * of silently corrupting the record.
 *
 * @param {string} name
 * @returns {string}
 */
function portKeyName(name) {
  if (typeof name !== "string" || !/^[A-Za-z0-9_-]+$/.test(name)) {
    throw new Error(
      `Cannot serialize manifest: port name '${name}' is not expressible in a field key`,
    );
  }
  return name;
}

/**
 * Serialize a manifest model to its canonical recfile form: one
 * spelling per construct, map-derived records in sorted key order,
 * component records in model order. Deterministic and byte-stable on
 * regeneration.
 *
 * @param {FbpManifest} manifest
 * @returns {string}
 */
export function serializeFbpManifestRec(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("Cannot serialize manifest: requires a manifest object");
  }
  if (manifest.format !== MANIFEST_FORMAT) {
    throw new Error(
      `Cannot serialize manifest: expected format '${MANIFEST_FORMAT}', got '${JSON.stringify(manifest.format)}'`,
    );
  }
  if (manifest.version !== MANIFEST_VERSION) {
    throw new Error(
      `Cannot serialize manifest: unsupported manifest version ${JSON.stringify(manifest.version)}`,
    );
  }
  const out = [
    `%rec: ${DESCRIPTOR}`,
    `Format: ${MANIFEST_FORMAT}`,
    `Version: ${manifest.version}`,
  ];
  if (manifest.id) {
    out.push(`Id: ${scalarOut(manifest.id, "Id")}`);
  }
  out.push(`Npm: ${scalarOut(requireString(manifest.npm, "Npm"), "Npm")}`);
  if (manifest.description != null) {
    out.push(`Description: ${scalarOut(manifest.description, "Description")}`);
  }
  if (manifest.icon != null) {
    out.push(`Icon: ${scalarOut(manifest.icon, "Icon")}`);
  }
  if (manifest.jsr != null) {
    out.push(`Jsr: ${scalarOut(manifest.jsr, "Jsr")}`);
  }
  if (manifest.source != null) {
    out.push(`Source: ${scalarOut(manifest.source, "Source")}`);
  }
  if (manifest.revision != null) {
    out.push(`Revision: ${scalarOut(manifest.revision, "Revision")}`);
  }
  out.push(`Loader: ${manifest.loader ? "true" : "false"}`);

  const namespaces = manifest.namespaces ?? {};
  for (const id of Object.keys(namespaces).sort()) {
    out.push(
      "",
      `Namespace: ${id}`,
      `Npm: ${scalarOut(requireString(namespaces[id]?.npm, `Namespace '${id}' npm`), "Npm")}`,
    );
  }
  const schemas = manifest.schemas ?? {};
  for (const id of Object.keys(schemas).sort()) {
    const entry = schemas[id];
    out.push(
      "",
      `Schema: ${id}`,
      `Digest: ${requireDigest(entry?.digest, `Schema '${id}' digest`)}`,
      `Path: ${scalarOut(requireString(entry?.path, `Schema '${id}' path`), "Path")}`,
    );
    if (entry?.implements !== undefined) {
      out.push(`Implements: ${serializeList(entry.implements, "Implements")}`);
    }
    if (entry?.examples !== undefined) {
      if (!Array.isArray(entry.examples)) {
        throw new Error(
          "Cannot serialize manifest: schema 'Examples' must be an array",
        );
      }
      out.push(`Examples: ${JSON.stringify(entry.examples)}`);
    }
  }
  const anonymousSchemas = manifest.anonymousSchemas ?? {};
  for (const digest of Object.keys(anonymousSchemas).sort()) {
    out.push(
      "",
      `AnonymousSchema: ${requireDigest(digest, "AnonymousSchema digest")}`,
      `Path: ${scalarOut(requireString(anonymousSchemas[digest]?.path, "AnonymousSchema path"), "Path")}`,
    );
  }
  const foreignSchemas = manifest.foreignSchemas ?? {};
  for (const id of Object.keys(foreignSchemas).sort()) {
    const entry = foreignSchemas[id];
    out.push(
      "",
      `ForeignSchema: ${id}`,
      `Digest: ${requireDigest(entry?.digest, `ForeignSchema '${id}' digest`)}`,
    );
    if (entry?.providedBy != null) {
      out.push(`ProvidedBy: ${scalarOut(entry.providedBy, "ProvidedBy")}`);
    }
  }
  const components = manifest.components ?? [];
  for (const component of components) {
    if (!component || typeof component !== "object") {
      throw new Error("Cannot serialize manifest: components must be objects");
    }
    const type = requireString(component.type, "Component type");
    if (!COMPONENT_TYPES.includes(type)) {
      throw new Error(
        `Cannot serialize manifest: component type '${type}' is not one of ${COMPONENT_TYPES.join(", ")}`,
      );
    }
    out.push(
      "",
      `Component: ${requireString(component.name, "Component name")}`,
    );
    out.push(
      `Path: ${scalarOut(requireString(component.path, `Component '${component.name}' path`), "Path")}`,
    );
    out.push(`Type: ${type}`);
    if (component.description != null) {
      out.push(
        `Description: ${scalarOut(component.description, "Description")}`,
      );
    }
    if (component.icon != null) {
      out.push(`Icon: ${scalarOut(component.icon, "Icon")}`);
    }
    if (component.spec != null) {
      out.push(`Spec: ${scalarOut(component.spec, "Spec")}`);
    }
    out.push(`Assembly: ${component.assembly ? "true" : "false"}`);
    const platforms = component.platforms ?? [];
    if (!platforms.length) {
      throw new Error(
        `Cannot serialize manifest: component '${component.name}' must list at least one platform`,
      );
    }
    out.push(`Platforms: ${serializeList(platforms, "Platforms")}`);
    if (type === "subgraph") {
      out.push(
        `References: ${serializeList(component.references ?? [], "References")}`,
      );
    }
    const signature = component.signature ?? { inports: [], outports: [] };
    for (const port of signature.inports ?? []) {
      out.push(`In-${portKeyName(port.name)}: ${serializePortValue(port)}`);
    }
    for (const port of signature.outports ?? []) {
      out.push(`Out-${portKeyName(port.name)}: ${serializePortValue(port)}`);
    }
  }
  return `${out.join("\n")}\n`;
}
