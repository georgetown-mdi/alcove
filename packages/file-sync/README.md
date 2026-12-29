# @alcove/file-sync

The transport for SFTP and shared folders: how two parties meet in a folder, name and publish their files, wait on each other, check the server's host key, and leave the folder clean. Opening the SFTP session or the folder is the applications', which pass in a client (`FileTransportClient`), and encrypting the messages is `@alcove/session`'s. It uses `@alcove/connection`, `@alcove/connection-settings`, `@alcove/crypto-primitives`, `@alcove/errors`, `@alcove/failure-causes` and `@alcove/untrusted-text`.

The package ships TypeScript source with no build step of its own, imported one module at a time (`@alcove/file-sync/fileSyncConnection`). It never imports `@alcove/core`. `src/testing/` holds test material more than one workspace's tests use.

## Tests

```sh
npm test -w packages/file-sync
```
