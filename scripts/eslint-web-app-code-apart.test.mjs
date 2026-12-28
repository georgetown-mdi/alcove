import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";
import repoConfig from "../eslint.config.mjs";
import { withoutTypeAwareLayer } from "./eslint-strip-type-aware-layer.mjs";

// The rule that keeps the console's code, the web app's code, and the code they
// share apart inside apps/web/src (apps/web/eslint-rules/app-code-apart.mjs).
// Each case is linted through the repository's own config, so a block that
// stops applying to a tree fails here. The rule reads one file at a time, so a
// deleted file an exception still names is found here too.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = resolve(repoRoot, "apps/web/src");
const RULE = "app-code/keep-apart";

const eslint = new ESLint({
  cwd: repoRoot,
  overrideConfigFile: true,
  baseConfig: withoutTypeAwareLayer(repoConfig),
});

/** The rule's messages for `source` linted as `file`, a path from src/. */
async function messagesFor(file, source) {
  const [result] = await eslint.lintText(source, {
    filePath: resolve(SOURCE, file),
  });
  const fatal = result.messages.filter((message) => message.fatal);
  if (fatal.length > 0)
    throw new Error(`${file}: ${fatal.map((m) => m.message).join("; ")}`);
  return result.messages
    .filter((message) => message.ruleId === RULE)
    .map((message) => message.message);
}

const config = await eslint.calculateConfigForFile(
  resolve(SOURCE, "exchange/Lobby.tsx"),
);
const [, options] = config.rules[RULE];

const CONSOLE = "console/ConsoleLobby.tsx";
const WEB = "web/WebLobby.tsx";
const WEB_RECURRING = "recurring/SavedExchanges.tsx";
const SHARED = "exchange/Lobby.tsx";

const CONSOLE_IMPORTS_WEB =
  /^The console's code must not import src\/\S+, which is the web app's own/;
const WEB_IMPORTS_CONSOLE =
  /^The web app's code must not import src\/\S+, which is the console's own/;
const SHARED_IMPORTS_CONSOLE =
  /^Code both apps share must not import src\/\S+, which is the console's own/;
const SHARED_IMPORTS_WEB =
  /^Code both apps share must not import src\/\S+, which is the web app's own/;

const REFUSED = [
  [CONSOLE, "@web/WebLobby", CONSOLE_IMPORTS_WEB],
  [CONSOLE, "../web/WebLobby", CONSOLE_IMPORTS_WEB],
  [CONSOLE, ".././web/WebLobby", CONSOLE_IMPORTS_WEB],
  [CONSOLE, "@/web/WebLobby", CONSOLE_IMPORTS_WEB],
  [CONSOLE, "../../src/web/WebLobby", CONSOLE_IMPORTS_WEB],
  [CONSOLE, "@web/WebLobby.tsx", CONSOLE_IMPORTS_WEB],
  [CONSOLE, "@recurring/SavedExchanges", CONSOLE_IMPORTS_WEB],
  [WEB, "@console/ConsoleLobby", WEB_IMPORTS_CONSOLE],
  [WEB, "@psi/jobClient/jobFolder", WEB_IMPORTS_CONSOLE],
  [WEB, "../console/ConsoleLobby", WEB_IMPORTS_CONSOLE],
  [WEB_RECURRING, "@console/ConsoleLobby", WEB_IMPORTS_CONSOLE],
  ["routes/saved.index.tsx", "@console/ConsoleLobby", WEB_IMPORTS_CONSOLE],
  [SHARED, "@console/ConsoleLobby", SHARED_IMPORTS_CONSOLE],
  [SHARED, "../web/WebLobby", SHARED_IMPORTS_WEB],
  [SHARED, "@recurring/SavedExchanges", SHARED_IMPORTS_WEB],
  ["components/AppPage.tsx", "@console/ConsoleLobby", SHARED_IMPORTS_CONSOLE],
  ["routes/__root.tsx", "@console/ConsoleLobby", SHARED_IMPORTS_CONSOLE],
  ["routes/__root.tsx", "@web/WebLobby", SHARED_IMPORTS_WEB],
];

