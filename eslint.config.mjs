import tseslint from "typescript-eslint";
import webConfig, {
  layerDirectionBans,
  linkageComparisonChokepointBan,
  nodeBuiltinImportBan,
  productDirectoryBans,
  rawRowsAccessBan,
  sharedImportPathBans,
  sharedSyntaxBans,
} from "./apps/web/eslint.config.js";
import {
  BROKER_LIBRARY_MODULES,
  RELAY_LIBRARY_MODULES,
  libraryModulesBesides,
  crossWorkspaceImportBans,
  noBareRootLoglevelEmit,
  noBareStringLengthBound,
  noRegexInToMatchObject,
} from "./eslint.boundaries.mjs";
import declaredImports from "./eslint.declared-imports.mjs";
import outsidePaths from "./eslint.outside-paths.mjs";
import relativeImport from "./eslint.relative-imports.mjs";
import {
  OUTSIDE_TEST_SUFFIX,
  libraryPackageDirs,
  WEB_RULE_PACKAGES,
  librarySourceDirs,
} from "./scripts/lib/libraryPackages.mjs";

const LIBRARY_SOURCES = librarySourceDirs().map((dir) => `${dir}/**/*.ts`);

// The services that listen on the internet. Their module lists
// (eslint.boundaries.mjs) match package names, so a path is refused separately.
const SERVICE_PACKAGES = [
  "packages/peerjs-broker",
  "packages/sftp-relay",
  "packages/websocket-relay",
  "packages/websocket-service",
];

function scopeToDir(dir, configs, extensions = "ts,tsx,js,jsx") {
  return configs.map((config) => {
    if (config.ignores && !config.files) return config;
    const files = config.files
      ? config.files.map((f) => `${dir}/${f}`)
      : [`${dir}/**/*.{${extensions}}`];
    // A block's own `ignores` are relative to its config file exactly as `files`
    // are, so they are scoped with them: left bare, the exemption a block carves
    // out of its own `files` matches nothing here and the block applies to the
    // file it was written to spare.
    if (!config.ignores) return { ...config, files };
    return {
      ...config,
      files,
      ignores: config.ignores.map((f) => `${dir}/${f}`),
    };
  });
}

// The operator-facing display sinks this repo emits diagnostics through: the
// `console` methods, and a loglevel logger reached through the receivers used in
// the library and cli/src -- a `log`/`logger` local, a `.log`/`.logger` field, a
// `deps.log()` accessor, or a getLogger(...) call emitted on directly.
const OPERATOR_DISPLAY_SINK =
  "CallExpression:matches(" +
  [
    "[callee.object.name='console']",
    "[callee.object.name=/^(log|logger)$/][callee.property.name=/^(trace|debug|info|warn|error)$/]",
    "[callee.object.property.name=/^(log|logger)$/][callee.property.name=/^(trace|debug|info|warn|error)$/]",
    "[callee.object.callee.property.name=/^(log|logger)$/][callee.property.name=/^(trace|debug|info|warn|error)$/]",
    "[callee.object.callee.name=/^getLogger(ForVerbosity)?$/][callee.property.name=/^(trace|debug|info|warn|error)$/]",
  ].join(", ") +
  ")";

// The CLI's terminal prompts, operator-facing sinks beside the console and
// logger calls above: a question and a prompt-stream line reach the operator's
// terminal the same way a console line does, escaped by the call site because
// neither escapes what it is handed (apps/cli/src/util/prompt.ts). Matched as a
// bare call, which is how every apps/cli/src call site reaches them.
const OPERATOR_PROMPT_SINK =
  "CallExpression[callee.name=/^(writePromptLine|promptConfirm|promptFreeText)$/]";

// Every sink the display bans below reach: what a diagnostic is emitted
// through, and what a question is asked on, which take the same escape.
const OPERATOR_FACING_SINKS = [OPERATOR_DISPLAY_SINK, OPERATOR_PROMPT_SINK];

// The three ways a raw error reaches display text: reading `.message` off it,
// coercing it (String(err), `${err}`, or handing the value straight to the
// sink), and the two message accessors -- the library's exported `errorMessage`
// and the `errMessage` local the file-sync modules define.
const RAW_ERROR_RENDER =
  "MemberExpression[property.name='message'], " +
  "CallExpression[callee.name=/^(String|errorMessage|errMessage)$/], " +
  "Identifier[name=/^(e|err|error|cause)$|(Err|Error)$/]";

// Positions a value can occupy on its way into a sink call. Each is a DIRECT
// child of its enclosing node, which is what makes the ban precise: escaping
// wraps the value in sanitizeErrorForDisplay / sanitizeForDisplay, so a
// correctly escaped value puts that CallExpression in the position instead and
// the raw shape sits one level deeper, where this does not look.
const SINK_VALUE_POSITIONS = [
  "> .arguments",
  "TemplateLiteral > .expressions",
  "BinaryExpression[operator='+'] > .left",
  "BinaryExpression[operator='+'] > .right",
  "ConditionalExpression > .consequent",
  "ConditionalExpression > .alternate",
  "ArrowFunctionExpression > .body",
];

