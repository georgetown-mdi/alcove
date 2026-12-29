# @alcove/connection

The connection an exchange runs over, whatever the channel: the queued message connection every transport supplies, framing and the bounds on a frame's size and structure, the version hello, the abort a party sends its partner, the abort of a key exchange, and the frame that ends a run. Encrypting the messages is `@alcove/session`'s, and the transports are `@alcove/file-sync`'s, `@alcove/webrtc`'s and the applications'. It uses `@alcove/connection-settings`, `@alcove/crypto-primitives`, `@alcove/errors`, `@alcove/failure-causes` and `@alcove/untrusted-text`.

The package ships TypeScript source with no build step of its own, imported one module at a time (`@alcove/connection/messageConnection`). It never imports `@alcove/core`. `src/testing/` holds test material more than one workspace's tests use.

## Tests

```sh
npm test -w packages/connection
```
