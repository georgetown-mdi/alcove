# @alcove/page-serving

What every server of Alcove's pages reads: the console server, the web app's development server, and the hosted build, which writes the headers for the static host.

Each module is imported by its own name; the package has no index.

| Module | What it holds |
| --- | --- |
| `serverConfig` | the port and log level a server reads from its environment |
| `securityHeaders` | the security headers every response takes, the `Content-Security-Policy` among them ([content-security-policy.md](../../docs/notes/content-security-policy.md)) |

The package ships TypeScript source with no build step of its own.
Node loads `serverConfig` directly when it loads `apps/web/vite.config.ts`, so its syntax must be erasable.

## Tests

```sh
npm test -w packages/page-serving
```

`apps/web/test/unit/utils/securityHeaders.test.ts` recomputes the hash the policy holds from the web app's color-scheme script.
