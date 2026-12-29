# @alcove/errors

Alcove's error classes, the annotations a failure carries to the command or page that reports it, the links a message prints, and the codes of a failed request. It imports nothing.

The package ships TypeScript source with no build step of its own, imported one module at a time (`@alcove/errors/errors`). It never imports `@alcove/core`.

## Tests

```sh
npm test -w packages/errors
```
