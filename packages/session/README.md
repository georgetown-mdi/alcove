# @alcove/session

The secured session two parties hold: the key exchange, authentication by the shared secret, the connection that encrypts every message, the shared secret's rotation and its history, and the key file that stores it. Reading and writing the file is the applications'. It uses `@alcove/connection`, `@alcove/connection-settings`, `@alcove/crypto-primitives`, `@alcove/document-schema`, `@alcove/errors`, `@alcove/failure-causes` and `@alcove/untrusted-text`.

The package ships TypeScript source with no build step of its own, imported one module at a time (`@alcove/session/auth`). It never imports `@alcove/core`. `src/testing/` holds test material more than one workspace's tests use.

## Tests

```sh
npm test -w packages/session
```
