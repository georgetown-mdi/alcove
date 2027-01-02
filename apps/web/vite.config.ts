/// <reference types="vitest/config" />
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  SIGNALING_DISCOVERY_PATH,
  signalingDiscoveryDocumentSource,
} from "@alcove/webrtc/signalingDiscovery";
import { defineConfig, loadEnv } from "vite";
import logLibrary from "loglevel";
import { playwright } from "@vitest/browser-playwright";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import viteReact from "@vitejs/plugin-react";

import { loadServerConfig } from "@alcove/page-serving/serverConfig";

import { DEV_SIGNALING_PORT_ENV } from "./src/utils/devSignalingPort.ts";
import { defaultRelayConfigProblems } from "./src/utils/defaultRelayConfig.ts";

// Type-only imports, erased before either config loader resolves anything.
import type * as downloadNames from "./test/devServer/downloadCommands.ts";
import type * as liveWebrtcLeg from "./test/liveWebrtc/legCommands.ts";
import type * as relayTls from "./test/devServer/relayTls.ts";
import type * as sshTarget from "./test/devServer/sshTargetCommands.ts";
import type { ConfigEnv, Plugin, ProxyOptions } from "vite";
import type { Vitest } from "vitest/node";

const config = loadServerConfig({ dotenv: true });

// Set by a vitest run, and by nothing a dev server or a build does.
const underVitest = !!process.env.VITEST;

// The Node half of the live CLI-to-browser WebRTC leg, registered as browser
// commands on the `live-webrtc` project below. It lives in the test tree, which
// the image's builder stage does not copy (Dockerfile), and the config loader
// BUNDLES this file: every literal specifier in it is resolved, a dynamic
// import's included, taken branch or not. Building the path at runtime leaves
// the loader nothing to resolve (scripts/check-web-config-image-load.mjs).
const liveWebrtcLegCommands = underVitest
  ? (
      (await import(
        pathToFileURL(
          path.resolve(import.meta.dirname, "test/liveWebrtc/legCommands.ts"),
        ).href
      )) as typeof liveWebrtcLeg
    ).liveWebrtcLegCommands
  : {};

// The native sshd behind the SFTP relay that the browser SSH client cases
// dial, registered as browser commands on the `browser` project and loaded
// the way the leg's commands are above.
const sshTargetCommands = underVitest
  ? (
      (await import(
        pathToFileURL(
          path.resolve(
            import.meta.dirname,
            "test/devServer/sshTargetCommands.ts",
          ),
        ).href
      )) as typeof sshTarget
    ).sshTargetCommands
  : {};

// The names Chromium saves a page's downloads under, registered on the
// `browser` project and loaded the way the leg's commands are above.
const downloadCommands = underVitest
  ? (
      (await import(
        pathToFileURL(
          path.resolve(
            import.meta.dirname,
            "test/devServer/downloadCommands.ts",
          ),
        ).href
      )) as typeof downloadNames
    ).downloadCommands
  : {};

// The switch that has the test Chromium accept the certificate its WebSocket
// relays serve `wss` under, loaded the way the leg's commands are above.
const relayTlsLaunchArgs = underVitest
  ? (
      (await import(
        pathToFileURL(
          path.resolve(import.meta.dirname, "test/devServer/relayTls.ts"),
        ).href
      )) as typeof relayTls
    ).relayTlsLaunchArgs()
  : [];

logLibrary.setDefaultLevel(config.LOG_LEVEL);

// Vite resolution for the `@`-prefixed imports the app uses, shared so the
// inline vitest projects (which do not inherit the root `resolve`) resolve them
// too. tsconfig provides these via explicit `paths` plus a `@*` -> `./src/*`
// catch-all; `@psi` here stands in for that catch-all, which the unit project
// needs because its `src/psi` sources pull in `@utils/*`.
export const srcAliases = {
  "@components": path.resolve(import.meta.dirname, "src/components"),
  "@console": path.resolve(import.meta.dirname, "src/console"),
  "@exchange": path.resolve(import.meta.dirname, "src/exchange"),
  "@recurring": path.resolve(import.meta.dirname, "src/recurring"),
  "@styles": path.resolve(import.meta.dirname, "src/styles"),
  "@utils": path.resolve(import.meta.dirname, "src/utils"),
  "@web": path.resolve(import.meta.dirname, "src/web"),
  "@psi": path.resolve(import.meta.dirname, "src/psi"),
  "@theme": path.resolve(import.meta.dirname, "src/theme"),
  "@": path.resolve(import.meta.dirname, "src"),
};

