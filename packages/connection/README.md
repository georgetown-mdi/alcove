# @alcove/connection

The connection an exchange runs over, whatever the channel: the queued message connection every transport supplies, framing and the bounds on a frame's size and structure, the version hello, and the abort a party sends its partner. Encrypting the messages, and the file-sync and WebRTC transports, are `@alcove/core`'s and the applications'. It uses `@alcove/connection-settings`, `@alcove/crypto-primitives`, `@alcove/errors`, `@alcove/failure-causes` and `@alcove/untrusted-text`.

The package ships TypeScript source with no build step of its own, imported one module at a time (`@alcove/connection/messageConnection`). It never imports `@alcove/core`.

## Tests

```sh
npm test -w packages/connection
```
