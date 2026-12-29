# @alcove/records

What a party keeps of an exchange: the exchange record, the agreed terms, the signed receipt, and the verification of each. The certificates and signatures are `@alcove/signing`'s, and writing the files is the applications'. It uses `@alcove/connection`, `@alcove/crypto-primitives`, `@alcove/csv`, `@alcove/document-schema`, `@alcove/errors`, `@alcove/large-collections`, `@alcove/linkage-terms`, `@alcove/signing` and `@alcove/untrusted-text`.

The package ships TypeScript source with no build step of its own, imported one module at a time (`@alcove/records/exchangeRecord`). It never imports `@alcove/core`.

## Tests

```sh
npm test -w packages/records
```
