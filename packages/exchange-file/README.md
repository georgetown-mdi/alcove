# @alcove/exchange-file

The documents that set up an exchange: the exchange file, the invitation, and the terms update, with the schema of each and the reasons one is refused. Reading and writing the files is the applications', and running an exchange is `@alcove/exchange`'s. It uses `@alcove/connection-settings`, `@alcove/crypto-primitives`, `@alcove/csv`, `@alcove/document-schema`, `@alcove/errors`, `@alcove/failure-causes`, `@alcove/linkage-terms`, `@alcove/signing`, `@alcove/standardization` and `@alcove/untrusted-text`.

The package ships TypeScript source with no build step of its own, imported one module at a time (`@alcove/exchange-file/invitation`). `src/testing/` holds test material more than one workspace's tests use.

## Tests

```sh
npm test -w packages/exchange-file
```
