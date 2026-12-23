# @alcove/errors

Alcove's error classes, the annotations a failure carries to the command or page that reports it, and the links a message prints. It imports nothing.

The package ships TypeScript source with no build step of its own, imported one module at a time (`@alcove/errors/errors`). It never imports `@alcove/core`.

## Tests

```sh
npm test -w packages/errors
```