/**
 * A page build's output options putting Zod and src/utils/zodJitless.ts in one
 * chunk. A chunk's imports run before its own code, so a jitless call left in
 * the entry chunk would run after every shared chunk had built its schemas and
 * let Zod probe `new Function`; in Zod's chunk it runs before any of them.
 */
export const zodJitlessChunkOutput = {
  codeSplitting: {
    groups: [
      {
        name: "zod",
        test: /(?:[\\/]node_modules[\\/]zod[\\/]|[\\/]src[\\/]utils[\\/]zodJitless\.ts$)/,
      },
    ],
  },
};

/**
 * The page builds' chunk-size warning limit, in kB. The entry chunk is
 * accepted: 543 kB minified in the hosted build and 541 kB in the console's,
 * measured 2026-12-23, almost all of it React, Mantine, and the router, which
 * every page needs. Vite has no limit per file, so this one is set just above
 * that chunk, and any other chunk that passes it still warns.
 */
export const pageChunkSizeWarningLimitKb = 560;

// The WASM PSI worker engine. It is imported only by src/psi/workers/psiCrypto.worker.ts, a
// `new Worker(new URL(...))` entry Vite's dependency scanner does not traverse, so it
// is not discovered at startup. Without pre-bundling it in `optimizeDeps.include`, the
// worker's first spawn triggers a dependency re-optimize and a full page reload
// mid-exchange -- which fails a browser test (the reloaded exchange errors) and reloads
// a `npm run dev` session. It must be listed on BOTH the browser test project (below)
// AND the dev server via the root `optimizeDeps` (further below), because the inline
// vitest projects do not inherit the root config -- the same reason srcAliases is
// duplicated. Dev/test only; the production build code-splits the worker and inlines
// its WASM, so `optimizeDeps` never affects `vite build`.
const psiWorkerWasmEngine = "@openmined/psi.js/psi_wasm_worker";

const browserSshStubs = path.resolve(
  import.meta.dirname,
  "src/psi/transport/browserSsh/stubs",
);

/**
 * The browser SSH client's stand-ins for three packages its SSH library
 * requires: `diffie-hellman`, called only for a finite-field key exchange the
 * client never offers; `node-rsa`, required undeclared on the library's Node
 * path; and `vscode-jsonrpc`, whose main entry cannot load in a browser, for
 * owned code covering the events and cancellation classes the library uses.
 * Every config that bundles for a browser puts these in its `resolve.alias`,
 * and the hosted and console build configs install `hosted/moduleGraphGuard.ts`,
 * which fails a build that bundles the real `diffie-hellman` anyway.
 */
export const browserSshDependencyAliases = [
  {
    find: /^diffie-hellman$/,
    replacement: path.join(browserSshStubs, "diffieHellman.ts"),
  },
  {
    find: /^node-rsa$/,
    replacement: path.join(browserSshStubs, "nodeRsa.ts"),
  },
  {
    find: /^vscode-jsonrpc$/,
    replacement: path.join(browserSshStubs, "vscodeJsonrpc.ts"),
  },
];

/** {@link srcAliases} in the array form `resolve.alias` takes beside regexes. */
export const srcAliasEntries = Object.entries(srcAliases).map(
  ([find, replacement]) => ({ find, replacement }),
);

/**
 * One `buffer` for the SSH library and the client's own code: both resolve it
 * from this app, where it is declared at the library's major version, rather
 * than the library's nested copy and the root's newer one.
 */
export const browserSshDedupe = ["buffer"];

