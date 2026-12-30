// The lint rules both eslint config files apply. ESLint resolves the nearest
// config file for a subtree, so apps/web/eslint.config.js is what governs
// apps/web and the repo-root eslint.config.mjs governs the rest; a rule that
// has to hold in both places is written once here and imported by each. Flat
// config also replaces, rather than merges, a rule's options across blocks, so
// every block that sets one of these rules for a guarded tree must re-carry the
// whole option value -- another reason each lives in a named export rather than
// inline in one block.
//
// The cross-workspace import ban is the monorepo's dependency direction as a
// lint rule rather than a convention: apps consume packages, packages never
// consume apps, and no app reaches into another (CLAUDE.md).
//
// npm workspaces symlinks each workspace into the root node_modules, so the app
// package names `alcove` (apps/cli), `alcove-web` (apps/web) and
// `alcove-console` (apps/console) resolve as bare specifiers from anywhere in
// the tree: the ban covers those names, not only relative paths.
//
// Two relative shapes reach another workspace, and each needs its own group.
// A path that climbs past `apps/` names it (`../../../apps/web/src/x`); the
// climb between two sibling apps never names `apps` at all
// (`../../web/src/x`). ESLint matches these groups gitignore-style: a `..` is
// an ordinary path segment, and `dir/**` matches only strictly beneath
// `dir`, so each shape carries the bare directory as its own pattern. The bare
// form is more than a text shape: apps/web declares a `main`, so `../../web`
// from apps/cli resolves to the app.
//
// The ban reads specifier text, never a resolved path: a climb into a directory
// literally named `web` under apps/cli (or `cli` under apps/web) is refused even
// though it stays inside its own app. Neither app has such a directory. If one
// appears, rename it or scope an eslint override to it -- the local climb and
// the cross-app climb are the same text, so a pattern that admits one admits
// the other. apps/web does have src/console, so its climb to apps/console is
// refused by the directories under that app (`../../console/src/x`).
//
// apps/console, the library packages and the services that listen on the internet
// also take the rule in eslint.declared-imports.mjs, which resolves the path and
// refuses a package the workspace does not declare.
//
// Scope: static import and export specifiers, which is every cross-workspace
// reference this repo writes. A specifier assembled at runtime and handed to a
// dynamic `import()` is invisible to any rule that matches on the specifier
// text, so this is a ban on the shapes a contributor writes, not a proof that
// the workspace graph is acyclic.

import { libraryPackageNames } from "./scripts/lib/libraryPackages.mjs";

const PACKAGE_MESSAGE =
  "a package must not import from an app: apps consume packages, never the reverse. Move the shared code into a packages/ workspace and import it from the app.";

const appMessage = (app) =>
  `${app} must not import from another app: the apps share code only through packages/. Move the shared code into the packages/ workspace whose subject it is.`;

const cliGroup = [
  "**/apps/cli",
  "**/apps/cli/**",
  "**/../cli",
  "**/../cli/**",
  "alcove",
];

const webGroup = [
  "**/apps/web",
  "**/apps/web/**",
  "**/../web",
  "**/../web/**",
  "alcove-web",
];

const consoleGroup = [
  "**/apps/console",
  "**/apps/console/**",
  "alcove-console",
];

/**
 * Cross-workspace import bans, keyed by the tree each one guards -- `packages`
 * covers every workspace under `packages/`, since the direction it enforces is
 * the same for all of them. Every value is a `no-restricted-imports` `patterns`
 * array.
 */
export const crossWorkspaceImportBans = {
  packages: [
    {
      group: ["**/apps/**", "alcove", "alcove-web", "alcove-console"],
      message: PACKAGE_MESSAGE,
    },
  ],
  cli: [
    {
      group: [
        ...webGroup,
        ...consoleGroup,
        "**/../console",
        "**/../console/**",
      ],
      message: appMessage("apps/cli"),
    },
  ],
  web: [
    {
      group: [
        ...cliGroup,
        ...consoleGroup,
        "**/../console/src/**",
        "**/../console/test/**",
      ],
      message: appMessage("apps/web"),
    },
  ],
  console: [
    { group: [...cliGroup, ...webGroup], message: appMessage("apps/console") },
  ],
  // The console's tests that load the page's source as well.
  consoleServerAndPage: [
    { group: cliGroup, message: appMessage("apps/console") },
  ],
};

