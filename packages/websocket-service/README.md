# @alcove/websocket-service

What the signaling broker, the WebSocket relay, the SFTP relay and the console server share about serving WebSocket upgrades.
Pairing rules, broker state and message formats stay with each service.

Each module is imported by its own name; the package has no index.

| Module | What it holds |
| --- | --- |
| `standaloneRunner` | a standalone runner's diagnostic line, startup refusal and exit codes, and shutdown on a signal |
| `standaloneUpgradeBounds` | the header, request and idle bounds before an upgrade ([SIGNALING_SERVER_BOUNDS.md](../../docs/spec/SIGNALING_SERVER_BOUNDS.md#web-signaling-surface-bounds)) |
| `requestRefusal` | the answer to a plain request and to a refused upgrade |
| `forwarding` | forwarding between two sockets under a send window and a queue limit ([WEBSOCKET_RELAY.md](../../docs/spec/WEBSOCKET_RELAY.md#forwarding)) |
| `controlFrames` | the bound on the ping and pong frames a socket sends |
| `faultLatch` | one fault report for each key in each window |

The package ships TypeScript source with no build step of its own.
`standaloneRunner` reads `@alcove/core/untrusted-text` from core's `dist/`, so build core (`npm run build -w packages/core`) before running or testing it.

## Tests

```sh
npm test -w packages/websocket-service
```

The forwarding marks and the queued-message overhead are measured through the running relay, by the suites in `packages/websocket-relay/test`.
