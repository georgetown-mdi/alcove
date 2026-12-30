import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";
import repoConfig from "../eslint.config.mjs";
import { withoutTypeAwareLayer } from "./eslint-strip-type-aware-layer.mjs";
import { libraryPackageDirs, packageManifest } from "./lib/libraryPackages.mjs";

// The console, each library package and each service that listens on the
// internet may import what their package.json declares and their own files, and
// only the console's test/serverAndPage may also reach the web application
// (eslint.declared-imports.mjs, eslint.config.mjs). Each case is linted through
// the repository's own config, so a block that stops applying to a tree fails
// here.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const eslint = new ESLint({
  cwd: repoRoot,
  overrideConfigFile: true,
  baseConfig: withoutTypeAwareLayer(repoConfig),
});

const RULE = "declared-imports/declared-import";

const SRC = "apps/console/src/server/declaredImportsFixture.ts";
const CONFIG_FILE = "apps/console/vite.config.ts";
const UNIT_TEST = "apps/console/test/unit/jobs/declaredImportsFixture.ts";
const SERVER_AND_PAGE =
  "apps/console/test/serverAndPage/declaredImportsFixture.ts";
const SERVER_AND_PAGE_INTEROP =
  "apps/console/test/serverAndPage/interop/declaredImportsFixture.ts";

/** `ruleId`'s messages for `source` linted as the repository's `file`. */
async function messagesFor(file, source, ruleId = RULE) {
  const [result] = await eslint.lintText(source, {
    filePath: resolve(repoRoot, file),
  });
  const fatal = result.messages.filter((message) => message.fatal);
  if (fatal.length > 0)
    throw new Error(`${file}: ${fatal.map((m) => m.message).join("; ")}`);
  return result.messages
    .filter((message) => message.ruleId === ruleId)
    .map((message) => message.message);
}

const UNDECLARED = /is not declared in apps\/console\/package\.json/;
const OTHER_APP = /must not import from apps\/(web|cli)/;
const BY_PATH = /not by a path into (packages|node_modules)\//;
const ALIAS_CLIMB = /climbs out of its alias with "\.\."/;

const REFUSED = [
  [SRC, "react", UNDECLARED],
  [SRC, "alcove", UNDECLARED],
  [SRC, "alcove-web", UNDECLARED],
  [SRC, "alcove-web/src/utils/seo", UNDECLARED],
  [SRC, "@alcove/peerjs-broker", UNDECLARED],
  [SRC, "@utils/seo", UNDECLARED],
  [SRC, "@psi/exchange", UNDECLARED],
  [SRC, "../../../web/src/utils/seo", OTHER_APP],
  [SRC, "../../../cli/src/protocol", OTHER_APP],
  [SRC, "../../../../packages/exchange/src/file", BY_PATH],
  [SRC, "../../../../node_modules/zod", BY_PATH],
  [CONFIG_FILE, "../web/vite.config", OTHER_APP],
  [UNIT_TEST, "@utils/seo", UNDECLARED],
  [UNIT_TEST, "../../../../web/src/utils/seo", OTHER_APP],
  [UNIT_TEST, "../../../../cli/src/protocol", OTHER_APP],
  [SERVER_AND_PAGE, "../../../cli/src/protocol", OTHER_APP],
  [SERVER_AND_PAGE, "alcove-web", UNDECLARED],
  [SERVER_AND_PAGE, "react", UNDECLARED],
  [SERVER_AND_PAGE_INTEROP, "../../../../cli/src/protocol", OTHER_APP],
];

const ACCEPTED = [
  [SRC, "node:fs"],
  [SRC, "fs/promises"],
  [SRC, "@alcove/csv/file"],
  [SRC, "@alcove/untrusted-text/testing/capturedLogs"],
  [SRC, "@jobs/jobManager"],
  [SRC, "./main"],
  [SRC, "../jobs/jobManager"],
  [CONFIG_FILE, "vite"],
  [UNIT_TEST, "@alcove/testkit/scratchDirs"],
  [UNIT_TEST, "vitest"],
  [SERVER_AND_PAGE, "@psi/exchange"],
  [SERVER_AND_PAGE, "../../../web/test/utils/fixture"],
  [SERVER_AND_PAGE_INTEROP, "@utils/seo"],
];

/** The ways a file names a module as text. */
const FORMS = {
  import: (specifier) => `import "${specifier}";\n`,
  "type import": (specifier) => `import type { A } from "${specifier}";\n`,
  "re-export": (specifier) => `export { a } from "${specifier}";\n`,
  "export *": (specifier) => `export * from "${specifier}";\n`,
  "dynamic import": (specifier) => `void import("${specifier}");\n`,
  "template import": (specifier) => `void import(\`${specifier}\`);\n`,
  "import type": (specifier) => `let a: import("${specifier}").A;\n`,
  "vi.mock": (specifier) => `vi.mock("${specifier}");\n`,
  "vi.importActual": (specifier) => `void vi.importActual("${specifier}");\n`,
};

