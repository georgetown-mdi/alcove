// eslint.config.js
import pluginRouter from "@tanstack/eslint-plugin-router";
import { tanstackConfig } from "@tanstack/eslint-config";
import appCodeApart from "./eslint-rules/app-code-apart.mjs";
import filledPrimaryContrastScope from "./eslint-rules/filled-primary-contrast-scope.mjs";
import {
  crossWorkspaceImportBans,
  noBareRootLoglevelEmit,
  noBareStringLengthBound,
  noRegexInToMatchObject,
} from "../../eslint.boundaries.mjs";

// The sensitive-file YAML-parse ban (shared by the broad block and the rawRows
// allowlist block, since flat config replaces -- does not merge -- a rule's options,
// so the allowlist block must re-carry it).
const sensitiveYamlParseBan = {
  selector:
    "CallExpression[callee.object.name='YAML'][callee.property.name=/^(parse|parseDocument|parseAllDocuments)$/]",
  message:
    "Parse config/credential or imported documents through @alcove/core's sensitive-file chokepoint (parseSensitiveYaml / parseSensitiveJson), not a raw YAML parser (it leaks source into errors).",
};

// The raw-YAML-parser import ban (shared by the src block and the linkage-compare
// block below, for the same replace-not-merge reason).
const rawYamlParserImportBan = {
  name: "yaml",
  importNames: ["parse", "parseDocument", "parseAllDocuments"],
  message:
    "Do not import yaml's raw parsers in the web app; route parsing through @alcove/core's parseSensitiveYaml / parseSensitiveJson (the shared sensitive-file chokepoint). yaml's `stringify` is allowed.",
};

// The root-logger import ban, over `src/`. loglevel's default export IS the root
// logger, so holding emission to core's named loggers means the browser bundle
// never binds it: every diagnostic line goes through `@alcove/core`'s getLogger,
// which adds the `[timestamp] [LEVEL] [context]` prefix and strips private-key
// material out of string arguments. The named exports stay available -- the
// client entry takes `setDefaultLevel`, and two config modules take the
// `LogLevel` type -- so this bans the binding that can emit and nothing else. The
// emit selector from eslint.boundaries.mjs bans the call shape as well, which is
// what covers a root logger reached without an import of its own.
// `vite.config.ts` sits outside every glob and keeps loglevel's own root logger
// for its build-time warnings; it never ships to the browser.
const rootLoglevelImportBan = {
  name: "loglevel",
  importNames: ["default"],
  message:
    "Do not import loglevel's default export in the web app: it is the root logger, whose emits skip the context prefix and the private-key redaction @alcove/core's getLogger installs. Emit through getLogger; import the named `setDefaultLevel` / `levels` for level configuration.",
};

// Hold the draft-side key compare at the one chokepoint that prunes
// explicitly-`undefined` optional properties first, src/psi/linkageComparison.ts
// (exempted below, since it is the module that calls the encoder). The encoder
// answers it by byte equality under the canonical encoding, which rejects an
// explicit `undefined` where it accepts an absent property -- and a draft is live
// objects the editor rebuilds, where a spread restates an unset property as
// `undefined`. So a direct import of the encoder reads a key that says exactly
// what an offered key says as a non-match, and the guided list loses the key's
// place and flag. The failure is silent at the call site, which is why the routing is a
// rule rather than a note in the module.
const linkageComparisonChokepointBan = {
  name: "@alcove/standardization/builtInLinkageTerms",
  importNames: ["encodeForComparison"],
  message:
    "Compare a draft's keys through src/psi/linkageComparison.ts (encodeKeyForComparison, re-exported from @psi/authoring/advancedInvite), not @alcove/standardization's strict encoder: it compares by canonical byte equality, which reads an explicitly-`undefined` optional property -- what a draft rebuild spreads in -- as a difference and silently drops the key's match.",
};

// The one message both halves of the fetched-body ban report: the `.json` property
// ban below and the `.text()` / `.arrayBuffer()` selector beside it.
const fetchedBodyReadMessage =
  "Read a fetched body through the bounded read in src/psi/jobClient/jobApiBody.ts (readBoundedJson / readJsonOrNull, under the cap the endpoint's answer needs): .json(), .text() and .arrayBuffer() each buffer whatever the server sends before anything measures it. A read of a locally chosen File, or one that needs no cap: eslint-disable-next-line with a one-line justification.";

