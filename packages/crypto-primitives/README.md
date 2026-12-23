# @alcove/crypto-primitives

Hashing, HMAC, key derivation, hex and constant-time comparison over WebCrypto. It imports nothing.

The package ships TypeScript source with no build step of its own, imported one module at a time (`@alcove/crypto-primitives/crypto`). It never imports `@alcove/core`.

## Tests

```sh
npm test -w packages/crypto-primitives
```
