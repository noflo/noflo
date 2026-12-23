<!-- Brought in from the noflo-assembly GitHub wiki (2026-10), updated for NoFlo 2.x and @noflo/assembly -->

There are several techniques to make concurrent processing with NoFlo Assembly faster and safer.

## Scoping

Long-running graphs serving multiple requests and jobs work faster than firing one-off graphs to handle a single job, due to zero restart time. However, if no measures are taken, concurrent jobs may interfere within the same graph, and the results are messed.

NoFlo provides an IP scoping mechanism to avoid such collisions. All IPs with the same value of the `scope` property are isolated from all other IPs with a different `scope` value. The only exception is Initial IPs (IIPs), which are visible in all scopes at the same time. They usually represent initial configuration and startup data.

### Creating a scope

The most common way to use scopes is to create scoped IPs when the request or job enters the application. For example, a source component at the beginning of an assembly line receives incoming HTTP requests. It could create an isolated request like this:

```javascript
import { IP } from "@noflo/noflo";
import { randomUUID } from "node:crypto";

// ...
app.get("/foo", (req, res) => {
  const id = randomUUID(); // generate unique correlation scope
  const msg = {
    errors: [],
    id,
    req,
  };
  const ip = new IP("data", msg, { scope: id });
  output.sendDone(ip);
});
```

The scope is the correlation key of the assembly message. It travels through every adapter hop (including [wrapped regular components](./wrapping-regular-components.md)) by Process API activation scoping. Concurrent branches that fork and merge keep their per-message pairing through it.

### Getting scoped data

After you have assigned a scope to an IP (or multiple IPs), the NoFlo Process API takes care of isolating scoped IPs from non-matching scopes. Most components down the line do not need to care about scope handling. They just read the data normally. For example:

```javascript
const msg = input.getData('in'); // getting assembly message
const config = input.getData('config'); // getting config from IIP
// Do whatever is needed to msg
output.sendDone(msg);
```

### Accessing an IP scope

If you need to change an IP scope, or at least access it, use `input.get()` to get an IP object.

```javascript
const ip = input.get('in');
// let's add prefix to the scope
ip.scope = `foo_${ip.scope}`;
// then send it
output.sendDone(ip);
```

### Cross-scope processing

By default, IPs from different scopes are not visible to the same `process` function instance. A workaround for this scope isolation mechanism can be made using the following technique:

```javascript
(input, output) => {
  const port = input.port.name; // The port the IP has just arrived to
  const ip = input.get(port);
  // Now given the ip, port and ip.scope we can do buffering and/or processing of generic kind
}
```

## Parallel branches

Parallel branches in the graph may reduce response time per each request. Making parallel branches in the graph is easy with fan-out and fan-in nodes. There are several details to be aware of.

### References compared with clones

In Classical FBP (for example JavaFBP), fan-out nodes send different clones of the same IP by default. Each of the connections receives one clone. This kind of behavior guarantees that no races occur when parallel branches attempt to read or modify the same IP.

In NoFlo 2.x the Classical FBP policy is the default. An IP is owned by exactly one process at a time. Fan-out delivers a fresh IP envelope with a deep-cloned payload to each of the connections. This keeps the IPs safe from data races upon concurrent access.

Components that must share a non-copyable payload (a shared canvas, a function, a resource handle) mark the IP `clonable: false`. Fan-out of such an IP throws unless the outport declares `fanoutRefs: true`. With that declaration each connection receives its own envelope carrying the same payload reference. The changes stay visible in the other branches, which is used in our [Error handling](./error-handling.md) pattern:

```javascript
const ip = new IP('data', msg, { clonable: false });
output.sendDone(ip); // the outport declares fanoutRefs: true
```

### Forks

In Assembly Line the approach is to take the best of the two worlds. It keeps the lightness and visibility of the references, and protects data from races by cloning.

By default, assembly messages are passed by reference. However, when an assembly line is split into multiple lines, a decision on how to split the message has to be made:

  - If you know for sure that parallel branches will never try to modify the same message properties, pass the same message to all outputs.
  - Otherwise, use `fork()` and then `merge()` when merging the parallel lines back into one.

Forked messages do not reference the same object. But they have properties which may reference the same object. For instance, if `m1` and `m2` are the forks of `m0`, then `m0.errors === m1.errors === m2.errors`. As mentioned before, this is critical for [Error handling](./error-handling.md) in parallel branches. When forking, you can specify message properties to be omitted or cloned rather than copied by reference.

See the fork and merge API reference in the [README](../README.md).