// The SSH library modules src/psi/transport/browserSsh/sshLibrary.ts imports,
// and `io/sshProtocol`, whose sends test/browser/managedSftpSignIn.test.ts
// records, pre-bundled on the browser project, whose startup scan does not
// reach them.
const browserSshLibraryEntries = [
  "buffer",
  "@microsoft/dev-tunnels-ssh/algorithms/sshAlgorithms",
  "@microsoft/dev-tunnels-ssh/errors",
  "@microsoft/dev-tunnels-ssh/events/sshAuthenticatingEventArgs",
  "@microsoft/dev-tunnels-ssh/io/bigInt",
  "@microsoft/dev-tunnels-ssh/io/sshData",
  "@microsoft/dev-tunnels-ssh/io/sshProtocol",
  "@microsoft/dev-tunnels-ssh/messages/connectionMessages",
  "@microsoft/dev-tunnels-ssh/messages/transportMessages",
  "@microsoft/dev-tunnels-ssh/sshChannel",
  "@microsoft/dev-tunnels-ssh/sshClientSession",
  "@microsoft/dev-tunnels-ssh/sshSessionConfiguration",
  "@microsoft/dev-tunnels-ssh/streams",
];

// The features Playwright disables for test stability, in its own order. The
// installed package exports no entry point reaching them, so they are copied
// here and test/integration/chromiumDisableFeaturesSwitch.test.ts holds the
// copy against a real Chromium launch, failing on a bump that changes the list.
const playwrightDisabledFeatures = [
  "AvoidUnnecessaryBeforeUnloadCheckSync",
  "DestroyProfileOnBrowserClose",
  "HttpsUpgrades",
  "HttpsFirstBalancedModeAutoEnable",
  "LensOverlay",
  "MediaRouter",
  "PaintHolding",
  "SuppressFullscreenFromUnfocusedView",
  "ThirdPartyStoragePartitioning",
  "AvoidCorsURLLoaderRestartOnRedirect",
  "TcpPortRandomizationWin",
  "OptimizationHints",
  "NetworkTimeServiceQuerying",
  "AimEnabled",
  "PreconnectToSearch",
  "msForceBrowserSignIn",
  "msEdgeUpdateLaunchServicesPreferredVersion",
];

/**
 * The one --disable-features switch the browser projects launch with, and a
 * suite that launches Chromium itself for a live WebRTC connection. Chromium
 * keeps only the LAST --disable-features switch on a command line instead of
 * merging duplicates -- measured 2026-09-21 against the chromium playwright
 * 1.62.1 installs, where a switch after Playwright's own put the mDNS
 * obfuscation back on -- so the feature these projects need is composed into
 * Playwright's list rather than passed on a switch of its own.
 */
export const browserDisableFeaturesSwitch = `--disable-features=${[
  ...playwrightDisabledFeatures,
  "WebRtcHideLocalIpsWithMdns",
].join(",")}`;

/**
 * Refuses a `vite build` for the hosted profile (`VITE_DEPLOYMENT_PROFILE`
 * unset or `hosted`) when `VITE_SIGNALING_SERVER_URL` is unset or blank: the
 * app's own origin serves no signaling. `vite dev` and the console profile
 * fall back to the origin's `/api/`.
 */
export function requireHostedSignalingServer({
  command,
  mode,
}: Pick<ConfigEnv, "command" | "mode">): void {
  if (command !== "build") return;
  const env = loadEnv(mode, import.meta.dirname, "VITE_");
  if (env["VITE_DEPLOYMENT_PROFILE"] === "console") return;
  const signalingServerUrl = env["VITE_SIGNALING_SERVER_URL"] as
    string | undefined;
  if (signalingServerUrl === undefined || signalingServerUrl.trim() === "")
    throw new Error(
      "VITE_SIGNALING_SERVER_URL is not set. A hosted build needs the address of the standalone peer-coordination broker, because the app's own origin serves no signaling. Set it to the broker's ws: or wss: URL and rebuild.",
    );
}

/**
 * Refuses a `vite build` whose default relay variables the page would refuse
 * at load ({@link defaultRelayConfigProblems}): the TURN url or the registrar
 * set without the other, the WebSocket relay or the STUN url set without
 * both, any of them not a url of its kind, or a mode that is neither `opt-in`
 * nor `on`.
 */
export function requireValidDefaultRelay({
  command,
  mode,
}: Pick<ConfigEnv, "command" | "mode">): void {
  if (command !== "build") return;
  const env = loadEnv(mode, import.meta.dirname, "VITE_");
  const problems = defaultRelayConfigProblems(
    (env["VITE_DEFAULT_RELAY_TURN_URL"] ?? "").trim(),
    (env["VITE_DEFAULT_RELAY_REGISTRAR_URL"] ?? "").trim(),
    (env["VITE_DEFAULT_RELAY_WEBSOCKET_URL"] ?? "").trim(),
    (env["VITE_DEFAULT_RELAY_MODE"] ?? "").trim(),
    (env["VITE_DEFAULT_RELAY_STUN_URL"] ?? "").trim(),
  );
  if (problems.length > 0)
    throw new Error(
      `The default relay is misconfigured: ${problems
        .map(({ variable, message }) => `VITE_${variable} ${message}`)
        .join("; ")}. Correct the variables and rebuild.`,
    );
}