// The `.text()` / `.arrayBuffer()` half of the fetched-body ban. Both methods
// buffer a whole body, and both are declared on `Response` and on `Blob`/`File`
// alike, so nothing in the syntax says which receiver a read has: the app reads a
// fetched body off a variable a selector cannot resolve, and reads an operator's
// locally chosen file off `file` and `source.file`.
//
// The two are told apart by the RECEIVER'S NAME, as an allowlist: a read passes
// only when the name immediately before the method is `file` or ends in `File`
// (`csvFile`, `receiptFile`) -- either as an identifier or as the last property of
// a member expression. Every other receiver is treated as a fetched body and
// refused. `profile.text()` is refused, since its `file` is lowercase and not a
// segment of its own; a File reached through a computed access (`files[0].text()`)
// is refused too, and takes an eslint-disable with its one-line why.
//
// The selector matches a MemberExpression rather than a CallExpression, so an
// alias (`const read = response.text;`) is refused on sight like the property ban's
// alias case. A destructure (`const { text } = response;`) is not a member
// expression and is outside its reach. The shapes it does and does not catch are
// pinned in scripts/eslint-web-json-parse-ban.test.mjs.
const fetchedBodyReadBan = {
  selector:
    "MemberExpression" +
    ":matches([property.name=/^(text|arrayBuffer)$/],[property.value=/^(text|arrayBuffer)$/])" +
    ":not([object.name=/^(file|.*File)$/])" +
    ":not([object.property.name=/^(file|.*File)$/])",
  message: fetchedBodyReadMessage,
};

// Confine reads of an acquired CSV's `rawRows` to the enumerated file-intake, draft,
// and coverage/preview consumers. The console acquires only a server-side profile
// (row count, date format, column samples) and never the rows, so its acquired shape
// exposes `rawRows` as a getter that throws in dev/test; this restriction is the
// static half of that backstop, catching a new `.rawRows` reader at lint time rather
// than at a stray runtime throw. A legitimate new consumer is added to
// `rawRowsConsumers` below (and reviewed), never silenced inline.
const rawRowsAccessBan = {
  selector: "MemberExpression[property.name='rawRows']",
  message:
    "Read `.rawRows` only in the enumerated consumers (see rawRowsConsumers in apps/web/eslint.config.js). The console acquired CSV has no rows (a throwing getter); author from the profiled rowCount / dateInputFormats / column samples instead. If this is a legitimate new rawRows consumer, add its file to rawRowsConsumers.",
};

// Every seat that hands the exchange driver an `onWarning` or `onNotice` slot (the
// latter carries the same relayed, partner-reachable text) must fold the
// message through `appendSanitizedRunWarning` (src/psi/runWarnings.ts), the one
// display boundary the console's run surfaces share. The manager's own preflight
// warnings are composed RAW precisely because that boundary escapes them exactly
// once: a seat that escaped again would show one backslash in a partner filename as
// four, and a seat that escaped not at all would put a partner's ESC, bidi override,
// or confusable straight into the operator's page. Neither failure is visible in a
// unit test of the boundary itself -- both are a seat routing AROUND it -- so this is
// the executable form of that routing, which was prose until it was a rule.
//
// The bound is the call shape: an `onWarning` or `onNotice` property of an object LITERAL --
// keyed plainly, quoted, or computed -- whose value is a function literal or a
// named reference. A function literal has to name the boundary somewhere in its
// body, so a seat that reaches the boundary through an intermediate helper reads as
// a violation (add the helper's own site, do not silence it) and one that merely
// mentions the name without folding through it reads as clean; a named reference
// reads as a violation on sight, since a selector cannot follow it to the body. A
// type declaration and a destructuring pattern are not seats and are not matched.
//
// One bypass shape stays open: a bare shorthand `{ onWarning }`. A seat forwarding a
// slot its own caller owns -- a prop, or the handler the driver destructured -- is
// written exactly that way, and telling it from a locally-defined handler needs
// scope, which a selector does not have. Every shape that IS matched is pinned case
// by case in scripts/eslint-seat-warning-sink-ban.test.mjs.
const seatWarningSinkBan = {
  selector:
    "ObjectExpression > Property" +
    ":matches([key.name='onWarning'],[key.value='onWarning'],[key.name='onNotice'],[key.value='onNotice'])" +
    ":not([shorthand=true])" +
    "[value.type=/^(ArrowFunctionExpression|FunctionExpression|Identifier|MemberExpression)$/]" +
    ":not(:has(CallExpression[callee.name='appendSanitizedRunWarning']))",
  message:
    "Fold an onWarning or onNotice message through appendSanitizedRunWarning (src/psi/runWarnings.ts): it is the one display boundary the run surfaces share, and the manager composes its warnings raw because that boundary escapes them exactly once.",
};

