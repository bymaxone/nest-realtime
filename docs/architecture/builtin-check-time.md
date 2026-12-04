# Built-ins: What Is Read at Load and What Is Read Later

> Reference: `SECURITY.md`, "Threat model: same-process code". Guard: `src/server/utils/builtin-baseline.ts`.
> Captures: `src/server/utils/captured-builtins.ts`.

When an entry point of the server or WebSocket transport starts work, it compares a list of built-ins with what they held
when the library loaded. That comparison is a best-effort check against an accident, such as a polyfill or a patch
applied after the import. It is not a boundary against hostile code in the same process.

The check describes the moment it runs. Between the check and a later use, host code can run: a getter or `Proxy` trap
on a value the host passed in, a host callback, or anything scheduled across an `await`. Synchronous library code that
follows a check, with no host code in between, cannot be affected that way.

## What v1 reads at load

Every static the guard lists is taken when its module
loads, and the server and WebSocket code calls that copy. The WebSocket entry loads after the shared runtime, so it takes
its copies from the shared runtime, which reads them in the same load that records the baseline. A static replaced after the import
therefore changes no decision those transports make. `JSON.stringify` is read the same way. `Date.now` is the deliberate exception: the scan
below leaves it out, since a host replaces it on purpose to control time.

A source scan (`src/server/utils/captured-builtins.scan.spec.ts`) fails when one of those statics is read by name inside
a function in `src/server` or `src/websocket`. The React and shared entries are not scanned: they run in the browser, or
hold only types and constants, and no check of the built-ins runs there.

## What is still read on use (planned for v2.0)

These reads go through a name or a prototype at the moment of use. Closing them changes the code style of most files, so
it is planned for the next major version rather than a patch.

| Class              | What is read on use                                                                                                                                                                                               |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name only          | A member read through a guarded global name, whose own slot is not compared: constructors (`new Error`, `new Map`, `new Set`), conversions (`Number()`, `String()`), `Math.max`, numeric constants, `Reflect.get` |
| `Promise` statics  | `Promise.resolve`, `all`, `race`, `allSettled` and `new Promise`. These look up `then` on each call, and `Promise.prototype.then` is left out of the comparison on purpose                                        |
| Not compared       | Globals the guard does not record: `Buffer.byteLength`, `JSON.parse`, `new Date`                                                                                                                                  |
| Prototype dispatch | Iteration (`for...of`, spread, destructuring) and method calls whose name a compared prototype slot also has, many of them on host objects                                                                        |

| Version | Plan                                                                                                                                                             |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| v1      | The statics above are read at load; the rest of this table is documented, not changed                                                                            |
| v2.0    | Read the remaining classes at load where a copy can stand in for the use, and state the check-time limit for the ones that cannot, such as the `Promise` statics |
