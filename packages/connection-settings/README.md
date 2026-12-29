# @alcove/connection-settings

Where and how two parties connect: the schema of a configuration's connection block, SFTP and relay addresses, which signaling server address a run may dial, the SFTP library options a configuration may set, a relay provider's TURN settings, per-run party names, the default waits, and the network's HTTP proxy as `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` name it (`environmentProxy`, for Node only). Making the connection is `@alcove/connection`'s, `@alcove/file-sync`'s, `@alcove/relay`'s, `@alcove/webrtc`'s and the applications'. It uses `@alcove/crypto-primitives`, `@alcove/document-schema`, `@alcove/errors`, `@alcove/relay-protocol` and `@alcove/untrusted-text`.

The package ships TypeScript source with no build step of its own, imported one module at a time (`@alcove/connection-settings/connection`). It never imports `@alcove/core`. `src/testing/` holds test material more than one workspace's tests use.

## Tests

```sh
npm test -w packages/connection-settings
```