// Ban rendering a raw error at an operator-facing sink. Escaping happens at ONE
// altitude -- the sink -- so a fragment interpolated into an Error message is
// composed raw and sanitizeErrorForDisplay escapes the whole rendered chain
// once. That leaves the sink as the only place the escape can be omitted, and an
// omission there is silent: a partner-controlled error message carries the
// server's or the peer's bytes, so `log.warn(err.message)` puts ANSI, CR/LF,
// bidi overrides and confusables straight on the operator's terminal or into a
// --log-file.
//
// The selectors match the raw error where it sits directly in a sink argument:
// a `.message` read, a `String`/`errorMessage`/`errMessage` call, or a bare
// error-named identifier, each also inside a template literal, a ternary branch,
// or an arrow-function body. They do NOT follow a value through an intermediate
// local (`const m = errorMessage(err); log.warn(m)`), a method call on the
// message, or a container the sink unpacks -- a check that did would need the
// taint analysis TypeScript has no way to run. This bans the shapes a
// contributor writes by habit; it is not a proof that no raw error can reach a
// sink.
//
// Coverage is first-party source only. A dependency that writes the file
// descriptor itself -- ssh2-sftp-client's "Global ... listener" console lines --
// reaches the terminal without passing through any call this can see; the CLI
// integration console sentinel is the backstop for that half, and it is
// best-effort (see its module header).
const RAW_ERROR_AT_SINK_MESSAGE =
  "Do not render a raw error at an operator-facing sink: pass it through sanitizeErrorForDisplay(err) (an error instance, cause chain included) or sanitizeForDisplay(text) (a single string fragment). A partner- or server-controlled error message reaches the terminal and any --log-file verbatim otherwise, carrying ANSI, CR/LF, bidi and confusable bytes. A value that is provably not error text: eslint-disable-next-line with a one-line justification.";
const noRawErrorAtDisplaySink = SINK_VALUE_POSITIONS.flatMap((position) =>
  OPERATOR_FACING_SINKS.map((sink) => ({
    selector: `${sink} ${position}:matches(${RAW_ERROR_RENDER})`,
    message: RAW_ERROR_AT_SINK_MESSAGE,
  })),
);

// The other half of the single-altitude escaping rule the sink ban above holds:
// the composition side. A Displayable is a string that has already crossed the
// display boundary, and an Error is not a display sink -- sanitizeErrorForDisplay
// escapes the whole rendered chain once where it is shown -- so a Displayable
// composed into an Error message or cause is escaped a second time there, and
// every literal backslash the fragment holds reaches the operator doubled again.

/**
 * Every exported function declaring a `Displayable` return type in the package
 * and CLI sources, pinned by
 * scripts/eslint-displayable-error-argument-ban.test.mjs, which fails naming one
 * this list is missing. Matched as the call and tagged-template
 * shapes that produce the value, not as an identifier: the brand lives in the
 * type system and this config runs no TypeScript program, so the producing call
 * is the one shape the text alone can name.
 */
export const DISPLAYABLE_PRODUCERS = [
  "sanitizeForDisplay",
  "redactAndSanitizeForDisplay",
  "renderOperatorSuppliedText",
  "renderOperatorSuppliedSpanText",
  "redactAndRenderOperatorSuppliedText",
  "redactAndRenderWarning",
  "shownOperatorText",
  "shownPath",
  "displayText",
  "firstPartyNote",
  "reproductionMismatchCauses",
  "describeDecodeError",
  "displayPartyIdentity",
  "redactAndDisplayPartyIdentity",
  "nameInQuotes",
  "cleaningChangeSentences",
  "renderDialedBroker",
  "payloadReceiveTakenNotice",
  "matchedFieldEntry",
  "inDisplayQuotes",
  "shownSentence",
  "withoutAskingPartner",
  "withinPartBound",
  "compactFieldTypeLabel",
  "recordTermsSetAsideSentence",
  "recordedRunSentences",
];
const DISPLAYABLE_PRODUCER_PATTERN = DISPLAYABLE_PRODUCERS.join("|");
const DISPLAYABLE_VALUE = [
  `CallExpression[callee.name=/^(${DISPLAYABLE_PRODUCER_PATTERN})$/]`,
  `CallExpression[callee.property.name=/^(${DISPLAYABLE_PRODUCER_PATTERN})$/]`,
  "TaggedTemplateExpression[tag.name='displayText']",
  "TaggedTemplateExpression[tag.property.name='displayText']",
].join(", ");

// What composes an error's text: the constructor of any Error class (the
// built-ins and every subclass in packages/errors/src/errors.ts, each named
// `...Error`), and the two composers that fold labelled fragments into a cause
// chain -- chainDetailCauses (packages/errors/src/errors.ts), which builds one
// Error per fragment, and fittedCauseLink
// (packages/file-sync/src/transportOperationBounds.ts), whose result is
// one such fragment.
const ERROR_TEXT_COMPOSITION = [
  "NewExpression[callee.name=/Error$/]",
  "NewExpression[callee.property.name=/Error$/]",
  "CallExpression[callee.name=/^(chainDetailCauses|fittedCauseLink)$/]",
  "CallExpression[callee.property.name=/^(chainDetailCauses|fittedCauseLink)$/]",
].join(", ");

// The sink positions -- their direct-child shape holds here for the reason given
// above -- plus the two an error composition adds: the array a cause-chain
// composer takes its fragments in, and the `cause` property of an error's
// options object.
const ERROR_TEXT_POSITIONS = [
  ...SINK_VALUE_POSITIONS,
  "ArrayExpression > .elements",
  "Property[key.name='cause'] > .value",
];

