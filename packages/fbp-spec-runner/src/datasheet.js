/**
 * (c) 2021-2026 Henri Bergius
 * SPDX-License-Identifier: EUPL-1.2
 * @file datasheet module
 * @description Parse recfile component datasheets into fbp-spec suites.
 *
 *   The datasheet is the canonical authoring form of an fbp-spec suite
 *   (work document #58): a Volvelle Recfile (volvelle `file_formats.md`
 *   §4.2) whose records describe one component's behavior — the fixture
 *   line is the pinout, each Case record is a behavior-table row. A case
 *   is semantically the projection of one fixture execution's event
 *   stream to the fixture boundary, grouped into steps: file order within
 *   a case defines the steps, each run of `Send-` lines is one step's
 *   port map, and `Expect-` lines bind to the most recent step. A
 *   compiled case always uses the pairwise step-array form: `inputs`
 *   (and `expect`, when the case asserts) are arrays of step objects,
 *   one entry per step — single-step cases included. An array value
 *   inside a step is a packet payload, so the compiled form cannot be
 *   misread as the legacy packet-list deviation.
 *
 *   Grammar (the one page):
 *
 *   - `%rec: FbpSpec` descriptor, then file-level fields inherited by
 *     every case record: `Topic` (required), `Fixture`, `Skip`, `Timeout`.
 *   - `Case: <name>` opens a case record. Unknown fields are ignored
 *     (additive evolution).
 *   - `Send-<Port>: <value>` sends a packet to the port (name verbatim,
 *     case-sensitive). Within a run of consecutive `Send-` lines, each
 *     port carries one packet — that run is one step's port map. A
 *     `Send-` line repeating a port already sent in the run, or coming
 *     after expectations, closes the step and opens a new one carrying
 *     that packet: successive packets to a port are successive steps.
 *   - `Expect-<Port>: [predicate] <value>` asserts on that step's packet.
 *     Consecutive `Expect-` lines on the same port AND: all are applied
 *     to the same packet, per the pinned expectation-list semantics of
 *     work document #56. Predicates: `equals` (default for bare values),
 *     `approx <v> +/- <e>`, `above`, `below`, `type`, `contains`,
 *     `haveKeys`, `includeKeys`, `noterror`, `envelope <code>`,
 *     `path <jsonpath> <predicate...>`. A bare `[]` is the silence
 *     expectation.
 *   - `Expect-Error: <payload>` addresses the standard error port. A bare
 *     value is shorthand for the standard error envelope with that code;
 *     a predicate payload (`path`, `equals`, …) is applied verbatim to
 *     the error-port packet.
 *   - `Skip: <reason>` and `Timeout: <ms>` work at file and case level.
 *
 *   Values are JSON when they parse as JSON, else bareword strings;
 *   `NaN`, `Infinity` and `-Infinity` are explicit literals. JSON-structur-
 *   shaped values (starting with `{`, `[` or `"`) must parse as JSON —
 *   malformed ones are parse errors with the JSON error reported, never
 *   silent strings. The `Fixture` field is one-line `.fbp` with `;` as
 *   the statement separator (recfile values are single-line); a bare
 *   single-process fixture `Node(Component)` expands with default
 *   exports `Node.in:in` and `Node.out:out`.
 *
 *   `serializeDatasheet` produces the canonical serialization of a suite
 *   model back to datasheet form — one spelling per construct, so that
 *   no-op edits produce no-op diffs, and the bundled conformance vectors
 *   are exact `rec → model → rec` round-trips. The serialization is
 *   lossless for everything the parser reads, with two documented
 *   exceptions: envelope expectations carrying `source`/`message` beyond
 *   the code, and suite-level `name`/case-level `assertion` descriptions
 *   from classic YAML suites, which the datasheet format deliberately
 *   does not carry.
 *
 *   Parse errors carry `source:line:` prefixes so validators and editors
 *   can point at the offending line.
 */
/* @ts-self-types="./datasheet.d.ts" */

/** Field-name grammar shared with Volvelle Recfiles §4.2. */
const KEY_PATTERN = /^([A-Za-z][A-Za-z0-9_-]*):(?:[ ](.*))?$/;