const ALLOWED = [
  [CONSOLE, "@exchange/Lobby"],
  [CONSOLE, "./ConsoleInviterScreen"],
  [CONSOLE, "@psi/jobClient/jobFolder"],
  [CONSOLE, "@alcove/console-job-api/jobHandoff"],
  [WEB, "@exchange/Lobby"],
  [WEB, "@recurring/SavedExchanges"],
  [WEB, "./WebInviterScreen"],
  [WEB_RECURRING, "@web/WebLobby"],
  [SHARED, "@components/AppPage"],
  [SHARED, "@psi/jobClient/jobFolder"],
  // Paths that only begin like the console's or the web app's.
  [SHARED, "../consoleish/a"],
  [SHARED, "../website/a"],
  [SHARED, "./webFailureRemedy"],
];

const FORMS = [
  ["an import", (specifier) => `import { a } from "${specifier}";\nvoid a;\n`],
  ["a side-effect import", (specifier) => `import "${specifier}";\n`],
  [
    "a type-only import",
    (specifier) =>
      `import type { A } from "${specifier}";\nexport type B = A;\n`,
  ],
  [
    "a type written as import()",
    (specifier) => `export type B = import("${specifier}").A;\n`,
  ],
  ["a re-export", (specifier) => `export { a } from "${specifier}";\n`],
  ["a re-export of all", (specifier) => `export * from "${specifier}";\n`],
  [
    "a dynamic import",
    (specifier) => `export const load = () => import("${specifier}");\n`,
  ],
  [
    "a dynamic import of a plain template",
    (specifier) => `export const load = () => import(\`${specifier}\`);\n`,
  ],
];

// The first lint loads the config and the parser, which can outrun the default
// timeout on a loaded machine.
describe("the web app's app-code rule", { timeout: 60_000 }, () => {
  for (const [form, write] of FORMS) {
    it.each(REFUSED)(
      `refuses ${form} in %s of %s`,
      async (file, specifier, message) => {
        expect(await messagesFor(file, write(specifier))).toEqual([
          expect.stringMatching(message),
        ]);
      },
    );

    it.each(ALLOWED)(`allows ${form} in %s of %s`, async (file, specifier) => {
      expect(await messagesFor(file, write(specifier))).toEqual([]);
    });
  }

  it("reads an import type's specifier and not its type arguments", async () => {
    const source = (specifier, argument) =>
      `export type B = import("${specifier}").A<"${argument}">;\n`;
    expect(
      await messagesFor(SHARED, source("./WorkShell", "@console/ConsoleLobby")),
    ).toEqual([]);
    expect(
      await messagesFor(SHARED, source("@console/ConsoleLobby", "./WorkShell")),
    ).toEqual([expect.stringMatching(SHARED_IMPORTS_CONSOLE)]);
  });

  it.each([CONSOLE, WEB, SHARED])(
    "refuses a dynamic import of a composed specifier in %s",
    async (file) => {
      expect(
        await messagesFor(
          file,
          "export const load = (name: string) => import(`@exchange/${name}`);\n",
        ),
      ).toEqual([expect.stringMatching(/^Give import\(\) a plain string/)]);
    },
  );
});

describe("the app-code rule's exceptions", { timeout: 60_000 }, () => {
  const importing = (targets) =>
    targets
      .map((target) => `import "@${target.replace(/\.tsx?$/, "")}";\n`)
      .join("");
  const exceptions = Object.entries(options.exceptions);

  it.each(exceptions)("lets %s import what it names", async (file, targets) => {
    expect(await messagesFor(file, importing(targets))).toEqual([]);
  });

  it.each(exceptions)(
    "reports each exception %s does not need",
    async (file, targets) => {
      const unneeded = targets.map((target) =>
        expect.stringContaining(
          `does not import src/${target}, or needs no exception`,
        ),
      );
      expect(await messagesFor(file, "export {};\n")).toEqual(unneeded);
    },
  );

  it("covers only the module it names", async () => {
    const [file, targets] = exceptions.find(
      ([name]) => name === "routes/accept.tsx",
    );
    expect(
      await messagesFor(
        file,
        importing([...targets, "console/ConsoleLobby.tsx"]),
      ),
    ).toEqual([expect.stringMatching(SHARED_IMPORTS_CONSOLE)]);
  });

  it("names files that exist", () => {
    const named = exceptions.flatMap(([file, targets]) => [file, ...targets]);
    expect(named.filter((file) => !existsSync(resolve(SOURCE, file)))).toEqual(
      [],
    );
  });
});