// As with the sink ban, this matches the escaped value where it sits in the
// composition and does not follow it through an intermediate -- a local
// (`const text = sanitizeForDisplay(v); throw new Error(text)`), a property, a
// function returning `string`, a container the composition unpacks -- which
// needs the taint analysis no checker runs. It bans the shape written by habit;
// the brand is what makes a declared display FIELD unfillable from the raw form.
const noDisplayableAsErrorArgument = ERROR_TEXT_POSITIONS.map((position) => ({
  selector: `:matches(${ERROR_TEXT_COMPOSITION}) ${position}:matches(${DISPLAYABLE_VALUE})`,
  message:
    "Do not compose an already-escaped Displayable into an Error: an Error is not a display sink, so sanitizeErrorForDisplay escapes the whole rendered chain once where it is shown and this fragment reaches the operator escaped twice, every literal backslash doubled again. Compose the raw string instead (rawDecodeErrorDescription beside describeDecodeError; the unescaped value elsewhere). An error text no display boundary ever renders: eslint-disable-next-line with a one-line justification.",
}));

// The same boundary read from the operator's side: a CLI message that names
// the OPERATOR's own path composes it through the mark, so the display sink
// shows the path as they typed it instead of escaping every separator and
// handing back a path they cannot copy into a command
// (packages/untrusted-text/src/operatorSuppliedText.ts).
//
// A path is recognized by NAME, which is the only origin evidence text alone
// holds -- this config runs no TypeScript program. Three shapes, all of them
// how apps/cli/src names a path it took from the command line or from the
// operator's configuration: an identifier or property ENDING in Path, File,
// Dir, Directory or Folder, with or without a trailing s and with or without a
// trailing Arg or Args, or one of those words alone, which reaches configPath
// and identityFileArg; one OPENING with path, file, dir, directory or folder,
// followed by s, name or names or nothing, and then a capital or the end of
// the name, which reaches pathValue, fileName, filename and dirPath; and the
// bare words target and input, with or without a trailing s and with or
// without a trailing Arg or Args, which a positional or flag argument takes
// its name from. A name outside all three -- output, destination,
// source -- is not reached, so what this holds is the shape it can recognize
// and not every operator path (docs/spec/DISPLAY_ESCAPE.md,
// display-sanitization escape format).
//
// The name says nothing about WHO CHOSE the bytes, so a value a partner or a
// server named -- a remote listing's entry, a path out of an invitation -- is
// a match this rule is wrong about, and it takes the same one-line
// eslint-disable every other ban here does; the mark states origin and this
// only asks that the site state it.
const OPERATOR_PATH_NAME =
  "/((Path|File|Dir|Directory|Folder)s?(Args?)?$|^(path|file|dir|directory|folder)(s|name|names)?([A-Z]|$)|^(target|input)s?(Args?)?$)/";
const UNMARKED_OPERATOR_PATH = [
  `Identifier[name=${OPERATOR_PATH_NAME}]`,
  `MemberExpression[property.name=${OPERATOR_PATH_NAME}]`,
].join(", ");

// Both altitudes, matched where the raw name sits DIRECTLY in the position --
// the same shape the two bans above rest on. Marking wraps the name in
// operatorSuppliedText(...), which puts a CallExpression in the position and
// moves the name one level deeper, where this does not look.
const UNMARKED_OPERATOR_PATH_MESSAGE =
  "Mark an operator's own path where the message composes it: operatorSuppliedText(path) inside messageWithOperatorText`...`, kept on the error with keepOperatorSuppliedText, or shownPath(path) (packages/party-files/src/commandLine.ts) at a log, console, or prompt sink. Composed raw, the display escape doubles every separator and the operator cannot copy the path back into a command. A path a partner or a server chose, which keeps the escape: eslint-disable-next-line with a one-line justification.";
const noUnmarkedOperatorPath = [
  ...ERROR_TEXT_POSITIONS.map(
    (position) =>
      `:matches(${ERROR_TEXT_COMPOSITION}) ${position}:matches(${UNMARKED_OPERATOR_PATH})`,
  ),
  ...SINK_VALUE_POSITIONS.flatMap((position) =>
    OPERATOR_FACING_SINKS.map(
      (sink) => `${sink} ${position}:matches(${UNMARKED_OPERATOR_PATH})`,
    ),
  ),
].map((selector) => ({ selector, message: UNMARKED_OPERATOR_PATH_MESSAGE }));

// werift is loaded at the point of use (the deferred import in
// apps/cli/src/connection/webrtc/weriftPeer.ts), never statically: the CLI
// bundles to one CommonJS file whose external requires all run at startup, so
// a static load puts werift's cost on every invocation -- `alcove --version`
// included -- for a channel most runs never open. Measured on the built
// bundle: `alcove --version` fell from about 551 ms to about 250 ms once the
// import was deferred, roughly 0.3 s; re-measuring this tree's built bundle
// with a static import restored reproduces the same roughly 0.3 s delta.
// Type-only imports and re-exports carry no runtime cost and are exempt. A
// value re-export (`export { X } from "werift"`, `export * from
// "werift/nonstandard"`) reloads werift just as an import does, so the three
// selectors below cover a static import, a named re-export, and a blanket
// re-export alike. Subpaths are matched too: `werift/nonstandard` and its
// siblings pull the same tree in, so banning the bare specifier alone would
// leave the cost one specifier away.
const WERIFT_STATIC_LOAD_MESSAGE =
  'Import or re-export werift lazily (await import("werift")) rather than statically: a static load pulls it in on every CLI invocation, since the bundle\'s external requires all run at startup. `import type` / `export type` are exempt.';