// The dev server mounts no broker, so its /api/ forwards to the standalone one.
// Dev only: `vite preview` and builds never install the proxy.
export function devSignalingProxy({
  command,
  isPreview,
}: Pick<ConfigEnv, "command" | "isPreview">): Record<string, ProxyOptions> {
  if (command !== "serve" || isPreview === true) return {};
  const raw = process.env[DEV_SIGNALING_PORT_ENV];
  if (raw === undefined || raw === "") return {};
  const port = /^\d{1,5}$/.test(raw) ? Number(raw) : Number.NaN;
  if (!(port >= 1 && port <= 65_535))
    throw new Error(
      `${DEV_SIGNALING_PORT_ENV} must be a port number from 1 to 65535; got ${JSON.stringify(raw)}`,
    );
  return { "/api/": { target: `http://127.0.0.1:${port}`, ws: true } };
}

/** Whether `vite dev` answers `request` with the hosted client's document: a
 * page navigation (a GET accepting HTML) to a path outside `/api/` whose last
 * segment names no file. */
export function isHostedDevDocumentRequest(request: {
  method?: string;
  url?: string;
  headers: { accept?: string };
}): boolean {
  const pathname = (request.url ?? "/").split("?", 1)[0] ?? "/";
  return (
    request.method === "GET" &&
    request.headers.accept?.includes("text/html") === true &&
    !pathname.startsWith("/api/") &&
    !path.posix.basename(pathname).includes(".")
  );
}

// The root index.html is the console client's document; `vite dev` answers a
// page request with the hosted client's instead, as the hosted build does.
function hostedDevDocument(): Plugin {
  return {
    name: "alcove-hosted-dev-document",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((request, _response, next) => {
        if (isHostedDevDocumentRequest(request))
          request.url = "/hosted/index.html";
        next();
      });
    },
  };
}

// The client's OWN_SIGNALING_PATH, which this config cannot import: the client
// module reads `import.meta.env` when it loads.
const DEV_OWN_SIGNALING_PATH = "/api/";

/**
 * The {@link SIGNALING_DISCOVERY_PATH} document `vite dev` serves: the server
 * `setting` names when it is set, else the dev page's own origin `host` at
 * `/api/`, the server the dev client dials without a setting.
 */
export function devSignalingDiscoveryDocument(
  setting: unknown,
  host: string,
  secure: boolean,
): string {
  const configured = typeof setting === "string" ? setting.trim() : "";
  return signalingDiscoveryDocumentSource(
    configured !== ""
      ? configured
      : `${secure ? "wss" : "ws"}://${host}${DEV_OWN_SIGNALING_PATH}`,
  );
}

/**
 * Serves {@link SIGNALING_DISCOVERY_PATH} from `vite dev`, as the hosted build
 * writes it (hosted/signalingDiscoveryFile.ts), so `alcove invite` given the
 * dev server's address dials the server the dev page uses.
 */
export function devSignalingDiscoveryFile(): Plugin {
  return {
    name: "alcove-dev-signaling-discovery-file",
    apply: "serve",
    configureServer(server) {
      const setting: unknown = server.config.env["VITE_SIGNALING_SERVER_URL"];
      const secure = Boolean(server.config.server.https);
      server.middlewares.use((request, response, next) => {
        const pathname = (request.url ?? "/").split("?", 1)[0];
        const host = request.headers.host;
        if (
          (request.method !== "GET" && request.method !== "HEAD") ||
          pathname !== SIGNALING_DISCOVERY_PATH ||
          host === undefined
        ) {
          next();
          return;
        }
        response.setHeader("content-type", "application/json");
        response.end(devSignalingDiscoveryDocument(setting, host, secure));
      });
    },
  };
}