// The dependency direction between the app's layers. Three directories sit BELOW
// the three product directories -- src/exchange, src/recurring and src/console --
// so none of them may import from a product: src/psi (the protocol and the run
// models), src/components (the React pieces more than one product renders) and
// src/utils (the helpers every layer shares). Direction is what keeps the headless
// scheduled runner out of the screens' graph: the runner enters through src/psi,
// and one import of a screen from there pulls the whole product tree in behind it.
// A module two layers need belongs in src/psi when it is
// React-free, in src/components when it is not, and in src/utils when it is
// neither protocol nor React.
const productDirectories = ["console", "exchange", "recurring"];

const belowProductDirectories = ["components", "psi", "utils"];

const belowProductFiles = belowProductDirectories.map(
  (dir) => `src/${dir}/**/*.{ts,tsx}`,
);

const productDirectoryBanMessage = (target) =>
  `src/components, src/psi and src/utils sit below the product directories; none may import from ${target}. ` +
  "Move what a lower layer needs into src/psi (React-free), src/components (React) or src/utils, and import it from there.";

// A second, coarser statement of the same ban, kept beside the selector below.
// The `../` groups need a climb immediately before the directory; the src-rooted
// groups beside them close the climb that goes one level further and comes back
// down through src (`../../../src/exchange/Lobby` is the same module), and the
// `@/` groups close the tsconfig `@*` -> `./src/*` catch-all, under which
// `@/exchange/Lobby` names the same module as `@exchange/Lobby`.
const productDirectoryBans = productDirectories.map((dir) => ({
  group: [
    `@${dir}/*`,
    `@/${dir}`,
    `@/${dir}/*`,
    `**/../${dir}`,
    `**/../${dir}/**`,
    `**/src/${dir}`,
    `**/src/${dir}/**`,
  ],
  message: productDirectoryBanMessage(`src/${dir}`),
}));

// The enforcing half of the ban. One regex over every string-literal specifier
// decides each import and export form, so no two forms can disagree about a
// spelling: a path segment exactly a product directory, either as the alias
// (`@exchange`) or after any `/`. That covers the tsconfig `@*` -> `./src/*`
// catch-all (`@/exchange/Lobby` names the same module), every climb spelling
// including one with a `./` step in it (`.././exchange/Lobby`), and the climb past
// `src/` and back down. A segment that merely BEGINS with a product name
// (`@components/exchangeRecord`) has no `/` or end after it and is not matched, and
// neither is a workspace package's module (`@alcove/core/exchange`). The
// ImportExpression arm is required rather than hypothetical: no-restricted-imports
// reads static declarations only, and the app loads modules dynamically
// (ScheduledExchangeRunner, csvParseController).
const productDirectoryBanPattern = `^(?!@alcove\\/)(@|.*\\/)(${productDirectories.join("|")})(\\/|$)`;

const productDirectorySpecifierBan = {
  selector:
    ":matches(ImportDeclaration, ExportNamedDeclaration, ExportAllDeclaration, ImportExpression)" +
    ` > Literal.source[value=/${productDirectoryBanPattern}/]`,
  message: productDirectoryBanMessage(
    "src/console, src/exchange or src/recurring",
  ),
};

// What closes the one route around the specifier ban above: it reads string
// literals, so a dynamic import given a template literal or a concatenation names
// a module neither it nor no-restricted-imports sees. Below the products, an
// import() takes a plain string literal and nothing else -- the app's own lazy
// loads are written that way -- so the composed specifier is refused where it is
// written rather than going unread.
const dynamicImportLiteralBan = {
  selector: "ImportExpression:not([source.value=type(string)])",
  message:
    "Give a dynamic import below the products a plain string literal: the layer-direction ban reads string specifiers only, so a template literal or a concatenation loads a module past it. Write each branch as its own import() with a literal specifier.",
};

