# @noflo/fbp

Parser and writer for the `.fbp` flow-based programming language. Zero dependencies, standard JavaScript only: runs on Node.js, Deno, Bun, and browsers. Semantically compatible with the reference `fbp` parser, with one deliberate 2.x extension (see [Metadata](#metadata)).

```js
import { parse, toFBP } from '@noflo/fbp';

const graph = parse("'8003' -> LISTEN WebServer(HTTP/Server)");
const source = toFBP(canonicalGraph);
```

## The .fbp language

An `.fbp` document describes a flow-based programming graph: processes (nodes) instantiated from components, connected through ports, with initial information packets (IIPs), exported ports, and graph annotations.

### Processes and components

A process is a node name followed by a component in parentheses:

```fbp
Read(ReadFile) OUT -> IN Split(SplitStr)
```

`Read` is the process name and `ReadFile` the component it instantiates. The component may be a namespaced path like `core/Repeat` or `my-package/My-Comp-1`. Node names are `[a-zA-Z_][a-zA-Z0-9_-]*`. Components are `[a-zA-Z/0-9_-]*`.

A component can be declared once and referenced by name afterwards:

```fbp
Read(ReadFile) OUT -> IN Split(SplitStr) -> IN Display(Output)
```

The last component declaration for a name wins. A redeclaration with an empty component `A()` keeps the earlier one.

### Anonymous processes

A component in parentheses without a name declares an anonymous process. The parser generates a stable name from the component (`_Output_1`, `_Output_2`, …):

```fbp
A(a) -> (core/Repeat) -> C(c)
```

### Connections

Connections are written left to right with `->`. Ports are written before the target node name and after the source node name, separated by spaces:

```fbp
A(a) OUT -> IN B(b)
```

When a port is omitted, the default ports `IN` and `OUT` are used:

```fbp
'hello' -> IN Display(Output)   # explicit
A(a) -> B(b)                    # implies OUT -> IN
```

Chains of any length are allowed:

```fbp
Read(ReadFile) DATA -> IN Split(SplitStr) -> Display(Output)
```

Multiple connections can share a line separated by commas, or span multiple lines:

```fbp
A(a) -> B(b), C(c) -> B(b)
```

A chain broken across a newline is a syntax error. Connections must complete on a single line, except that an IIP JSON literal may span lines (see below).

### Array ports

Array ports connect to a specific index with square brackets. Indexes are allowed on any port position, including IIP targets and exports:

```fbp
A(a) OUT[0] -> IN[1] B(b)
```

### Initial information packets (IIPs)

An IIP sends initial data to a port. It is written as single-quoted strings (with only `\'` escaped) or any JSON literal: numbers, strings, objects, arrays, `null`:

```fbp
'8003' -> LISTEN WebServer(HTTP/Server)
42 -> IN Display(Output)
{ "string": "s", "number": 123 } -> IN Display(Output)
```

An IIP can appear at the start of a chain or in the middle of one:

```fbp
'hello.jade' -> SOURCE ReadTemplate(ReadFile) OUT -> TEMPLATE Render(Template)
GreetUser() DATA -> OPTIONS Render() OUT -> STRING WriteResponse()
```

Multiple IIPs to the same port are allowed, each becoming its own connection. JSON object and array literals may span multiple lines. The connection continues on the following line.

### Exports

`INPORT=` and `OUTPORT=` lines expose an internal port of a process as a public graph port:

```fbp
INPORT=Read.IN:read
OUTPORT=Display.OUT:out
Read(ReadFile) OUT -> IN Display(Output)
```

The syntax is `INPORT=Process.Port:PublicName`. Export lines can appear anywhere in the file and also declare the process they reference.

### Default port overrides

`DEFAULT_INPORT=` and `DEFAULT_OUTPORT=` change the ports used when a connection omits a port name:

```fbp
DEFAULT_INPORT=Data
DEFAULT_OUTPORT=Res
'x' -> B(b)    # implies 'x' -> Data B(b)
```

### Comments

Lines starting with `#` are comments. Trailing comments after a connection are also supported:

```fbp
# Do stuff
'foo bar' -> IN Display(Output) # trailing comment
```

A `#` inside a quoted IIP string is not a comment.

### Metadata

Component declarations can carry a `key=value` metadata suffix, comma-separated:

```fbp
WebServer(HTTP/Server:x=10,y=20)
```

Rules:

- `x` and `y` values are parsed as numbers (canvas coordinates). The 2.x grammar extension also accepts floats and negative values, which the reference `fbp` parser rejects: `Node(Comp:x=10.5,y=-22.5)`.
- A bare value without `=` becomes `metadata.routes`: `A(Comp:debug)` produces `{ routes: 'debug' }`.
- Any other `key=value` pair is stored as a string: `Node(Comp:label=Main)` produces `{ label: 'Main' }`.
- Metadata value characters are limited to `[a-zA-Z0-9/_.:-]`.

### Edge metadata

Connections can carry metadata on the arrow itself, between the dash and the arrowhead:

```fbp
A(a) OUT -(highWaterMark=100)> IN B(b)
```

The same `key=value` grammar as [metadata](#metadata) applies, including multiple comma-separated entries and bare `routes` values:

```fbp
A(a) -(queueSize=10,note=drop-oldest)> B(b)
'8003' -(priority=high)> LISTEN WebServer(HTTP/Server)
```

Parsed metadata appears as a `metadata` object on the connection. Connections without a metadata arrow have no `metadata` property. Spaces inside the metadata block are not allowed.

DSL metadata values are strings, except for the known numeric keys (`x`, `y`, `ui.x`, `ui.y`, and `highWaterMark`), which are cast to numbers so the core resolver can use them directly. Typing of any other edge metadata is applied editor-side from the metadata catalog's JSON Schema declarations, not by the parser.

### Annotations

Comment lines of the form `# @key value` become graph properties instead of comments. `# @runtime noflo` populates `graph.properties.environment.type`. Any other key is stored directly in `properties`:

```fbp
# @runtime noflo
# @icon file
A(a) -> B(b)
```

An annotation requires a key, a space, a value, and a trailing line break. `# @icon` without a value is just a comment. Only one annotation is recognized per line.

### Case sensitivity

By default, port names are case-sensitive: `DATA` and `Data` are different ports. Process names and components are always matched exactly.

Passing `{ caseSensitive: false }` to `parse()` lowercases all port names (in connections, IIP targets, exports, and the default `IN` and `OUT`), mirroring the reference `fbp` parser's behavior. The chosen mode is reported in the `caseSensitive` field of the parsed graph.

```js
parse("A(a) Data -> in B(b)", { caseSensitive: false })
  .connections[0].src.port; // "data"
```

## Grammar summary

```text
document     = (line)*
line         = export / defaultport / annotation / comment / blank / connection
export       = ("INPORT=" / "OUTPORT=") node "." port ":" portname
defaultport  = ("DEFAULT_INPORT=" / "DEFAULT_OUTPORT=") portname
annotation   = "#" "@" key ws value linebreak
comment      = "#" (any - linebreak)* linebreak?
connection   = source arrow connection / destination
arrow        = "->" / "-(" meta ")" ">"
source       = bridge / outport / iip
destination  = inport / bridge
bridge       = [port] node [port]
node         = nodename component? / component
port         = portname ("[" index "]")?
iip          = quoted-string / json-value
```

Spaces are significant around ports. `A(a)OUT -> INB(b)` does not parse. Lines can be terminated with an optional comma, an optional comment, and a line break (`\n`, `\r\n`, U+2028, or U+2029).

## Graph JSON output

`parse()` returns FBP graph JSON:

```json
{
  "inports": { "read": { "process": "Read", "port": "IN" } },
  "outports": { "out": { "process": "Display", "port": "OUT" } },
  "groups": [],
  "processes": {
    "Read": { "component": "ReadFile" },
    "Display": { "component": "Output", "metadata": { "x": 10.5 } }
  },
  "connections": [
    { "src": { "process": "Read", "port": "OUT" }, "tgt": { "process": "Display", "port": "IN" } },
    { "data": "8003", "tgt": { "process": "WebServer", "port": "LISTEN" } },
    { "src": { "process": "Read", "port": "OUT" }, "tgt": { "process": "Render", "port": "TEMPLATE" }, "metadata": { "highWaterMark": "100" } }
  ],
  "caseSensitive": true
}
```

Array port indexes appear as an `index` property on the port object. Annotations produce a `properties` object.

### Options

- `caseSensitive` (default `true`): preserve port name casing. When disabled, port names are lowercased, mirroring the reference parser.
- `validateContents` (default `true`): check that all processes have components and all connections reference known processes.
- `validateSchema` (default `false`): run structural graph validation.

### Errors

Invalid input throws `SyntaxError` with a `location` (`start`/`end`, each with one-based `line`/`column` and a zero-based `offset`) and the offending `found` character:

```
Expected "valid .fbp" but "~" found at line 2, column 8.
```

## License

EUPL-1.2. See [LICENSE](./LICENSE).
