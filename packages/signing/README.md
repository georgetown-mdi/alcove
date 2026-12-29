# @alcove/signing

A party's signing identity: the ML-DSA-87 keys, the certificate that states them, and the signing part of a configuration. The receipts it signs are `@alcove/records`'s, and keeping the identity on disk is `@alcove/party-files`'s. It uses `@alcove/crypto-primitives`, `@alcove/document-schema`, `@alcove/errors`, `@alcove/linkage-terms` and `@alcove/untrusted-text`.

The package ships TypeScript source with no build step of its own, imported one module at a time (`@alcove/signing/signingIdentity`). It never imports `@alcove/core`. `src/testing/` holds test material more than one workspace's tests use.

## Tests

```sh
npm test -w packages/signing
```