/**
 * The library modules each service that listens on the internet may import, by
 * the name an import gives. A service's runtime closure is the set of
 * packages an advisory can force a redeploy of it over, and each module here
 * reaches none, which scripts/service-bundles.test.mjs holds by building every
 * one. The broker's list also covers packages/websocket-service, which it runs.
 */
export const BROKER_LIBRARY_MODULES = [
  "@alcove/untrusted-text/boundedJson",
  "@alcove/untrusted-text/sanitizeErrorForDisplay",
  "@alcove/untrusted-text/sanitizeForDisplay",
];
export const RELAY_LIBRARY_MODULES = [
  "@alcove/relay-protocol/relayRegistrarProof",
  "@alcove/relay-protocol/rendezvousRoles",
  "@alcove/relay-protocol/websocketRelayCloseCodes",
  "@alcove/relay-protocol/websocketRelayProof",
  "@alcove/untrusted-text/boundedJson",
];

/**
 * A `no-restricted-imports` pattern refusing every module of every library
 * package but `modules`. A `regex`, since a `group` cannot re-admit a file
 * under a folder it refuses. It matches package names; a path into another
 * workspace is refused by eslint.declared-imports.mjs.
 */
export const libraryModulesBesides = (modules, listName) => ({
  regex: `^(?!(?:${modules.join("|")})$)(?:${libraryPackageNames().join("|")})(?:/|$)`,
  message: `This process listens on the internet, so it imports only the library modules that reach no third-party package: ${modules.join(", ")}. Add another that reaches none to ${listName} in eslint.boundaries.mjs.`,
});

// Ban emitting through loglevel's bare root logger (the `logLibrary` default
// import). Two things hold only for a NAMED logger built through the library's
// getLogger / getLoggerForVerbosity. Its prefixed method is where private-key
// material is stripped out of string arguments and the `[timestamp] [LEVEL]
// [context]` prefix is added (packages/untrusted-text/src/logger.ts). And in source
// that runs inside the CLI integration workers, the suite's two leak-detection
// safety checks -- the console sentinel and the withCapturedLogs capture --
// observe named loggers only: a named logger binds the sentinel-wrapped console
// (and the capture interceptor) at getLogger time, whereas the eager capture
// install rebinds the root logger against the raw, pre-sentinel console
// (capturedLogs.setup.ts runs before the sentinel wraps console). A bare
// `logLibrary.<level>(...)` escapes both, so this rule is the executable form of
// the prose the eager-install ordering rests on -- "nothing emits through the
// bare root logger".
//
// Keying on the `logLibrary` identifier is exact in the library and cli/src, where
// the loglevel default is uniformly imported under that name and is never a
// named-logger variable. apps/web binds its named loggers to `log`, and closes
// the alias route -- the loglevel default imported under any other name -- with
// the import ban in apps/web/eslint.config.js.
/** A `no-restricted-syntax` entry banning `logLibrary.<level>(...)`. */
export const noBareRootLoglevelEmit = {
  selector:
    "CallExpression[callee.object.name='logLibrary'][callee.property.name=/^(trace|debug|info|warn|error)$/]",
  message:
    "Do not emit through the bare root logger (logLibrary.<level>()): a root emit skips the context prefix and the private-key redaction the library's prefixed logger applies, and the CLI integration console sentinel and withCapturedLogs capture see named loggers only, so it escapes both leak-detection checks. Use getLogger / getLoggerForVerbosity; logLibrary is for setLevel / levels / getLogger only.",
};

