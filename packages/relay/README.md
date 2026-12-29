# @alcove/relay

Reaching a partner through a relay: the credentials of a TURN or WebSocket relay, the requests to a TURN provider and to a relay's registrar, the check of the relays a configuration names, and the race between a direct and a relayed connection. What the relay and its clients say to each other is `@alcove/relay-protocol`'s, and dialing it is the applications'. It uses `@alcove/connection`, `@alcove/connection-settings`, `@alcove/crypto-primitives`, `@alcove/errors`, `@alcove/failure-causes`, `@alcove/relay-protocol` and `@alcove/untrusted-text`.

The package ships TypeScript source with no build step of its own, imported one module at a time (`@alcove/relay/relayFallback`). It never imports `@alcove/core`. `src/testing/` holds test material more than one workspace's tests use.

## Tests

```sh
npm test -w packages/relay
```