const weriftStaticLoadBan = [
  'ImportDeclaration[source.value=/^werift(\\/.*)?$/][importKind!="type"]',
  'ExportNamedDeclaration[source.value=/^werift(\\/.*)?$/][exportKind!="type"]:has(ExportSpecifier[exportKind!="type"])',
  'ExportAllDeclaration[source.value=/^werift(\\/.*)?$/][exportKind!="type"]',
].map((selector) => ({ selector, message: WERIFT_STATIC_LOAD_MESSAGE }));

// What every apps/cli/src file is held to, the re-export shim included.
// Factored out because flat config REPLACES a rule's options rather than
// merging them, so each of the narrower blocks below -- the tree minus the
// files whose operator paths are not marked yet, and the shim's own block --
// has to re-carry these beside its own entries.
const cliSourceDisplayRestrictedSyntax = [
  ...weriftStaticLoadBan,
  noBareRootLoglevelEmit,
  ...noRawErrorAtDisplaySink,
  ...noDisplayableAsErrorArgument,
];

// The above plus the raw sensitive-parse ban, which the shim is outside of.
const cliSourceRestrictedSyntax = [
  {
    selector:
      "CallExpression[callee.object.name='YAML'][callee.property.name=/^(parse|parseDocument|parseAllDocuments)$/]",
    message:
      "Parse operator/credential files through apps/cli/src/sensitiveFile.ts (parseSensitiveYaml / editSensitiveYamlDocument); raw YAML.parse leaks source into errors and stderr. Non-sensitive parse: eslint-disable-next-line with a one-line justification.",
  },
  ...cliSourceDisplayRestrictedSyntax,
];

// What every library package's source is held to.
const librarySourceRestrictedSyntax = [
  {
    selector:
      "CallExpression[callee.object.name='YAML'][callee.property.name=/^(parse|parseDocument|parseAllDocuments)$/]",
    message:
      "Parse operator/credential files through packages/document-schema/src/sensitiveFile.ts (parseSensitiveYaml / editSensitiveYamlDocument); raw YAML.parse leaks source into errors and the warning channel. Non-sensitive parse: eslint-disable-next-line with a one-line justification.",
  },
  noBareRootLoglevelEmit,
  ...noRawErrorAtDisplaySink,
  ...noDisplayableAsErrorArgument,
  ...noBareStringLengthBound,
];

// The named-import route to the raw YAML parsers, closed across every library
// package's src/. Factored out so the narrower library block below that sets
// its own no-restricted-imports options can re-carry it.
const libraryYamlRawParserImportBan = {
  name: "yaml",
  importNames: ["parse", "parseDocument", "parseAllDocuments"],
  message:
    "Parse operator/credential files through packages/document-schema/src/sensitiveFile.ts; do not import yaml's raw parsers directly.",
};

const BINARYPACK_LIBRARY_IMPORT_MESSAGE =
  "Do not import peerjs-js-binarypack here: Alcove's encoder and the structural pre-scan implement the wire format themselves, and the library is only the oracle their differential suites compare against (docs/spec/WEBRTC_STACK.md).";