/**
 * How many intermediate calls the string-bound ban below reaches through
 * between `z.string()` and the bound. esquery has no repetition operator, so
 * each depth is a selector of its own and the reach is finite.
 * scripts/eslint-bare-string-bound-ban.test.mjs scans the guarded trees for the
 * longest chain they write and fails once it grows near enough this reach that
 * a bound written at its end would sit past it.
 */
export const STRING_BOUND_CHAIN_REACH = 8;

// Ban a bare `.max()`, `.length()`, or `.min()` above 1 on a `z.string()`
// chain. Zod counts code POINTS from 4.5.0 on, and every hand-written length
// predicate on partner-supplied content counts UTF-16 code units, so a bare
// ceiling admits a value of astral characters those predicates refuse -- the
// shared check that counts code units is `maxCodeUnits`
// (packages/document-schema/src/maxCodeUnits.ts), and
// packages/exchange/test/lengthBoundUnitParity.test.ts drives the schema
// bounds and the predicates against one corpus. A `.min(1)` floor is exempt
// because a string holds at least one code unit exactly when it holds at least
// one code point, and a `.min(0)` floor refuses nothing.
//
// The bound is matched where the receiver chain roots at `z.string()`, through
// up to STRING_BOUND_CHAIN_REACH intermediate calls, which covers a bound
// appended after `.trim()`, `.min(1)`, `.check(...)` or `.regex(...)`. A chain
// longer than that reach is NOT reported, nor is a bound applied to a schema
// held in a variable or reached through a computed member
// (`z.string()["max"](n)`): neither shape ties the bound to a string schema by
// text alone, and this config runs no TypeScript program. The root is keyed on
// the identifier `z`, which both zod import spellings in these trees bind.
// scripts/eslint-bare-string-bound-ban.test.mjs pins each of those, reach
// included, because a selector that stops matching keeps reporting zero.
const BARE_STRING_BOUND_MESSAGE =
  "Count a string length bound in UTF-16 code units: write a ceiling as .check(maxCodeUnits(n)) (packages/document-schema/src/maxCodeUnits.ts), and a floor above 1 or an exact length as a check of its own over value.length. Zod's .max(), .min() and .length() count code points, so a bare bound accepts a value of astral characters that the hand-written predicates sharing the ceiling refuse. A bound no predicate shares: eslint-disable-next-line with a one-line justification.";

/**
 * `no-restricted-syntax` entries banning a bare string length bound, one per
 * chain depth and bound shape.
 */
export const noBareStringLengthBound = Array.from(
  { length: STRING_BOUND_CHAIN_REACH + 1 },
  (_unused, depth) => {
    const root = `callee.object${".callee.object".repeat(depth)}`;
    const stringChain = `[${root}.callee.object.name='z'][${root}.callee.property.name='string']`;
    return [
      `CallExpression[callee.property.name=/^(max|length)$/]${stringChain}`,
      `CallExpression[callee.property.name='min']:not([arguments.0.value<=1])${stringChain}`,
    ];
  },
)
  .flat()
  .map((selector) => ({ selector, message: BARE_STRING_BOUND_MESSAGE }));

// Ban a regex literal as a value inside a `toMatchObject` argument. The matcher
// treats a RegExp value as an object with no own enumerable keys, so it matches
// as an empty subset and `toMatchObject({ message: /re/ })` passes whatever the
// message is.
// `expect.stringMatching(/re/)` inside the object, or `rejects.toThrow(/re/)`
// where only the message is asserted, tests the pattern. A regex that is the
// argument of another call (`expect.stringMatching(/re/)`) is not a property
// value and is not matched; nor is one in the received value, outside the
// argument list.
export const noRegexInToMatchObject = {
  selector:
    "CallExpression[callee.property.name='toMatchObject'] > :matches(ObjectExpression, ArrayExpression) :matches(Property, ArrayExpression) > Literal[regex], CallExpression[callee.property.name='toMatchObject'] > ArrayExpression > Literal[regex]",
  message:
    "A regex value inside toMatchObject matches as an empty subset, so it passes whatever the received value is. Write expect.stringMatching(/re/) in its place, or rejects.toThrow(/re/) where the assertion checks only the message.",
};