// Whose code each file under src/ is, for the rule that keeps each app's own
// code apart (eslint-rules/app-code-apart.mjs). A file named here by neither
// app is shared, as src/components, src/psi, and src/utils are.
//
// `webFiles` lists the files of src/exchange that only the web app's screens
// load and whose names do not say so. To use one in the console, delete its
// line, which makes it shared.
const appCode = {
  consolePatterns: ["^console/"],
  consoleClientPatterns: ["^psi/jobClient/"],
  webPatterns: [
    "^recurring/",
    "^routes/saved\\.",
    "^exchange/(use)?([Ww]eb|[Bb]rowser)[A-Z]",
  ],
  webFiles: [
    "exchange/AcceptorHostedSftpCard.tsx",
    "exchange/AcceptorSaveOffer.tsx",
    "exchange/DefaultRelayNotice.tsx",
    "exchange/DroppedFileIntake.tsx",
    "exchange/ExchangeConnectionSettings.tsx",
    "exchange/ExchangeRelayCheck.tsx",
    "exchange/HostedSftpConnectionFields.tsx",
    "exchange/InviterRelayCheck.tsx",
    "exchange/ManageExchangeOffer.tsx",
    "exchange/ResumeInvitation.tsx",
    "exchange/SamplePartnerFileStatus.tsx",
    "exchange/SavedExchangeOffer.tsx",
    "exchange/SftpRelaySetting.tsx",
    "exchange/SignedReceiptCard.tsx",
    "exchange/TurnProviderFields.tsx",
    "exchange/VerifyReceiptScreen.tsx",
    "exchange/acceptorExchange.ts",
    "exchange/invitationMessage.ts",
    "exchange/inviterRelayCheckModel.ts",
    "exchange/recurringSetup.ts",
    "exchange/sampleInvitationRecord.ts",
    "exchange/savedExchangeOfferModel.ts",
    "exchange/savedExchangeSigning.tsx",
    "exchange/useFailedRunRecord.ts",
    "exchange/useFinishedRunTurnToken.ts",
    "exchange/useResumableInvitation.tsx",
    "exchange/useRunSecretRetry.tsx",
    "exchange/useSupersedingCsvRead.ts",
    "exchange/verifyReceiptModel.ts",
  ],
  exceptions: {
    // The routes that choose a screen by the build variable load both apps'.
    "routes/accept.tsx": [
      "console/ConsoleAcceptorScreen.tsx",
      "exchange/WebAcceptorScreen.tsx",
    ],
    "routes/direct.tsx": [
      "console/DirectExchangeScreen.tsx",
      "exchange/WebDirectExchangeScreen.tsx",
    ],
    "routes/exchange.tsx": [
      "console/ConsoleInviterScreen.tsx",
      "exchange/WebInviterScreen.tsx",
    ],
    "routes/index.tsx": [
      "console/ConsoleLobby.tsx",
      "console/RecoveredExchangePanel.tsx",
      "recurring/SavedExchanges.tsx",
    ],
    "routes/quick.tsx": ["console/ConsoleLobby.tsx", "exchange/WebLobby.tsx"],
    "routes/verify.tsx": [
      "console/ConsoleVerifyScreen.tsx",
      "exchange/VerifyReceiptScreen.tsx",
    ],
    // What a failed run says is one table of causes for both apps.
    "exchange/runFailure.ts": [
      "console/consoleFailureCause.ts",
      "console/consoleInvitationModel.ts",
      "console/filedropRendezvousChoice.ts",
      "console/mountedConfiguration.ts",
      "console/partnerCertificateRefusal.ts",
      "console/quickExchangeSftpRefusal.ts",
      "console/sftpConnectionForm.ts",
      "exchange/webFailureRemedy.ts",
    ],
    "exchange/oneOffTurnKey.ts": ["exchange/webFailureRemedy.ts"],
    "console/consoleFailureCause.ts": ["exchange/webFailureRemedy.ts"],
    // The create and accept steps both apps show, where they read a setting or
    // a refusal only the console has.
    "exchange/acceptorModel.ts": ["console/signalingServerModel.ts"],
    "exchange/invitationFile.ts": [
      "console/consoleInvitationModel.ts",
      "console/mountedConfiguration.ts",
    ],
    "exchange/keptConfigurationSettingsModel.ts": [
      "console/consoleInvitationModel.ts",
    ],
    "exchange/mintFailure.ts": ["console/consoleInvitationModel.ts"],
    "exchange/mintPlan.ts": [
      "console/filedropRendezvousChoice.ts",
      "console/sftpConnectionChoice.ts",
      "console/signalingServerModel.ts",
    ],
    "exchange/useAcceptorExchange.ts": ["console/signalingServerModel.ts"],
  },
};

