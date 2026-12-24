# @alcove/linkage-terms

The linkage terms two parties agree on: their schema, the columns, keys and standardization steps they name, the regular-expression dialect a step may use, and the rules that refuse terms no exchange can run. Applying the steps to records is `@alcove/standardization`'s. It uses `@alcove/document-schema`, `@alcove/errors` and `@alcove/untrusted-text`.

The package ships TypeScript source with no build step of its own, imported one module at a time (`@alcove/linkage-terms/linkageTermsSchema`). It never imports `@alcove/core`. `src/testing/` holds test material more than one workspace's tests use.

## Tests

```sh
npm test -w packages/linkage-terms
```
