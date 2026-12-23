# @noflo/fbp-protocol

FBP Protocol 2.0 over Reticulum: wire-format constants and codecs shared by [`@noflo/runtime`](../runtime), [`@noflo/runtime-client`](../runtime-client), and the [`@noflo/fbp-client`](../fbp-client) CLI.

Covers the whole opcode vocabulary, plus the announce app_data decode and the MsgPack frame primitives. The opcode vocabulary covers CRDT graph synchronization (`0x10` to `0x17`), the component registry's Two-Step Cache (`0x20` to `0x26`), telemetry pubsub and the `0xF0` flowtrace capture format, and execution control (`0x40` to `0x48`). Every codec encodes and decodes one frame type. Silence never carries semantics.

Isomorphic: plain ESM, no Node builtins, consumable in browsers under the no-build contract.

## License

EUPL-1.2