// The files that legitimately read `.rawRows`: the hosted file-intake and draft
// consumers plus the exchange-run and coverage-worker internals that read rawRows
// off non-acquired shapes (a prepared/minted invitation, a worker request, the
// controller's own field).
const rawRowsConsumers = [
  "src/exchange/WebInviterScreen.tsx",
  "src/exchange/browserInviterRun.ts",
  "src/exchange/pendingInvitation.ts",
  "src/exchange/useFileCoverage.ts",
  "src/psi/inviterEditor.ts",
  "src/psi/runOutputs.ts",
  "src/psi/workers/nonEmptyAggregate.worker.ts",
  "src/psi/workers/nonEmptyAggregateController.ts",
];

// The syntax bans every file under src/ takes, whatever else its block sets. Flat config replaces -- does not merge -- a rule's options across blocks,
// so a block restating no-restricted-syntax spreads this array rather than
// re-listing its members, and cannot drop one of them by omission.
const sharedSyntaxBans = [
  sensitiveYamlParseBan,
  fetchedBodyReadBan,
  seatWarningSinkBan,
  noBareRootLoglevelEmit,
  // A string length bound counts UTF-16 code units in this app's schemas as it
  // does in core's (eslint.boundaries.mjs states what the selectors reach).
  ...noBareStringLengthBound,
];

// The no-restricted-imports `paths` entries every block covering src/ takes,
// spread for the same reason sharedSyntaxBans is: a block that restates the rule
// cannot drop one of them by omission.
const sharedImportPathBans = [rawYamlParserImportBan, rootLoglevelImportBan];

// The files under src/ that are not in the browser bundle. Read from the
// client environment's module graph of a production build: every other file
// under src/ is in it, the worker entries included (each is bundled on its
// own). The `node:` ban below covers src/ minus this list.
const serverOnlySrcFiles = ["src/utils/colorSchemeScript.ts"];

const belowProductServerOnlySrcFiles = serverOnlySrcFiles.filter((glob) =>
  belowProductDirectories.some((dir) => glob.startsWith(`src/${dir}/`)),
);

// A type-only import is erased before bundling, so it is allowed.
const nodeBuiltinImportBan = {
  regex: "^node:",
  allowTypeImports: true,
  message:
    "This file is part of the browser bundle, where Node built-ins do not exist. Move the code that needs it into the console server (apps/console/src); if this file never reaches the browser, add it to serverOnlySrcFiles in apps/web/eslint.config.js.",
};

// The import options of the src/ files above the product layer and of the
// files below it, each without and with the `node:` ban.
const srcImportBans = {
  paths: [...sharedImportPathBans, linkageComparisonChokepointBan],
  patterns: crossWorkspaceImportBans.web,
};
const belowProductImportBans = {
  paths: [...sharedImportPathBans, linkageComparisonChokepointBan],
  patterns: [...crossWorkspaceImportBans.web, ...productDirectoryBans],
};
const withNodeBuiltinBan = (options) => ({
  ...options,
  patterns: [...options.patterns, nodeBuiltinImportBan],
});

// The two bans a file below the products takes on top of the shared set.
const layerDirectionBans = [
  dynamicImportLiteralBan,
  productDirectorySpecifierBan,
];

