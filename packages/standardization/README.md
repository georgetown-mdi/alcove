# @alcove/standardization

Turning a party's columns into the values linkage keys compare: the cleaning steps and the pipeline that runs them, the built-in linkage terms and standardization, the terms an acceptor mirrors from an invitation, and whether a party's data can meet the terms. The terms' own schema is `@alcove/linkage-terms`'s, and matching the values is `@alcove/core`'s. It uses `@alcove/csv`, `@alcove/document-schema`, `@alcove/errors`, `@alcove/large-collections`, `@alcove/linkage-terms` and `@alcove/untrusted-text`.

The package ships TypeScript source with no build step of its own, imported one module at a time (`@alcove/standardization/standardization`). It never imports `@alcove/core`.

## Tests

```sh
npm test -w packages/standardization
```