const DEPENDENCY_RELOAD_FAILURE =
  "The dev server reloaded the page during a test run (usually because Vite re-optimized a dependency), so a test on that page may have failed because of the reload. Re-run, and if it repeats add the dependency Vite names above to optimizeDeps.include in the browser project in apps/web/vite.config.ts, then remove apps/web/node_modules/.vite.";

// Fails a browser run in which the dev server sent the test page a full-reload
// message, which the dependency optimizer does when it re-optimizes. Watch mode is left out,
// since a file change there sends the same message.
function failOnDependencyReload(): Plugin {
  let vitest: Vitest | undefined;
  let reported = false;
  return {
    name: "alcove-fail-on-dependency-reload",
    apply: "serve",
    configureVitest(context) {
      vitest = context.vitest;
    },
    configureServer(server) {
      const hot = server.environments.client.hot;
      const send = hot.send;
      hot.send = (...args: Array<unknown>) => {
        const [payload] = args;
        if (
          !reported &&
          vitest !== undefined &&
          !vitest.config.watch &&
          typeof payload === "object" &&
          payload !== null &&
          (payload as { type?: unknown }).type === "full-reload"
        ) {
          reported = true;
          vitest.state.catchError(
            new Error(DEPENDENCY_RELOAD_FAILURE),
            "Unhandled Error",
          );
        }
        Reflect.apply(send, hot, args);
      };
    },
  };
}

