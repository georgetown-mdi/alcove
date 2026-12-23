# @alcove/relay-protocol

What the WebSocket relay, its registrar and their clients all speak: the two proofs, the rendezvous roles and the relay's close codes.

`src/testing/` holds the proofs every checker must refuse.

The package ships TypeScript source with no build step of its own, imported one module at a time (`@alcove/relay-protocol/websocketRelayProof`). It never imports `@alcove/core`.

## Tests

```sh
npm test -w packages/relay-protocol
```
