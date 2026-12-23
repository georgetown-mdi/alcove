# @alcove/csv

Reading and writing the CSV files a party supplies and receives, and the rule for the delimiter it may name. It uses `@alcove/errors` and `@alcove/untrusted-text`.

The package ships TypeScript source with no build step of its own, imported one module at a time (`@alcove/csv/file`). It never imports `@alcove/core`.

## Tests

```sh
npm test -w packages/csv
```