/** Predicate words an `Expect-` line may start with; a value whose first word is one of these must be serialized with an explicit predicate. */
const OPERATOR_WORDS = new Set([
  "equals",
  "approx",
  "above",
  "below",
  "type",
  "contains",
  "haveKeys",
  "includeKeys",
  "noterror",
  "path",
  "envelope",
]);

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
 * Parse a datasheet value: JSON when it parses, else a bareword string.
 * `NaN`, `Infinity` and `-Infinity` are explicit literals.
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
  // JSON-shaped values are strict: a malformed payload is a parse error
  // naming the JSON fault, never a silent bareword string
  if (/^[[{"]/.test(text)) {
    try {
      return JSON.parse(text);
    } catch (error) {
      fail(source, lineNo, `invalid JSON value '${text}': ${error.message}`);
    }
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Parse a number-typed value.
 *
 * @param {string} raw
 * @param {string} what - What the value is, for the error message
 * @param {string} source
 * @param {number} lineNo
 * @returns {number}
 */
function parseNumber(raw, what, source, lineNo) {
  const value = parseValue(raw, source, lineNo);
  if (typeof value !== "number" || !Number.isFinite(value)) {
    fail(
      source,
      lineNo,
      `${what} expects a finite number, got '${raw.trim()}'`,
    );
  }
  return value;
}

/**
 * Parse the `[predicate] <value>` payload of an `Expect-` line into a
 * single expectation object — or, for a bare `[]`, the silence marker.
 *
 * @param {string} raw
 * @param {string} source
 * @param {number} lineNo
 * @returns {Record<string, any> | any[]}
 */
function parseExpectation(raw, source, lineNo) {
  const text = raw.trim();
  if (!text) fail(source, lineNo, "expectation requires a value");
  const space = text.indexOf(" ");
  const word = space === -1 ? text : text.slice(0, space);
  const rest = space === -1 ? "" : text.slice(space + 1).trim();
  switch (word) {
    case "equals":
      return { equals: parseValue(rest, source, lineNo) };
    case "approx": {
      const match = rest.match(/^(\S+)\s*\+\/-\s*(\S+)$/);
      if (!match) {
        fail(
          source,
          lineNo,
          `approx expects '<value> +/- <epsilon>', got '${text}'`,
        );
      }
      return {
        approx: {
          value: parseNumber(match[1], "approx value", source, lineNo),
          epsilon: parseNumber(match[2], "approx epsilon", source, lineNo),
        },
      };
    }
    case "above":
    case "below":
      return { [word]: parseNumber(rest, word, source, lineNo) };
    case "type": {
      if (!rest) fail(source, lineNo, "type expects a type name");
      return { type: rest };
    }
    case "contains":
      return { contains: parseValue(rest, source, lineNo) };
    case "haveKeys":
    case "includeKeys": {
      const keys = rest.split(/\s+/).filter(Boolean);
      if (!keys.length)
        fail(source, lineNo, `${word} expects at least one key`);
      return { [word]: keys };
    }
    case "noterror": {
      if (rest) fail(source, lineNo, "noterror takes no value");
      return { noterror: true };
    }
    case "envelope": {
      if (!rest) fail(source, lineNo, "envelope expects a code");
      return { envelope: { code: parseValue(rest, source, lineNo) } };
    }
    case "path": {
      if (!rest)
        fail(source, lineNo, "path expects '<jsonpath> <predicate> <value>'");
      const separator = rest.indexOf(" ");
      if (separator === -1) {
        fail(source, lineNo, "path expects '<jsonpath> <predicate> <value>'");
      }
      const expression = rest.slice(0, separator);
      return {
        path: expression,
        ...parseExpectation(rest.slice(separator + 1), source, lineNo),
      };
    }
    default: {
      // Not a predicate word: the whole payload is a bare value with the
      // default equals predicate. A bare empty array is silence.
      const value = parseValue(text, source, lineNo);
      if (Array.isArray(value) && value.length === 0) return [];
      return { equals: value };
    }
  }
}

/**
 * Expand the `Fixture:` field value into `.fbp` source: `;` is the
 * statement separator (recfile values are single-line), and a bare
 * single-process fixture `Node(Component)` expands with default exports
 * `Node.in:in` and `Node.out:out`.
 *
 * @param {string} raw
 * @returns {string}
 */
function fixtureData(raw) {
  const statements = raw.split(/;\s*/).join("\n").trim();
  if (/\b(?:INPORT|OUTPORT)=/.test(statements)) return statements;
  const single = statements.match(/^([A-Za-z0-9_]+)\(([^()]+)\)$/);
  if (single) {
    return `INPORT=${single[1]}.in:in\nOUTPORT=${single[1]}.out:out\n${statements}`;
  }
  return statements;
}

/**
 * Collapse one step's per-port expectation lists into the suite model
 * shape: a single expectation object when the port carries one, the list
 * itself when it carries several (applied to the same packet, per #56),
 * and `[]` for silence.
 *
 * @param {Record<string, any[]>} stepExpect
 * @returns {Record<string, any>}
 */
function modelExpectStep(stepExpect) {
  /** @type {Record<string, any>} */
  const model = {};
  for (const [portName, entries] of Object.entries(stepExpect)) {
    model[portName] = entries.length === 1 ? entries[0] : entries;
  }
  return model;
}

/**
 * Parse a recfile datasheet into one fbp-spec suite object — the same
 * model `loadSuitesFromFile` produces from YAML/JSON.
 *
 * @param {string} text - Datasheet source
 * @param {string} [source] - File path or label for error messages
 * @returns {Record<string, any>}
 */
export function parseDatasheet(text, source = "datasheet.rec") {
  /** @type {Record<string, any>} */
  const suite = { cases: [] };
  let sawDescriptor = false;
  /** @type {{ name: string, lineNo: number, skip?: string, timeout?: number } | null} */
  let currentCase = null;
  /** @type {Record<string, any>[]} */
  let steps = [];
  /** @type {Record<string, any[]>[]} */
  let stepExpects = [];
  let stepHasExpect = false;

  /**
   * Close the open case, folding its steps into the suite model.
   *
   * @returns {void}
   */
  const closeCase = () => {
    if (!currentCase) return;
    if (steps.length === 0) {
      fail(
        source,
        currentCase.lineNo,
        `case '${currentCase.name}' has no Send- or Expect- fields`,
      );
    }
    /** @type {Record<string, any>} */
    const testCase = { name: currentCase.name };
    if (currentCase.skip !== undefined) testCase.skip = currentCase.skip;
    if (currentCase.timeout !== undefined)
      testCase.timeout = currentCase.timeout;
    // Single-step cases compile to the step-array form like every other
    // case (never a bare port map): a bare-object `inputs` with an array
    // value is exactly the legacy packet-list deviation, so the compiled
    // model keeps one unambiguous shape
    if (steps.length === 1) {
      testCase.inputs = [steps[0]];
      if (Object.keys(stepExpects[0]).length > 0) {
        testCase.expect = [modelExpectStep(stepExpects[0])];
      }
    } else {
      testCase.inputs = steps;
      testCase.expect = stepExpects.map((stepExpect) =>
        modelExpectStep(stepExpect),
      );
    }
    suite.cases.push(testCase);
    currentCase = null;
    steps = [];
    stepExpects = [];
    stepHasExpect = false;
  };

  /**
   * Open a fresh step in the current case.
   *
   * @returns {void}
   */
  const beginStep = () => {
    steps.push({});
    stepExpects.push({});
    stepHasExpect = false;
  };

  /**
   * Record one expectation on a port of the current step. Consecutive
   * expectations on the same port AND (all applied to the same packet,
   * per #56); silence cannot combine with other expectations.
   *
   * @param {string} portName
   * @param {Record<string, any> | any[]} expectation
   * @param {number} lineNo
   * @returns {void}
   */
  const handleExpect = (portName, expectation, lineNo) => {
    if (steps.length === 0) beginStep();
    const bucket = stepExpects[stepExpects.length - 1];
    bucket[portName] ??= [];
    const silencePresent = bucket[portName].some((entry) =>
      Array.isArray(entry),
    );
    if (
      silencePresent ||
      (Array.isArray(expectation) && bucket[portName].length > 0)
    ) {
      fail(
        source,
        lineNo,
        `silence on port '${portName}' cannot combine with other expectations`,
      );
    }
    bucket[portName].push(expectation);
    stepHasExpect = true;
  };

  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const lineNo = index + 1;
    const line = lines[index].replace(/\r$/, "");
    const trimmed = line.trim();
    // Lenient on trivia: blank lines and comments (§4.2 requires column 0;
    // indented comments are accepted too)
    if (!trimmed || trimmed.startsWith("#")) continue;

    if (trimmed.startsWith("%rec:")) {
      if (sawDescriptor || currentCase) {
        fail(
          source,
          lineNo,
          "unexpected %rec directive (one datasheet per file)",
        );
      }
      const type = trimmed.slice("%rec:".length).trim();
      if (type !== "FbpSpec") {
        fail(
          source,
          lineNo,
          `unsupported datasheet type '${type}', expected 'FbpSpec'`,
        );
      }
      sawDescriptor = true;
      continue;
    }
    if (!sawDescriptor) {
      fail(
        source,
        lineNo,
        "datasheets must start with a '%rec: FbpSpec' descriptor",
      );
    }

    const match = KEY_PATTERN.exec(trimmed);
    if (!match) {
      fail(source, lineNo, `expected a 'Key: Value' field, got '${trimmed}'`);
    }
    const key = match[1];
    const rawValue = (match[2] ?? "").trim();
    if (!rawValue) fail(source, lineNo, `field '${key}' requires a value`);

    if (key === "Case") {
      closeCase();
      currentCase = { name: rawValue, lineNo };
      continue;
    }

    if (!currentCase) {
      // File scope: inherited by every case record
      if (key.startsWith("Send-") || key.startsWith("Expect-")) {
        fail(source, lineNo, `${key} outside a Case record`);
      }
      switch (key) {
        case "Topic":
          if (suite.topic !== undefined)
            fail(source, lineNo, "duplicate 'Topic' field");
          suite.topic = rawValue;
          break;
        case "Fixture":
          if (suite.fixture !== undefined)
            fail(source, lineNo, "duplicate 'Fixture' field");
          suite.fixture = { type: "fbp", data: fixtureData(rawValue) };
          break;
        case "Skip":
          if (suite.skip !== undefined)
            fail(source, lineNo, "duplicate 'Skip' field");
          suite.skip = rawValue;
          break;
        case "Timeout":
          if (suite.timeout !== undefined)
            fail(source, lineNo, "duplicate 'Timeout' field");
          suite.timeout = parseNumber(rawValue, "Timeout", source, lineNo);
          break;
        default:
          // Unknown fields are ignored (additive evolution)
          break;
      }
      continue;
    }

    // Case scope
    if (key === "Topic" || key === "Fixture") {
      fail(
        source,
        lineNo,
        `field '${key}' is file-level and must appear before the first Case`,
      );
    }
    if (key.startsWith("Send-")) {
      const portName = key.slice("Send-".length);
      if (!portName) fail(source, lineNo, "Send- requires a port name");
      if (steps.length === 0) {
        beginStep();
      } else if (stepHasExpect || portName in steps[steps.length - 1]) {
        // A repeated port or a send after expectations starts the next
        // packet in the stream: close the step and open a new one
        beginStep();
      }
      steps[steps.length - 1][portName] = parseValue(rawValue, source, lineNo);
      continue;
    }
    if (key === "Expect-Error") {
      // Addresses the standard error port; binds to the current step like
      // any Expect- line. A bare value is the envelope-code shorthand; a
      // predicate payload is applied verbatim to the error-port packet
      const expectation = parseExpectation(rawValue, source, lineNo);
      const isBareEnvelope =
        !Array.isArray(expectation) &&
        expectation.equals !== undefined &&
        Object.keys(expectation).length === 1;
      const mapped = isBareEnvelope
        ? { envelope: { code: expectation.equals } }
        : expectation;
      handleExpect("error", mapped, lineNo);
      continue;
    }
    if (key.startsWith("Expect-")) {
      const portName = key.slice("Expect-".length);
      if (!portName) fail(source, lineNo, "Expect- requires a port name");
      handleExpect(
        portName,
        parseExpectation(rawValue, source, lineNo),
        lineNo,
      );
      continue;
    }
    switch (key) {
      case "Skip":
        if (currentCase.skip !== undefined)
          fail(source, lineNo, "duplicate 'Skip' field");
        currentCase.skip = rawValue;
        break;
      case "Timeout":
        if (currentCase.timeout !== undefined)
          fail(source, lineNo, "duplicate 'Timeout' field");
        currentCase.timeout = parseNumber(rawValue, "Timeout", source, lineNo);
        break;
      default:
        // Unknown fields are ignored (additive evolution)
        break;
    }
  }
  closeCase();

  if (!suite.topic)
    fail(source, lines.length, "datasheet is missing a 'Topic' field");
  return suite;
}

/**
 * Whether a string value can be emitted as a bareword: it must survive
 * `parseValue` as the identical string, must not start with a comment or
 * directive marker, and must not open with a predicate word (which would
 * re-parse as an expectation).
 *
 * @param {string} text
 * @returns {boolean}
 */
function isBareSafe(text) {
  if (!text || /^[%#]/.test(text)) return false;
  if (text === "NaN" || text === "Infinity" || text === "-Infinity") {
    return false;
  }
  const firstWord = text.split(/\s+/, 1)[0];
  if (OPERATOR_WORDS.has(firstWord)) return false;
  try {
    JSON.parse(text);
    return false;
  } catch {
    return true;
  }
}

/**
 * Serialize a datasheet value: bareword when unambiguous, JSON otherwise,
 * with the explicit numeric literals.
 *
 * @param {any} value
 * @returns {string}
 */
function serializeValue(value) {
  if (typeof value === "string" && isBareSafe(value)) return value;
  if (Number.isNaN(value)) return "NaN";
  if (value === Number.POSITIVE_INFINITY) return "Infinity";
  if (value === Number.NEGATIVE_INFINITY) return "-Infinity";
  return JSON.stringify(value);
}

/**
 * Serialize a finite number for numeric predicates.
 *
 * @param {any} value
 * @param {string} what - What the number is, for the error message
 * @returns {string}
 */
function serializeNumber(value, what) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(
      `Cannot serialize datasheet: ${what} must be a finite number`,
    );
  }
  return JSON.stringify(value);
}

/**
 * Serialize one expectation object into its `[predicate] <value>` text.
 *
 * @param {Record<string, any>} expectation
 * @returns {string}
 */
function expectationToText(expectation) {
  const operator = Object.keys(expectation).find((key) => key !== "path");
  if (!operator) {
    throw new Error(
      `Cannot serialize datasheet: expectation ${JSON.stringify(expectation)} carries no operator`,
    );
  }
  const operand = expectation[operator];
  /** @type {string} */
  let text;
  switch (operator) {
    case "equals": {
      // Default predicate: bare value, except where the bare form would
      // re-parse as silence (an empty array)
      if (Array.isArray(operand) && operand.length === 0) {
        text = "equals []";
      } else {
        text = serializeValue(operand);
      }
      break;
    }
    case "approx":
      text = `approx ${serializeNumber(operand?.value, "approx value")} +/- ${serializeNumber(operand?.epsilon, "approx epsilon")}`;
      break;
    case "above":
    case "below":
      text = `${operator} ${serializeNumber(operand, operator)}`;
      break;
    case "type":
      text = `type ${operand}`;
      break;
    case "contains":
      text = `contains ${serializeValue(operand)}`;
      break;
    case "haveKeys":
    case "includeKeys": {
      if (operand.some((key) => /\s/.test(key))) {
        throw new Error(
          `Cannot serialize datasheet: ${operator} keys must not contain whitespace`,
        );
      }
      text = `${operator} ${operand.join(" ")}`;
      break;
    }
    case "noterror":
      text = "noterror";
      break;
    case "envelope":
      if (
        !operand ||
        Object.keys(operand).length !== 1 ||
        !("code" in operand)
      ) {
        throw new Error(
          "Cannot serialize datasheet: envelope expectations beyond the code are not expressible",
        );
      }
      text = `envelope ${serializeValue(operand.code)}`;
      break;
    default:
      throw new Error(
        `Cannot serialize datasheet: unknown expectation operator '${operator}'`,
      );
  }
  return expectation.path !== undefined
    ? `path ${expectation.path} ${text}`
    : text;
}

/**
 * Collapse fixture `.fbp` source to the one-line `Fixture:` form: a
 * degenerate single-process fixture with default exports collapses to
 * `Node(Component)`, everything else joins statements with `; `.
 *
 * @param {string} data
 * @returns {string}
 */
function fixtureOneLine(data) {
  const degenerate = data.match(
    /^INPORT=([A-Za-z0-9_]+)\.in:in\nOUTPORT=\1\.out:out\n\1\(([^()]+)\)$/,
  );
  if (degenerate) return `${degenerate[1]}(${degenerate[2]})`;
  if (data.includes(";")) {
    throw new Error(
      "Cannot serialize datasheet: fixture statements must not contain ';'",
    );
  }
  return data.split("\n").join("; ");
}

/**
 * Serialize a suite model into its canonical datasheet form. Lossless for
 * everything `parseDatasheet` reads, except classic YAML descriptions
 * (`name`, `assertion`) which the datasheet format does not carry, and
 * envelope expectations beyond the code (both throw or are dropped, as
 * documented).
 *
 * @param {Record<string, any>} suite
 * @returns {string}
 */
export function serializeDatasheet(suite) {
  const topic = suite.component ?? suite.topic;
  if (!topic) {
    throw new Error("Cannot serialize datasheet: the suite has no topic");
  }
  const lines = ["%rec: FbpSpec", `Topic: ${topic}`];
  if (suite.fixture) {
    if (suite.fixture.type !== "fbp") {
      throw new Error(
        `Cannot serialize datasheet: fixture type '${suite.fixture.type}' is not expressible`,
      );
    }
    lines.push(`Fixture: ${fixtureOneLine(suite.fixture.data)}`);
  }
  if (suite.skip) lines.push(`Skip: ${suite.skip}`);
  if (suite.timeout !== undefined) {
    lines.push(`Timeout: ${serializeNumber(suite.timeout, "Timeout")}`);
  }

  for (const testCase of suite.cases ?? []) {
    lines.push("", `Case: ${testCase.name}`);
    if (testCase.skip) lines.push(`Skip: ${testCase.skip}`);
    if (testCase.timeout !== undefined) {
      lines.push(`Timeout: ${serializeNumber(testCase.timeout, "Timeout")}`);
    }
    const inputSteps = Array.isArray(testCase.inputs)
      ? testCase.inputs
      : [testCase.inputs ?? {}];
    const expectSteps = Array.isArray(testCase.expect)
      ? testCase.expect
      : [testCase.expect ?? {}];
    if (inputSteps.length !== expectSteps.length) {
      throw new Error(
        `Cannot serialize datasheet: case '${testCase.name}' has ${inputSteps.length} input steps and ${expectSteps.length} expect steps`,
      );
    }
    for (let i = 0; i < inputSteps.length; i += 1) {
      for (const [portName, value] of Object.entries(inputSteps[i] ?? {})) {
        lines.push(`Send-${portName}: ${serializeValue(value)}`);
      }
      for (const [portName, expectation] of Object.entries(
        expectSteps[i] ?? {},
      )) {
        const entries = Array.isArray(expectation)
          ? expectation
          : [expectation];
        if (entries.length === 0) {
          lines.push(`Expect-${portName}: []`);
          continue;
        }
        for (const entry of entries) {
          if (portName === "error") {
            // The error port is addressed with the Expect-Error field;
            // a code-only envelope expectation collapses to the shorthand
            lines.push(
              entry.envelope &&
                Object.keys(entry.envelope).length === 1 &&
                "code" in entry.envelope
                ? `Expect-Error: ${serializeValue(entry.envelope.code)}`
                : `Expect-Error: ${expectationToText(entry)}`,
            );
          } else {
            lines.push(`Expect-${portName}: ${expectationToText(entry)}`);
          }
        }
      }
    }
  }
  return `${lines.join("\n")}\n`;
}
