# @alcove/exchange

One exchange, from prepared data to result: agreeing on the terms, the matching phase, the payload, and the signed receipt. Its exchange record and receipt are `@alcove/records`'s, the rounds are `@alcove/psi`'s, and opening the connection is the applications'. It uses `@alcove/connection`, `@alcove/connection-settings`, `@alcove/crypto-primitives`, `@alcove/csv`, `@alcove/document-schema`, `@alcove/errors`, `@alcove/exchange-file`, `@alcove/failure-causes`, `@alcove/file-sync`, `@alcove/large-collections`, `@alcove/linkage-terms`, `@alcove/psi`, `@alcove/records`, `@alcove/session`, `@alcove/signing`, `@alcove/standardization` and `@alcove/untrusted-text`.

The package ships TypeScript source with no build step of its own, imported one module at a time (`@alcove/exchange/exchange`). `src/testing/` holds test material more than one workspace's tests use.

## Tests

```sh
npm test -w packages/exchange
npm run test:corpus -w packages/exchange   # the slow exhaustive sweeps
npm run test:stress -w packages/exchange   # the large-input cases
```