/** What the console's files may import: what its package.json declares, and its own files. */
const CONSOLE_IMPORTS = { workspace: "apps/console", aliases: ["@jobs/"] };

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "apps/web/eslint.config.js",
      "scratch/**",
      "research/**",
      ".claude/worktrees/**",
      "**/.rollup.cache/**",
      // The PSI engine's JavaScript: build and test tooling, and build output.
      // The next block lints the engine's TypeScript.
      "engine/**/*.{js,cjs,mjs}",
      // A checked-in Workflow script is a script BODY the harness runs with
      // `args`, `agent`, and `parallel` injected, ending in a top-level return
      // that no ES module parser accepts. Prettier formats these files; their
      // agent() model pins are checked by `npm run check:workflow-agent-models`
      // and their handling of `args` by `npm run check:workflow-args-resolve`,
      // and both are executed as function bodies by their colocated tests.
      ".claude/scripts/*-workflow.mjs",
    ],
  },
  {
    // apps/cli carries `mts` beside `ts` for its vitest config, which spells the
    // ESM extension for the reason its own header gives. A file matching no
    // block here is skipped by `eslint .` with a warning rather than an error,
    // so the extension has to be named or the config goes unlinted.
    files: [
      "packages/**/*.{ts,tsx}",
      "apps/cli/**/*.{ts,tsx,mts}",
      "engine/private_set_intersection/javascript/{src,custom_types}/**/*.ts",
    ],
    extends: tseslint.configs.recommended,
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          ignoreRestSiblings: true,
        },
      ],
    },
  },
  // The workspace-boundary bans for the trees this config governs, covering test
  // and build-config sources as well as src. The narrower blocks further down
  // re-carry the same groups alongside their own no-restricted-imports options,
  // since flat config replaces a rule's options rather than merging them.
  // apps/web's half lives in apps/web/eslint.config.js, which is the config
  // ESLint resolves for that subtree (see eslint.boundaries.mjs).
  {
    files: ["packages/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: crossWorkspaceImportBans.packages },
      ],
    },
  },
  {
    files: ["apps/cli/**/*.{ts,tsx,mts}"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: crossWorkspaceImportBans.cli },
      ],
    },
  },
  {
    // The Displayable-as-error-text ban over every tree this config governs,
    // tests included: a test that composes an error out of an escaped fragment
    // asserts on a rendering no operator ever sees, so it pins the wrong string
    // and reports the route healthy. The three narrower blocks below re-carry it
    // beside their own entries, since flat config replaces a rule's options
    // rather than merging them.
    //
    // The regex-in-toMatchObject ban rides here too: this is the one block that
    // covers the test trees of packages/ and apps/cli, and the narrower blocks
    // below are all src-only, so none of them needs to re-carry it. apps/web's
    // test tree takes it in apps/web/eslint.config.js.
    files: ["packages/**/*.{ts,tsx}", "apps/cli/**/*.{ts,tsx,mts}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...noDisplayableAsErrorArgument,
        noRegexInToMatchObject,
      ],
    },
  },
  {
    // Coverage: scripts/eslint-relative-import-extension.test.mjs.
    files: [
      ...libraryPackageDirs(),
      "packages/cli-contract",
      "packages/testkit",
    ].map((dir) => `${dir}/**/*.{ts,tsx}`),
    plugins: { "relative-import": relativeImport },
    rules: { "relative-import/file-extension": "error" },
  },
  // A library test that reads outside its package says so in its file name, which
  // makes CI run it whenever it runs the library tests. The stress and fuzz trees
  // are left out: no pull request chooses them by package.
  // Coverage: scripts/eslint-outside-paths.test.mjs.
  ...libraryPackageDirs().map((dir) => ({
    files: [`${dir}/test/**/*.ts`],
    ignores: [
      `${dir}/test/*${OUTSIDE_TEST_SUFFIX}`,
      `${dir}/test/stress/**`,
      `${dir}/test/fuzz/**`,
    ],
    plugins: { "outside-paths": outsidePaths },
    rules: { "outside-paths/outside-path": ["error", { workspace: dir }] },
  })),
  // A library package, a service or the CLI's machine interface imports only what
  // its package.json declares, and no other workspace by a path. Shipped source
  // takes the "dependencies" alone; everything else (tests, src/testing, tool
  // configs) takes the development ones too, its own and the root's.
  // Coverage: scripts/eslint-declared-imports.test.mjs.
  ...[
    ...libraryPackageDirs(),
    ...SERVICE_PACKAGES,
    "packages/cli-contract",
  ].flatMap((dir) => [
    {
      files: [`${dir}/**/*.{ts,tsx,js,jsx,mjs}`],
      plugins: { "declared-imports": declaredImports },
      rules: {
        "declared-imports/declared-import": [
          "error",
          { workspace: dir, rootDevDependencies: true },
        ],
      },
    },
    {
      files: [`${dir}/src/**/*.{ts,tsx,js,jsx,mjs}`],
      ignores: [`${dir}/src/testing/**`],
      rules: {
        "declared-imports/declared-import": [
          "error",
          { workspace: dir, devDependencies: false },
        ],
      },
    },
  ]),
  {
    // Force all parsing of operator config and credential files (alcove.yaml,
    // .alcove.key, the signing identity) through the single hardened chokepoint.
    // The chokepoint now lives in packages/document-schema/src/sensitiveFile.ts (promoted
    // from the CLI); apps/cli/src/sensitiveFile.ts is a thin re-export the CLI
    // call sites import. The raw parsers leak source bytes -- a credential -- into
    // errors (YAML/JSON throw messages, parseDocument's doc.errors and
    // deferred-alias toString) and stderr (YAML's non-fatal warnings). Routing
    // through the chokepoint closes every channel in one place; banning the raw
    // calls here stops a new reader silently reopening any of them. The CLI's
    // re-export shim is exempt from this whole block (it owns no raw calls but
    // mirrors the boundary), so the display and operator-path bans it IS held to
    // are re-carried in its own block below; tests are exempt too. A genuinely
    // non-sensitive parse (e.g. parsing a command's JSON output) opts out with
    // an eslint-disable-next-line carrying a one-line why. The glob is the one
    // the operator-path block below carries, so a source spelling either ESM
    // extension is held to both bans rather than to one of them.
    files: ["apps/cli/src/**/*.{ts,tsx,mts}"],
    ignores: ["apps/cli/src/sensitiveFile.ts"],
    // Fail CI on a stray or rule-silencing disable so the ban cannot be quietly
    // turned off on a genuinely sensitive parse (a bare `eslint .` only warns).
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "no-restricted-syntax": ["error", ...cliSourceRestrictedSyntax],
      // Close the named-import bypass (`import { parse } from "yaml"`); the
      // chokepoint imports the YAML default, so this never hits legitimate code.
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "yaml",
              importNames: ["parse", "parseDocument", "parseAllDocuments"],
              message:
                "Parse operator/credential files through apps/cli/src/sensitiveFile.ts; do not import yaml's raw parsers directly.",
            },
          ],
          patterns: crossWorkspaceImportBans.cli,
        },
      ],
      // no-restricted-properties (a property-access ban, not a CallExpression
      // selector) so the ban also catches an alias, a computed access, and a
      // destructure -- same form as the library packages' ban below.
      "no-restricted-properties": [
        "error",
        {
          object: "JSON",
          property: "parse",
          message:
            "Parse credential files through apps/cli/src/sensitiveFile.ts (parseSensitiveJson); raw JSON.parse can echo a leading span of the source. Non-sensitive parse: eslint-disable-next-line with a one-line justification.",
        },
      ],
    },
  },
  {
    // The unmarked-operator-path ban, over every CLI source: it re-carries the
    // block above's entries because flat config replaces a rule's options
    // rather than merging them, and it names no file it covers, so a source
    // added later is held to it without an edit here. The re-export shim is
    // ignored here and takes its own block below, which holds it to this ban
    // without the raw-parse ban it is exempt from.
    files: ["apps/cli/src/**/*.{ts,tsx,mts}"],
    ignores: ["apps/cli/src/sensitiveFile.ts"],
    // Every block carrying this ban carries the setting too, so a file one of
    // them matches and another ignores still fails on a stray or rule-silencing
    // disable -- one left past the site it excused would exempt a sink from a
    // rule it already satisfies, and a bare `eslint .` only warns.
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "no-restricted-syntax": [
        "error",
        ...cliSourceRestrictedSyntax,
        ...noUnmarkedOperatorPath,
      ],
    },
  },
  {
    // The re-export shim, held to every ban the block above carries except the
    // raw sensitive-parse one: the two blocks above both ignore it, so this is
    // where its entries are stated.
    files: ["apps/cli/src/sensitiveFile.ts"],
    // The block that carries this setting for the rest of apps/cli/src ignores
    // the shim, so it is restated here rather than inherited.
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "no-restricted-syntax": [
        "error",
        ...cliSourceDisplayRestrictedSyntax,
        ...noUnmarkedOperatorPath,
      ],
    },
  },
  {
    // The bare-root-logger emit ban also covers every library package's src,
    // which runs inside the CLI integration workers; cli/src gets the same
    // selector folded into its no-restricted-syntax block above. Separate block because flat config
    // replaces (does not merge) a rule's options across blocks, and cli/src
    // already owns a no-restricted-syntax block for the sensitive-parse ban.
    //
    // This block also forces all parsing of untrusted JSON (a partner wire
    // frame, a transport-controlled file, an invitation token) through the
    // single chokepoint in packages/untrusted-text/src/boundedJson.ts, which
    // structurally bounds the body before JSON.parse so a pathological object or
    // array cannot drive the parser into an uncatchable, process-terminating
    // abort. Banning the raw access here stops a new reader silently reopening
    // the crash at a fresh parse site.
    //
    // And it bans the raw YAML parsers: sensitiveFile.ts is the
    // secret-redacting chokepoint (parseSensitiveYaml /
    // editSensitiveYamlDocument), and the same ban that guards apps/cli/src and
    // apps/web/src guards the libraries, which hold it and most config readers:
    // a raw YAML.parse leaks source bytes (a credential) into its error and
    // warning channels. The two chokepoint modules
    // are exempt (each owns its raw parser); tests are not matched. A genuinely
    // trusted/non-sensitive parse opts out with an eslint-disable-next-line
    // carrying a one-line why.
    //
    // And it bans a bare string length bound: the libraries' schemas count a
    // length in UTF-16 code units, as the web app's do in their own blocks
    // (noBareStringLengthBound in eslint.boundaries.mjs states what it reaches).
    files: LIBRARY_SOURCES,
    ignores: [
      "packages/untrusted-text/src/boundedJson.ts",
      "packages/document-schema/src/sensitiveFile.ts",
    ],
    // Fail CI on a stray or rule-silencing disable so the ban cannot be quietly
    // turned off on an untrusted parse (a bare `eslint .` only warns).
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "no-restricted-syntax": ["error", ...librarySourceRestrictedSyntax],
      // Close the named-import bypass (`import { parse } from "yaml"`); the
      // chokepoint imports the YAML default, so this never hits legitimate code.
      "no-restricted-imports": [
        "error",
        {
          paths: [libraryYamlRawParserImportBan],
          patterns: crossWorkspaceImportBans.packages,
        },
      ],
      // no-restricted-properties (a property-access ban, not a CallExpression
      // selector) so the ban catches not just a direct `JSON.parse(...)` call
      // but also an alias `const p = JSON.parse`, a computed `JSON['parse']`,
      // and a destructured `const { parse } = JSON`. It does NOT catch
      // a renamed JSON object (`const J = JSON; J.parse(...)`) or
      // `globalThis.JSON.parse`: those need value-flow analysis, not a
      // syntactic shape, and are left to review. The runtime is clean --
      // the chokepoint owns the package's only JSON.parse -- so this ban is
      // regression-prevention, not a live hole.
      "no-restricted-properties": [
        "error",
        {
          object: "JSON",
          property: "parse",
          message:
            "Parse untrusted JSON (a partner frame, transport file, or invitation token) through packages/untrusted-text/src/boundedJson.ts (parseBoundedJson); it structurally bounds the body before JSON.parse so a pathological object/array cannot crash the parser. A trusted parse: eslint-disable-next-line with a one-line justification.",
        },
      ],
    },
  },
  {
    // The files a party keeps, read and written for the CLI and the console:
    // the paths in their messages are the operator's, so the ban on an
    // unmarked one that apps/cli/src is held to covers them.
    files: ["packages/party-files/src/**/*.ts"],
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "no-restricted-syntax": [
        "error",
        ...librarySourceRestrictedSyntax,
        ...noUnmarkedOperatorPath,
      ],
    },
  },
  {
    // The two chokepoint modules the block above exempts, held to the string
    // length bound and the Displayable composition ban: their exemption is from
    // the raw-parse, display-sink and root-logger bans (each owns the raw parser
    // one of them names), and a length bound written in either counts code units
    // like every other bound in a library package. A block of its own,
    // re-carrying the Displayable entries the packages-wide block sets for them,
    // because flat config replaces a rule's whole options across blocks.
    files: [
      "packages/untrusted-text/src/boundedJson.ts",
      "packages/document-schema/src/sensitiveFile.ts",
    ],
    // Fail CI on a stray or rule-silencing disable, as the block above does for
    // the rest of the tree (a bare `eslint .` only warns).
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "no-restricted-syntax": [
        "error",
        ...noDisplayableAsErrorArgument,
        ...noBareStringLengthBound,
      ],
    },
  },
  {
    // Alcove's BinaryPack encoder and the structural pre-scan never import the
    // library they are differentially tested against, so a test comparing
    // either with it compares two implementations rather than one with itself.
    // Re-carries the library block's entries, since flat config
    // replaces a rule's options. A dynamic import() is not matched.
    // Coverage: scripts/eslint-binarypack-library-import-ban.test.mjs.
    files: [
      "packages/webrtc/src/binaryPackEncode.ts",
      "packages/connection/src/binaryPackBounds.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            libraryYamlRawParserImportBan,
            {
              name: "peerjs-js-binarypack",
              message: BINARYPACK_LIBRARY_IMPORT_MESSAGE,
            },
          ],
          patterns: [
            ...crossWorkspaceImportBans.packages,
            {
              group: ["peerjs-js-binarypack/**"],
              message: BINARYPACK_LIBRARY_IMPORT_MESSAGE,
            },
          ],
        },
      ],
    },
  },
  {
    // The signaling broker's share of the three bans above. It reaches their
    // chokepoints through its `@alcove/untrusted-text` dependency, so unlike
    // the library and CLI blocks it carves out no exemption of its own: it owns
    // no chokepoint.
    //
    // The untrusted-JSON ban is the one with a live adversary behind it: the
    // broker's `socket.on("message")` handler parses bytes any unauthenticated
    // internet client can send -- the signaling server runs under `/api/` gated
    // only by the well-known default key -- and a process-terminating parser
    // abort there ends rendezvous for every peer rather than for one session.
    // parseBoundedJson bounds a body structurally before JSON.parse sees it; the
    // `ws` maxPayload cap is the byte half of the same control
    // (docs/spec/SIGNALING_SERVER_BOUNDS.md).
    //
    // The raw-error ban applies because the diagnostics sink writes a peer's own
    // error text to the operator's log, and the YAML ban because a config reader
    // added here would leak source bytes exactly as one in the library would.
    //
    // packages/websocket-service takes this block too, since the broker runs
    // it; the relay block below restates the rules for the files the relays
    // alone read.
    files: [
      "packages/peerjs-broker/src/**/*.ts",
      "packages/websocket-service/src/**/*.ts",
    ],
    // Fail CI on a stray or rule-silencing disable so the ban cannot be quietly
    // turned off on an untrusted parse (a bare `eslint .` only warns).
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.object.name='YAML'][callee.property.name=/^(parse|parseDocument|parseAllDocuments)$/]",
          message:
            "Parse operator/credential files through @alcove/document-schema/sensitiveFile (parseSensitiveYaml / editSensitiveYamlDocument); raw YAML.parse leaks source into errors and the warning channel. Non-sensitive parse: eslint-disable-next-line with a one-line justification.",
        },
        ...noRawErrorAtDisplaySink,
        ...noDisplayableAsErrorArgument,
      ],
      // Close the named-import bypass (`import { parse } from "yaml"`); the
      // chokepoint imports the YAML default, so this never hits legitimate code.
      //
      // The library pattern beside it holds this workspace to the library modules
      // that reach no package (BROKER_LIBRARY_MODULES in eslint.boundaries.mjs).
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "yaml",
              importNames: ["parse", "parseDocument", "parseAllDocuments"],
              message:
                "Parse operator/credential files through @alcove/document-schema/sensitiveFile; do not import yaml's raw parsers directly.",
            },
          ],
          patterns: [
            ...crossWorkspaceImportBans.packages,
            libraryModulesBesides(
              BROKER_LIBRARY_MODULES,
              "BROKER_LIBRARY_MODULES",
            ),
          ],
        },
      ],
      // no-restricted-properties rather than a CallExpression selector, so the
      // ban also catches an alias, a computed access, and a destructure -- the
      // same form and the same limits as the library ban above.
      "no-restricted-properties": [
        "error",
        {
          object: "JSON",
          property: "parse",
          message:
            "Parse a peer's signaling frame through parseBoundedJson (@alcove/untrusted-text/boundedJson); it structurally bounds the body before JSON.parse so a pathological object/array cannot abort the broker every peer shares. A trusted parse: eslint-disable-next-line with a one-line justification.",
        },
      ],
    },
  },
  {
    // The WebSocket relay's share of the same bans, for the same reason as the
    // broker's: its hello handler parses text any internet client can send
    // before the proof is checked, and a parser abort there ends every pairing
    // the process holds. It reaches the chokepoints through its `@alcove/untrusted-text`
    // dependency and owns none.
    //
    // The library pattern holds this workspace to RELAY_LIBRARY_MODULES
    // (eslint.boundaries.mjs), as the broker is held to its own list. The SFTP
    // relay takes the same block: it also listens for any browser, and reaches
    // the libraries through the same modules.
    files: [
      "packages/websocket-relay/src/**/*.ts",
      "packages/sftp-relay/src/**/*.ts",
      "packages/websocket-service/src/{controlFrames,faultLatch,forwarding}.ts",
    ],
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.object.name='YAML'][callee.property.name=/^(parse|parseDocument|parseAllDocuments)$/]",
          message:
            "Parse operator/credential files through @alcove/document-schema/sensitiveFile (parseSensitiveYaml / editSensitiveYamlDocument); raw YAML.parse leaks source into errors and the warning channel. Non-sensitive parse: eslint-disable-next-line with a one-line justification.",
        },
        ...noRawErrorAtDisplaySink,
        ...noDisplayableAsErrorArgument,
      ],
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "yaml",
              importNames: ["parse", "parseDocument", "parseAllDocuments"],
              message:
                "Parse operator/credential files through @alcove/document-schema/sensitiveFile; do not import yaml's raw parsers directly.",
            },
          ],
          patterns: [
            ...crossWorkspaceImportBans.packages,
            libraryModulesBesides(
              RELAY_LIBRARY_MODULES,
              "RELAY_LIBRARY_MODULES",
            ),
          ],
        },
      ],
      "no-restricted-properties": [
        "error",
        {
          object: "JSON",
          property: "parse",
          message:
            "Parse a party's relay frame through parseBoundedJson (@alcove/untrusted-text/boundedJson); it structurally bounds the body before JSON.parse so a pathological object/array cannot abort the relay every pairing shares. A trusted parse: eslint-disable-next-line with a one-line justification.",
        },
      ],
    },
  },
  ...scopeToDir("apps/web", webConfig),
  // The packages the web app and the console server both load take the
  // web app's rules on top of the library ones. The two blocks after them state
  // the options both sides set for one rule, since flat config replaces a
  // rule's options: the package boundary ban stands in for the app's, and
  // refuses either app.
  ...WEB_RULE_PACKAGES.flatMap((dir) => scopeToDir(dir, webConfig)),
  {
    files: WEB_RULE_PACKAGES.map((dir) => `${dir}/**/*.ts`),
    rules: {
      "no-restricted-syntax": [
        "error",
        ...noDisplayableAsErrorArgument,
        noRegexInToMatchObject,
      ],
      "no-restricted-imports": [
        "error",
        { patterns: crossWorkspaceImportBans.packages },
      ],
    },
  },
  {
    files: WEB_RULE_PACKAGES.map((dir) => `${dir}/src/**/*.ts`),
    rules: {
      "no-restricted-syntax": [
        "error",
        ...sharedSyntaxBans,
        rawRowsAccessBan,
        ...layerDirectionBans,
        ...noRawErrorAtDisplaySink,
        ...noDisplayableAsErrorArgument,
      ],
      "no-restricted-imports": [
        "error",
        {
          paths: [...sharedImportPathBans, linkageComparisonChokepointBan],
          patterns: [
            ...crossWorkspaceImportBans.packages,
            ...productDirectoryBans,
            {
              ...nodeBuiltinImportBan,
              message:
                "This package is part of the browser bundle, where Node built-ins do not exist. Move the code that needs it into the console server (apps/console/src/jobs).",
            },
          ],
        },
      ],
    },
  },
  // The console takes the web app's rules, its type-aware ones included, on its
  // .mjs test programs as well. The blocks after them state what differs: the
  // console's own boundary ban, no `node:` ban, since none of its source reaches
  // a browser, and the rule that it imports only what its package.json declares.
  ...scopeToDir("apps/console", webConfig, "ts,tsx,js,jsx,mjs"),
  {
    files: ["apps/console/**/*.{ts,tsx,js,jsx,mjs}"],
    plugins: { "declared-imports": declaredImports },
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: crossWorkspaceImportBans.console },
      ],
      "declared-imports/declared-import": ["error", CONSOLE_IMPORTS],
    },
  },
  {
    files: ["apps/console/src/**/*.{ts,tsx,js,jsx,mjs}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...sharedSyntaxBans,
        rawRowsAccessBan,
        ...layerDirectionBans,
      ],
      "no-restricted-imports": [
        "error",
        {
          paths: [...sharedImportPathBans, linkageComparisonChokepointBan],
          patterns: [
            ...crossWorkspaceImportBans.console,
            ...productDirectoryBans,
          ],
        },
      ],
    },
  },
  {
    // The one place the console's import rule admits the web app: the tests
    // that check the server and the page's source together.
    files: ["apps/console/test/serverAndPage/**/*.{ts,tsx,js,jsx,mjs}"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: crossWorkspaceImportBans.consoleServerAndPage },
      ],
      "declared-imports/declared-import": [
        "error",
        {
          ...CONSOLE_IMPORTS,
          aliases: [
            ...CONSOLE_IMPORTS.aliases,
            "@components/",
            "@console/",
            "@exchange/",
            "@psi/",
            "@recurring/",
            "@utils/",
            "@web/",
          ],
          apps: ["apps/web"],
        },
      ],
    },
  },
);