export default defineConfig((configEnv) => {
  requireHostedSignalingServer(configEnv);
  requireValidDefaultRelay(configEnv);
  return {
    // Under Vitest, no HTML fallback: it answers a component's unrouted
    // `/api/` fetch with index.html, whose pre-transform pulls the whole route
    // tree into the dependency optimizer mid-run and reloads every open test.
    appType: underVitest ? "custom" : "spa",
    server: {
      host: "127.0.0.1",
      port: config.PORT,
      proxy: devSignalingProxy(configEnv),
    },
    test: {
      // Run-level, not per-project: vitest reads these once for the run rather
      // than per project, so every project below -- and every project added
      // later -- is covered without registering anything of its own.
      //
      // The prerequisite guard names (and, in CI, fails on) an environment tool
      // a suite would otherwise skip over silently. The reporter names every
      // skipped test at the end of the run, so a leg that quietly stopped
      // running is visible rather than folded into a count.
      globalSetup: [
        "../../scripts/lib/realTmpdir.mjs",
        "./test/requireTestPrerequisites.ts",
      ],
      reporters: [
        "default",
        "../../scripts/lib/skippedLegReporter.mjs",
        "../../scripts/lib/jsonReportReporter.mjs",
      ],
      silent: "passed-only",
      // Coverage is an informational REPORT, produced on demand by `npm run
      // coverage` (see package.json), never a gate: there is deliberately NO
      // `thresholds` line (see CONTRIBUTING.md, Coverage). The script runs the
      // unit (node) and browser (real Chromium) projects together and merges
      // their results, so the component, live-exchange, and consent-gate paths
      // exercised only in the browser no longer read as near-zero. Browser
      // coverage is folded into this default run rather than kept a separate
      // opt-in because the report is on-demand and never gates: its cost is
      // paid only when asked for, with no CI stability bar to protect.
      // The integration project stays out: it is a black-box HTTP suite that
      // fetches separately-spawned servers and imports no src, so under
      // --coverage it measures the empty runner process, not the server.
      // Capturing the console server's entry and route code is feasible -- run
      // the spawned server under NODE_V8_COVERAGE and merge its profile -- but
      // low-value: a bespoke merge step outside Vitest's model, to cover thin
      // entry and route glue whose behavior the integration suite already
      // asserts end-to-end. So it is out of scope, not a deferred gap.
      coverage: {
        provider: "v8",
        // text -> terminal summary; html + lcov -> browsable/tooling report
        // under coverage/.
        reporter: ["text", "html", "lcov"],
        // Confine the denominator to product source: the test/ suite, fixtures,
        // and this config are all siblings of src/, so scoping include here
        // keeps them out of the report.
        include: ["src/**"],
        // vitest applies its own default excludes (node_modules, the config,
        // test files) on top of these, so list only the code that lives inside
        // src/ but is not hand-written product code.
        exclude: [
          // TanStack Router codegen (routeTree.gen.ts).
          "**/*.gen.ts",
        ],
      },
      projects: [
        {
          test: {
            include: [
              "test/unit/**/*.{test,spec}.ts",
              "test/**/*.unit.{test,spec}.ts",
            ],
            name: "unit",
            environment: "node",
            // Above the default so a CPU-bound case still finishes when other
            // suites share the machine.
            testTimeout: 10_000,
          },
          resolve: { alias: srcAliases },
        },
        {
          test: {
            include: [
              "test/integration/**/*.{test,spec}.ts",
              "test/**/*.integration.{test,spec}.ts",
            ],
            name: "integration",
            environment: "node",
            // requireProdBuild runs FIRST: it fails the project when the built
            // server the suites drive is absent, before the dev server is paid
            // for. It is scoped to this project -- the `browser` project below
            // shares the dev-server setup and needs no production build.
            globalSetup: [
              "./test/integration/requireProdBuild.ts",
              "./test/devServer/globalSetup.ts",
            ],
          },
        },
        {
          test: {
            include: ["test/interop/**/*.{test,spec}.ts"],
            name: "interop",
            environment: "node",
            // The cross-runtime suite: a real `alcove` child process meeting a
            // party built from this app's own exchange modules. A project of its
            // own rather than a file in `integration`, because it needs neither
            // the production server build nor the dev server that project's
            // globalSetup pays for -- its whole world is a temporary directory.
            //
            // A test here is a whole exchange: a rendezvous, a key exchange, and
            // a PSI round per linkage key, with a cold-started Node process
            // loading a WASM engine on one side -- and the arm that pins the web
            // path's AEAD refusal additionally waits out the CLI party's peer
            // budget. The default 5s bounds none of that, and the real deadlines
            // are the ones the file sets: each party's peer budget, and a hard
            // per-invocation kill on the child.
            testTimeout: 180_000,
            globalSetup: ["../../packages/testkit/src/requireCliBuild.ts"],
          },
          resolve: { alias: srcAliases },
        },
        {
          test: {
            include: [
              "test/browser/**/*.{test,spec}.{ts,tsx}",
              "test/**/*.browser.{test,spec}.{ts,tsx}",
            ],
            name: "browser",
            // A case's driver calls slow evenly with CPU load: across four full
            // runs at a load average of 30 to 51 on 10 cores, eight cases on
            // vitest's 15 s browser default ran past it, the slowest at 23.9 s.
            // 36 s is a 1.5x margin over that; a case measured slower sets its own.
            testTimeout: 36_000,
            // How long an `expect.poll`, `vi.waitFor` or `vi.waitUntil` waits
            // where the call states no limit; Vitest's 1 s runs out on a loaded
            // machine. Under `testTimeout`, so a wait that fails reports what
            // it waited for. A bare `expect.element` does not read this: it
            // waits for what is left of the test's own time.
            expect: { poll: { timeout: 10_000 } },
            // The same broker and dev-server setup as the integration project,
            // so a cold `test:browser` is green, and a WebSocket relay.
            globalSetup: [
              "./test/devServer/globalSetup.ts",
              "./test/devServer/websocketRelay.ts",
            ],
            // A suite's tests share one page, whose session storage would otherwise
            // carry an invitation one test minted into the next test's file step.
            setupFiles: [
              "./test/browser/clearSessionStorage.ts",
              "./test/browser/longerWaits.ts",
            ],
            browser: {
              // These suites name a locator by a substring of the element's
              // rendered accessible name, which vitest's default exact
              // matching rejects.
              locators: { exact: false },
              // invitedPSI opens a real WebRTC DataConnection between two
              // same-machine peers that configure no STUN/TURN (hermetic -- see
              // invitedPSI.test.ts), so a loopback host candidate is the only way
              // they can connect. Chromium otherwise obfuscates host candidates
              // as `.local` mDNS names that do not resolve in containers/CI (no
              // mDNS responder), leaving no usable candidate -- the connection
              // never opens and the exchange hangs. Disabling the mDNS
              // obfuscation exposes the real loopback host candidate so the peers
              // connect directly. Test browser only -- no effect on the dev
              // server or `npm run build`. The relay fallback suite dials its
              // relay over `wss`, under the certificate the last switch trusts.
              provider: playwright({
                launchOptions: {
                  args: [browserDisableFeaturesSwitch, ...relayTlsLaunchArgs],
                },
              }),
              headless: true,
              enabled: true,
              // Vitest's default viewport is phone-sized (414x896), below the
              // app's narrow cut-over (NARROW_VIEWPORT_MAX_WIDTH), which would
              // silently flip every suite into the narrow layout. Pin the
              // project to a wide desktop viewport so the wide layout is the
              // deterministic default; a narrow-layout test opts in with
              // page.viewport and restores this default afterwards.
              viewport: { width: 1280, height: 800 },
              instances: [{ browser: "chromium" }],
              commands: { ...sshTargetCommands, ...downloadCommands },
            },
          },
          // Component browser tests import app sources that use the `@`-prefixed
          // aliases (e.g. `@components/*`, `@psi/*`); like the unit project, the
          // browser project must resolve them since the inline projects do not
          // inherit the root `resolve`.
          resolve: {
            alias: [...srcAliasEntries, ...browserSshDependencyAliases],
            dedupe: browserSshDedupe,
          },
          // Pre-bundle the PSI worker engine here too: this project runs the tests
          // that spawn the crypto worker (exchangeLifecycle, psiCryptoWorker), and it
          // does not inherit the root `optimizeDeps`, so without this its first spawn
          // reloads the run on a cold optimizer cache (see psiWorkerWasmEngine).
          optimizeDeps: {
            include: [psiWorkerWasmEngine, ...browserSshLibraryEntries],
          },
          plugins: [failOnDependencyReload()],
        },
        {
          test: {
            include: ["test/liveWebrtc/**/*.{test,spec}.ts"],
            name: "live-webrtc",
            // The live CLI-to-browser leg: a real `alcove` process and a real
            // browser peer completing one WebRTC exchange through the
            // standalone broker. A project of its own, off every other script,
            // because it needs the built CLI and minutes of real ICE, DTLS and
            // WASM work per run -- it runs nightly rather than on a pull
            // request (.github/workflows/nightly_live_webrtc.yaml, and
            // docs/TESTING.md for why).
            //
            // It stands up no dev server: the broker it meets the CLI at is a
            // process of its own, on an origin that is NOT this page's, and the
            // leg's Node side starts it (test/liveWebrtc/legCommands.ts).
            testTimeout: 420_000,
            hookTimeout: 120_000,
            globalSetup: ["./test/liveWebrtc/requireFreshCliBuild.ts"],
            browser: {
              // The same substring locator matching as the browser project
              // above, for the same reason.
              locators: { exact: false },
              // The same loopback-candidate reasoning as the browser project
              // above: the two peers configure a public STUN list they cannot
              // reach here, so a host candidate is the only one that connects,
              // and Chromium otherwise obfuscates those as `.local` mDNS names
              // that do not resolve in a container. The relay case dials its
              // relay over `wss`, under the certificate the last switch trusts.
              provider: playwright({
                launchOptions: {
                  args: [browserDisableFeaturesSwitch, ...relayTlsLaunchArgs],
                },
              }),
              headless: true,
              enabled: true,
              instances: [{ browser: "chromium" }],
              // The broker and the `alcove` party the browser half cannot
              // spawn itself. Registered here because this is where vitest
              // takes them; the implementations are in the test tree.
              commands: liveWebrtcLegCommands,
            },
          },
          resolve: { alias: srcAliases },
        },
      ],
    },
    plugins: [
      tanstackRouter({
        target: "react",
        routesDirectory: path.join(import.meta.dirname, "src/routes"),
        generatedRouteTree: path.join(
          import.meta.dirname,
          "src/routeTree.gen.ts",
        ),
        autoCodeSplitting: true,
        codeSplittingOptions: { deleteNodes: ["ssr", "server", "headers"] },
      }),
      viteReact(),
      ...(underVitest ? [] : [hostedDevDocument()]),
      devSignalingDiscoveryFile(),
    ],
    resolve: {
      tsconfigPaths: true,
      alias: [...srcAliasEntries, ...browserSshDependencyAliases],
      dedupe: browserSshDedupe,
    },
    optimizeDeps: {
      // Pre-bundle the PSI worker engine for the dev server (`npm run dev`) so a first
      // exchange does not reload the page. The browser test project sets its own copy,
      // since inline vitest projects do not inherit this root config (see
      // psiWorkerWasmEngine).
      include: [psiWorkerWasmEngine],
    },
  };
});
