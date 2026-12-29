# @alcove/webrtc

The WebRTC transport's wire and signaling: PeerJS's frames, their encoding, the bounds on reading them and the path a channel sends and reads them over, the peer ids two parties meet at, and where a web application's signaling server is. Opening a data channel is the applications', and relays are `@alcove/relay`'s. It uses `@alcove/connection`, `@alcove/connection-settings`, `@alcove/crypto-primitives`, `@alcove/document-schema`, `@alcove/errors`, `@alcove/relay-protocol` and `@alcove/untrusted-text`.

The package ships TypeScript source with no build step of its own, imported one module at a time (`@alcove/webrtc/peerjsWire`). It never imports `@alcove/core`. `src/testing/` holds test material more than one workspace's tests use.

## Tests

```sh
npm test -w packages/webrtc
```
