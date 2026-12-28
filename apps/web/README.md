# alcove-web

The browser-based Alcove app: two parties run a one-off or recurring exchange, over WebRTC or over SFTP through an SFTP relay, from invitation links.

## Running from source

Most users do not need this: the hosted web app at [https://psi.alcoveproject.org](https://psi.alcoveproject.org) runs the same code with nothing to install. Run it from source to develop it or to try a change.

1. Clone this repository: `git clone https://github.com/georgetown-mdi/alcove.git` and `cd` into it.
2. Install Node.js 26 or later, with npm.
   * On a Mac: install [Homebrew](https://brew.sh/) and run `brew install node`.
   * Elsewhere, see [the Node.js download page](https://nodejs.org/en/download/package-manager/all), and check that `node --version` reports 26 or later: a distribution's own package can be older.
3. From the repository root, run `npm install`.
4. From the repository root, start the development server:

   ```sh
   npm run dev
   ```

   This builds `packages/core` and starts the coordination server two browsers connect through, beside the web app. Run from `apps/web` alone, the web app starts without it and no exchange can connect.

5. Visit [http://localhost:3000](http://localhost:3000).

An invitation created on this server carries `localhost` as its address, so it only works on this device, and the share screen says so. To practice a full exchange, play both parties in two browser windows on the same machine, each with one of the files in [`test_data/`](../../test_data/).

## Source layout

`src/` holds the products and the layers below them. Each `@`-prefixed alias in
the list is registered in `vite.config.ts` (`srcAliases`); `tsconfig.json`
resolves them through its `@*` catch-all.

| Path               | Alias          | What it holds                                                                                                                              |
| ------------------ | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/exchange/`    | `@exchange`    | The one-off exchange: the steps, run, and models of the invite and accept screens both apps show                                           |
| `src/web/`         | `@web`         | What only the web app renders of it: its start, invite, accept, and verify screens, their run in the browser, and its `/direct` page       |
| `src/recurring/`   | `@recurring`   | The recurring-exchange manager: the saved list, the managed run surface, schedules                                                         |
| `src/console/`     | `@console`     | What only the console build renders: the quick exchange screen, the mount file pickers, SFTP authoring, the server-job settings cards      |
| `src/psi/`         | `@psi`         | The protocol and run models, React-free, with a subdirectory per feature below                                                             |
| `src/components/`  | `@components`  | React pieces more than one product renders                                                                                                 |
| `src/utils/`       | `@utils`       | Configuration and generic helpers                                                                                                          |
| `src/styles/`      | `@styles`      | The design tokens and the stylesheet the screens share                                                                                     |
| `src/routes/`      |                | Route entries, which compose the products                                                                                                  |

`src/psi/` keeps the exchange itself at its top level and gives each feature
beside it a subdirectory: `managed/` (the recurring-exchange records, store,
schedule and runs), `jobClient/` (the browser's client of the console server's
job API), `transport/` (WebRTC rendezvous, the peer connection and its waits),
`authoring/` (invitation authoring) and `workers/` (the CSV, coverage and PSI
workers with their controllers).

The console's page is built from this source, and its server is an application of
its own, [`apps/console`](../console/README.md). This app imports nothing from
it. What the two share is in packages: the server's HTTP contract
([`@alcove/console-job-api`](../../packages/console-job-api/README.md)), the
command lines an operator is shown
([`@alcove/printed-run-commands`](../../packages/printed-run-commands/README.md)),
what a page is served with
([`@alcove/page-serving`](../../packages/page-serving/README.md)) and the sample
files ([`@alcove/sample-data`](../../packages/sample-data/README.md)).

The direction runs one way: `src/components`, `src/psi` and `src/utils` sit
below the product directories and must not import from them, which is what
keeps the headless scheduled runner -- it enters through `src/psi` -- out of the
screens' graph. Three rules in `eslint.config.js` enforce it:
`no-restricted-imports` groups for static specifiers, a `no-restricted-syntax`
selector over every string-literal specifier with dynamic imports included, and
a third holding a dynamic import below the products to a plain string literal,
since a template literal or a concatenation names a module the other two cannot
read. `scripts/eslint-web-layer-direction.test.mjs` drives all three. A module
two layers need belongs in `src/psi` when it is React-free, in `src/components`
when it is not, and in `src/utils` when it is
neither.

Each app's own code is kept apart as well. The console's is `src/console/`. The
web app's is `src/web/`, `src/recurring/`, and its two `/saved` routes.
Everything else is shared. The
`app-code/keep-apart` rule (`eslint-rules/app-code-apart.mjs`) refuses an import
from one app's code to the other's, and from shared code to either, type-only
and dynamic imports included; it does not read a worker's `new URL(...)` or
`import.meta.glob`. Shared code may import `src/psi/jobClient/`, and
the web app's own code may not. The config names each exception by file and by
what it may import, the routes that choose a screen by the build variable among
them, and the rule reports one that is not needed.
`scripts/eslint-web-app-code-apart.test.mjs` drives it.

## Generated route tree

`src/routeTree.gen.ts` is written by the TanStack Router codegen, which the router plugin in `vite.config.ts` runs whenever anything loads that config -- the dev server or a vitest run. The hosted and console builds write their own copies under `.tanstack/` and leave this one alone.
It is checked in deliberately: typecheck, lint, build, and the test suites all read it, so a fresh clone works with no generation step in front of them.

Adding, renaming, or removing a route file therefore changes two files.
Refresh the generated one with any web tooling, or with the cheapest invocation on its own, and commit the result alongside the route:

```sh
npm exec --workspace apps/web -- vitest list --project unit --filesOnly
```

`npm run check:routetree` guards the checked-in copy, on every pull request and locally.
It regenerates with the generator the lockfile pins, compares byte for byte, and restores the working-tree copy either way, so a stale file fails the build instead of resurfacing as an unrelated modification in a branch that touched no route.

## Hosted static build

`npm run build -w apps/web` writes the hosted app as a static site to `dist/hosted/`; no hosted server is built.
`npm run build:console -w apps/web` writes the console's page to `../console/dist/console/`, where the console server finds it.
It is the single-page client `src/hostedClient.tsx`, with one document per path in the app-shell worker's `SHELL_ROUTES`.
Which assets each document links and why the build writes no `_redirects` or root `404.html`: [docs/notes/hosted-static-build.md](../../docs/notes/hosted-static-build.md).

## Erasable syntax in the config's import graph

`vite.config.ts` is evaluated with no transform in front of it by Vite's `configLoader: "native"` and by a plain `node` import, both of which hand it to Node's strip-only type stripping.
That erases type annotations and nothing else, so a TypeScript construct needing code generated for it -- a constructor parameter property, an `enum`, a non-`declare` `namespace`, an `import x = require(...)` alias -- is refused outright with `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`.

The refusal is a parse error in whichever module carries the construct, so it applies to everything the config imports, transitively -- including the package source it reaches (`packages/page-serving/src/serverConfig.ts`).
Write erasable syntax there: a parameter property becomes a field declaration plus an assignment in the constructor body.
Nothing else holds those modules to it, and typecheck, lint, and `vite build` all run a real TypeScript transform and so see none of it.

```sh
npm run check:web-config-native-load
```

That guards the property, on every pull request and locally.
It drives both load paths for real, and calibrates each against a control fixture first, so a loader that stopped being strip-only fails rather than passing silently.

## What the config may import

The image's builder stage copies this app's config, `src/` and `public/`, and no test tree (see the root `Dockerfile`), and the config loader bundles `vite.config.ts` rather than importing it.
Bundling resolves every literal specifier the file holds -- inside a dynamic `import()` as much as a static import, and whether or not the branch holding it is ever taken -- so one import of a test-tree module fails `npm run build:console -w apps/web` in the image while the dev server, vitest, typecheck and lint all stay green on a tree that has the file.

Reach anything outside that subset through a path built at runtime instead, as the config does for the live-webrtc leg's browser commands.

```sh
npm run check:web-config-image-load
```

That guards the property, on every pull request and locally.
It replays the builder stage's `COPY` instructions into a temporary tree and loads the real config there, calibrated first against a control config that imports the test tree, so a replication that stopped excluding it fails rather than passing silently.

## Running tests

```sh
npm run -w apps/web test
```
