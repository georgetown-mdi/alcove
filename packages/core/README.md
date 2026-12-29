# @alcove/core

The shared Alcove library consumed by the CLI and web apps. It is a workspace-internal package; the apps are its only consumers.

It is being divided into packages by subject. `@alcove/crypto-primitives`, `@alcove/errors`, `@alcove/large-collections`, `@alcove/untrusted-text`, `@alcove/relay-protocol`, `@alcove/document-schema`, `@alcove/linkage-terms`, `@alcove/csv`, `@alcove/connection-settings`, `@alcove/failure-causes`, `@alcove/standardization`, `@alcove/connection`, `@alcove/file-sync`, `@alcove/relay`, `@alcove/webrtc`, `@alcove/session`, `@alcove/psi`, `@alcove/signing` and `@alcove/records` have left it, and none of them imports it.

The package ships TypeScript source with no build step of its own: an import path names a file under `src/`, so `@alcove/core/config/invitation` is `src/config/invitation.ts`. There is no index file.

- `src/internal/` holds the modules only core uses. `exports` refuses them to every other package.
- `src/testing/` holds test material that more than one workspace's tests use ([docs/TESTING.md](../../docs/TESTING.md#shared-test-material)). `npm run check:internal-imports` refuses it in product code.

## Running tests

```sh
npm run -w packages/core test
```
