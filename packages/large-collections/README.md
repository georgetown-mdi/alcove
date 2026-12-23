# @alcove/large-collections

Collections past the JavaScript engine's limit on a map's entries, and the pacer that yields to the event loop during long work. It imports nothing.

The package ships TypeScript source with no build step of its own, imported one module at a time (`@alcove/large-collections/shardedMap`). It never imports `@alcove/core`.

## Tests

```sh
npm test -w packages/large-collections
```