// The first lintText call loads the config and the parser, which can outrun the
// default per-test timeout on a loaded machine.
describe("the console's import rule", { timeout: 60_000 }, () => {
  for (const [file, specifier, message] of REFUSED)
    it(`refuses '${specifier}' from ${file}`, async () => {
      const messages = await messagesFor(file, FORMS.import(specifier));
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatch(message);
    });

  for (const [form, source] of Object.entries(FORMS)) {
    it(`refuses an undeclared package named by a ${form}`, async () => {
      expect(await messagesFor(SRC, source("alcove-web"))).toHaveLength(1);
    });

    it(`refuses the web application's source named by a ${form}`, async () => {
      expect(
        await messagesFor(SRC, source("../../../web/src/utils/seo")),
      ).toHaveLength(1);
    });
  }

  for (const app of ["web", "cli"])
    it(`refuses a dynamic import that climbs out of an alias into apps/${app}`, async () => {
      const messages = await messagesFor(
        SRC,
        FORMS["dynamic import"](`@jobs/../../../${app}/src/utils/a`),
      );
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatch(ALIAS_CLIMB);
    });

  it("accepts a dynamic import of an alias with no '..'", async () => {
    expect(
      await messagesFor(SRC, FORMS["dynamic import"]("@jobs/jobManager")),
    ).toEqual([]);
  });

  for (const extension of ["tsx", "js", "jsx", "mjs"])
    it(`refuses an undeclared package from a .${extension} file`, async () => {
      const messages = await messagesFor(
        SRC.replace(/ts$/, extension),
        FORMS.import("react"),
      );
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatch(UNDECLARED);
    });

  for (const [file, specifier] of ACCEPTED)
    it(`accepts '${specifier}' from ${file}`, async () => {
      expect(await messagesFor(file, FORMS.import(specifier))).toEqual([]);
    });

  it("does not run on the command line application", async () => {
    expect(
      await messagesFor(
        "apps/cli/src/declaredImportsFixture.ts",
        FORMS.import("react"),
      ),
    ).toEqual([]);
  });
});

const LIBRARY_ACCEPTED = [
  ["packages/exchange/src", "@alcove/untrusted-text/boundedJson"],
  ["packages/exchange/src", "./file"],
  ["packages/exchange/test", "@alcove/exchange-file/invitation"],
  ["packages/untrusted-text/test", "zod"],
  ["packages/untrusted-text/test", "vitest"],
  ["packages/untrusted-text/src/testing", "vitest"],
];

const LIBRARY_REFUSED = [
  [
    "packages/untrusted-text/src",
    "@alcove/csv/file",
    /is not declared in packages\/untrusted-text\/package\.json/,
  ],
  [
    "packages/untrusted-text/src",
    "zod",
    /is only a development dependency of packages\/untrusted-text/,
  ],
  [
    "packages/untrusted-text/src",
    "vitest",
    /is not declared in packages\/untrusted-text\/package\.json/,
  ],
  ["packages/untrusted-text/src", "../../exchange/src/file", BY_PATH],
];

describe("the library packages' import rule", { timeout: 60_000 }, () => {
  const fixture = (dir) => `${dir}/declaredImportsFixture.ts`;

  for (const [dir, specifier, message] of LIBRARY_REFUSED)
    it(`refuses '${specifier}' from ${dir}`, async () => {
      const messages = await messagesFor(fixture(dir), FORMS.import(specifier));
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatch(message);
    });

  for (const [dir, specifier] of LIBRARY_ACCEPTED)
    it(`accepts '${specifier}' from ${dir}`, async () => {
      expect(await messagesFor(fixture(dir), FORMS.import(specifier))).toEqual(
        [],
      );
    });

  const withoutExchange = libraryPackageDirs().filter((dir) => {
    const { name, dependencies } = packageManifest(dir);
    return name !== "@alcove/exchange" && !dependencies?.["@alcove/exchange"];
  });

  for (const dir of withoutExchange)
    it(`refuses the exchange package from ${dir}, which does not declare it`, async () => {
      for (const tree of ["src", "test"])
        expect(
          await messagesFor(
            fixture(`${dir}/${tree}`),
            FORMS.import("@alcove/exchange/exchange"),
          ),
        ).toHaveLength(1);
    });
});

describe("the CLI machine interface's import rule", { timeout: 60_000 }, () => {
  it("refuses a package its manifest does not declare", async () => {
    for (const from of ["src", "test"])
      expect(
        await messagesFor(
          `packages/cli-contract/${from}/declaredImportsFixture.ts`,
          FORMS.import("@alcove/relay/relayCredential"),
        ),
      ).toHaveLength(1);
  });
});

/** Each service's directory, and a source file under each module list it takes. */
const SERVICE_SOURCES = [
  ["packages/peerjs-broker", "src/declaredImportsFixture.ts"],
  ["packages/sftp-relay", "src/declaredImportsFixture.ts"],
  ["packages/websocket-relay", "src/declaredImportsFixture.ts"],
  ["packages/websocket-service", "src/declaredImportsFixture.ts"],
  ["packages/websocket-service", "src/controlFrames.ts"],
];

describe("the services' import rules", { timeout: 60_000 }, () => {
  for (const [dir, source] of SERVICE_SOURCES) {
    const file = `${dir}/${source}`;

    it(`refuse a path into another workspace from ${file}`, async () => {
      for (const from of [file, `${dir}/test/declaredImportsFixture.ts`]) {
        const messages = await messagesFor(
          from,
          FORMS.import("../../errors/src/errors.ts"),
        );
        expect(messages).toHaveLength(1);
        expect(messages[0]).toMatch(BY_PATH);
      }
    });

    it(`refuse a library module off the list, by name, from ${file}`, async () => {
      const messages = await messagesFor(
        file,
        FORMS.import("@alcove/untrusted-text/logger"),
        "no-restricted-imports",
      );
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatch(/imports only the library modules/);
    });

    it(`take a development dependency in tests and not in ${file}`, async () => {
      const refused = await messagesFor(file, FORMS.import("vitest"));
      expect(refused).toHaveLength(1);
      expect(
        await messagesFor(
          `${dir}/test/declaredImportsFixture.ts`,
          FORMS.import("vitest"),
        ),
      ).toEqual([]);
    });
  }
});