export default [
  {
    ignores: ["eslint.config.js", ".tanstack/**", "dist/**"],
  },
  ...tanstackConfig,
  ...pluginRouter.configs["flat/recommended"],
  {
    rules: {
      "sort-imports": [
        "error",
        {
          allowSeparatedGroups: true,
        },
      ],
    },
  },
  {
    // The web app's half of the workspace-boundary ban, covering test and
    // build-config sources as well as src. It lives here rather than in the
    // repo-root config because ESLint resolves the nearest config file for a
    // subtree, so this file -- not eslint.config.mjs -- is what governs
    // apps/web. The src block below re-carries the same groups.
    files: ["**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: crossWorkspaceImportBans.web },
      ],
    },
  },
  {
    // The sensitive-file parsing ban for the web app -- a raw YAML parser echoes a span of source into its
    // error, and an imported config document an operator pastes could hold a
    // secret by mistake -- so raw `yaml` parsers are banned here: route YAML/JSON
    // parsing through the shared chokepoint now promoted to packages/core
    // (`@alcove/core`'s parseSensitiveYaml / parseSensitiveJson), which reports
    // path-only. `stringify` carries no such channel and is allowed.
    files: ["src/**/*.{ts,tsx}"],
    // Fail CI on a stray or rule-silencing disable so the tripwire cannot be
    // quietly turned off on a sensitive parse (a bare `eslint .` only warns).
    linterOptions: { reportUnusedDisableDirectives: "error" },
    plugins: { "filled-primary-contrast": filledPrimaryContrastScope },
    rules: {
      "filled-primary-contrast/filled-primary-contrast-scope": "error",
      "no-restricted-syntax": ["error", ...sharedSyntaxBans, rawRowsAccessBan],
      "no-restricted-imports": [
        "error",
        {
          paths: sharedImportPathBans,
          // Re-carried from the boundary block above, which this block would
          // otherwise replace for src/ (flat config replaces a rule's options).
          patterns: crossWorkspaceImportBans.web,
        },
      ],
    },
  },
  {
    // A rule of its own rather than more no-restricted-imports groups: its
    // exceptions are per file, and each block that restates those options would
    // have to restate them.
    files: ["src/**/*.{ts,tsx}"],
    plugins: { "app-code": appCodeApart },
    rules: { "app-code/keep-apart": ["error", appCode] },
  },
  {
    // The raw-JSON.parse ban, over src/. eslint.config.mjs applies this block to
    // the console server as well, where a request body is the untrusted input
    // the ban exists for. The test tree is outside the ban, parsing fixtures it
    // wrote itself. Raw `JSON.parse` is banned in
    // the no-restricted-properties form packages/core/src and apps/cli/src
    // already use, which also catches an alias, a computed access, and a
    // destructure. A request body, a relayed CLI line, and a persisted record
    // are input this app did not produce, so each is parsed through
    // `@alcove/core`'s parseBoundedJson; its bound and the rationale for it are
    // in packages/untrusted-text/src/boundedJson.ts and
    // docs/spec/PARSED_INPUT_BOUNDS.md. A parse of a value this process
    // serialized itself opts out with an eslint-disable-next-line carrying a
    // one-line why.
    //
    // Beside it, the `json` ban closes the platform `.json()`, which a JSON.parse
    // ban does not see, since that parse happens inside the method. What a client
    // takes instead is the bounded read in src/psi/jobClient/jobApiBody.ts, and
    // docs/spec/SERVER_JOB_CONFIGURATION.md (Size caps) states that limit. It
    // is a property ban with no object name, because the receiver of a
    // `.json()` is a variable a selector cannot resolve -- so it also matches
    // `Response.json()` the response builder, which this app does not use (it
    // builds responses through `jobJsonResponse`). Nothing under src/ reads a
    // `.json` property for any other reason, so the ban has no standing
    // exemption. The other two whole-body reads, `.text()` and
    // `.arrayBuffer()`, are refused under the same message by
    // `fetchedBodyReadBan` above, which a property ban cannot state because a
    // File declares both methods too.
    files: ["src/**/*.{ts,tsx}"],
    // Fail CI on a stray or rule-silencing disable so an untrusted parse cannot
    // be quietly exempted (a bare `eslint .` only warns). The sibling block above
    // already sets this for the same files; restated so the ban keeps it if that
    // block's file list ever narrows.
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "no-restricted-properties": [
        "error",
        {
          object: "JSON",
          property: "parse",
          message:
            "Parse JSON this app did not produce -- a request body, a relayed CLI line, a persisted record -- through @alcove/untrusted-text's parseBoundedJson (a secret-bearing document through parseSensitiveJson); a raw JSON.parse is unbounded and can echo a leading span of the source. A value this process serialized itself: eslint-disable-next-line with a one-line justification.",
        },
        {
          property: "json",
          message: fetchedBodyReadMessage,
        },
      ],
    },
  },
  {
    // The linkage-compare chokepoint ban, everywhere under src/ but the chokepoint
    // itself. A block of its own rather than an `ignores` on the block above,
    // because that block carries rules linkageComparison.ts must keep (the
    // sensitive-parse ban, the warning-sink ban, the contrast-scope rule); this one
    // re-carries only the two import groups, so the chokepoint file falls back to
    // the block above for those.
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/psi/linkageComparison.ts"],
    rules: {
      "no-restricted-imports": ["error", withNodeBuiltinBan(srcImportBans)],
    },
  },
  {
    // The app-shell service worker is a classic (non-module) script served as a
    // static asset from public/: it declares globals rather than exports, so the
    // shared config's `sourceType: "module"` would misread its top level. It is
    // linted rather than ignored -- a fetch interceptor in front of the whole
    // origin is the last file that should go unlinted -- which is also why
    // apps/web/tsconfig.json lists it, since the shared config's type-aware
    // rules need it inside the project. The browser globals the shared config
    // supplies cover everything it touches; the service-worker extras
    // (skipWaiting, clients) it reaches through `self`. The emergency worker
    // that replaces it after a harmful build is the same kind of file.
    files: ["public/serviceWorker.js", "hosted/emergencyServiceWorker.js"],
    languageOptions: { sourceType: "script" },
  },
  {
    // The test tree takes the one ban that is about how a test asserts. A block
    // of its own: the blocks that set no-restricted-syntax above are all
    // src/, which the test tree is outside of.
    files: ["test/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": ["error", noRegexInToMatchObject],
    },
  },
  {
    // The enumerated rawRows consumers keep the sensitive-parse and warning-sink
    // bans but are exempt from the rawRows-access ban. A separate block (not an
    // `ignores`) because flat config replaces a rule's whole options across blocks:
    // re-setting no-restricted-syntax to a subset drops the other selectors for these
    // files while the broad block above still applies them everywhere else. None of
    // these files is a warning seat today (the hooks' run events are built in
    // src/exchange/runEvents.ts), and the warning-sink ban stays on them so a seat
    // written here later is covered without a config edit.
    files: rawRowsConsumers,
    rules: {
      "no-restricted-syntax": ["error", ...sharedSyntaxBans],
    },
  },
  {
    // The layer-direction ban (see productDirectoryBans above), over the four
    // directories below the products. A block of its own rather than an entry on
    // the src/ blocks above, because those cover the product directories too, and
    // it re-carries every group and path they set for these files: flat config
    // replaces a rule's whole options across blocks. The chokepoint module is
    // spared here for the reason the block above spares it, and takes the same
    // direction ban in its own block below.
    files: belowProductFiles,
    ignores: ["src/psi/linkageComparison.ts"],
    rules: {
      // The direction bans, re-carrying the selectors the src/ block sets for
      // these files.
      "no-restricted-syntax": [
        "error",
        ...sharedSyntaxBans,
        rawRowsAccessBan,
        ...layerDirectionBans,
      ],
      "no-restricted-imports": [
        "error",
        withNodeBuiltinBan(belowProductImportBans),
      ],
    },
  },
  {
    // The rawRows consumers that sit below the products take the specifier ban
    // while keeping their rawRows exemption: the block above re-carries
    // rawRowsAccessBan, and would otherwise replace their options and restore it.
    // Their import ban comes from that block, which this one leaves alone.
    files: rawRowsConsumers.filter((file) =>
      belowProductDirectories.some((dir) => file.startsWith(`src/${dir}/`)),
    ),
    rules: {
      "no-restricted-syntax": [
        "error",
        ...sharedSyntaxBans,
        ...layerDirectionBans,
      ],
    },
  },
  {
    // The linkage-compare chokepoint takes the direction ban like the rest of
    // src/psi, without the ban on calling core's predicates -- it is the module
    // that calls them.
    files: ["src/psi/linkageComparison.ts"],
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
          paths: sharedImportPathBans,
          patterns: [
            ...crossWorkspaceImportBans.web,
            ...productDirectoryBans,
            nodeBuiltinImportBan,
          ],
        },
      ],
    },
  },
  {
    // The server-only files under src/ take the import options of the blocks
    // above without the `node:` ban. Last, so they replace those options.
    files: serverOnlySrcFiles,
    ignores: belowProductServerOnlySrcFiles,
    rules: {
      "no-restricted-imports": ["error", srcImportBans],
    },
  },
  {
    files: belowProductServerOnlySrcFiles,
    rules: {
      "no-restricted-imports": ["error", belowProductImportBans],
    },
  },
  // Any other config...
];

// The bans eslint.config.mjs restates for the packages that take this config's
// rules, beside the library bans.
export {
  layerDirectionBans,
  linkageComparisonChokepointBan,
  nodeBuiltinImportBan,
  productDirectoryBans,
  rawRowsAccessBan,
  sharedImportPathBans,
  sharedSyntaxBans,
};
