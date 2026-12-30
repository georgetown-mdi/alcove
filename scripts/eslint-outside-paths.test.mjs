import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";
import repoConfig from "../eslint.config.mjs";
import { withoutTypeAwareLayer } from "./eslint-strip-type-aware-layer.mjs";
import { libraryPackageDirs } from "./lib/libraryPackages.mjs";

// Coverage of the outside-path rule (eslint.outside-paths.mjs), which holds a
// library test that reads outside its package to a file name that runs it
// whenever CI runs the library tests.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const eslint = new ESLint({
  cwd: repoRoot,
  overrideConfigFile: true,
  baseConfig: withoutTypeAwareLayer(repoConfig),
});

const RULE = "outside-paths/outside-path";

async function messagesFor(filePath, source) {
  const [result] = await eslint.lintText(source, {
    filePath: resolve(repoRoot, filePath),
  });
  const fatal = result.messages.filter((message) => message.fatal);
  if (fatal.length > 0)
    throw new Error(`${filePath}: ${fatal.map((m) => m.message).join("; ")}`);
  return result.messages
    .filter((message) => message.ruleId === RULE)
    .map((message) => message.message);
}

const TEST = "packages/session/test/outsidePathFixture.test.ts";
const read = (path) =>
  `export const text = readFileSync(new URL(${path}, import.meta.url));`;

describe("a library test", { timeout: 60_000 }, () => {
  it.each([
    ["a document", read('"../../../CHANGELOG.md"'), "CHANGELOG.md"],
    [
      "a root script it imports",
      'import { libraryPackageDirs } from "../../../scripts/lib/libraryPackages.mjs";\nlibraryPackageDirs();',
      "scripts/lib/libraryPackages.mjs",
    ],
    [
      "the root itself",
      'export const root = resolve(import.meta.dirname, "../../..");',
      "the repository root",
    ],
    ["an application", read('"../../../apps/cli/src"'), "apps/cli/src"],
    ["the packages directory", read('"../../"'), "packages"],
    [
      "a template",
      read("`../../../docs/spec/KEY_EXCHANGE.md`"),
      "docs/spec/KEY_EXCHANGE.md",
    ],
    [
      "a template cut inside a name",
      read("`../../../docs/spec/${name}.md`"),
      "docs/spec",
    ],
    [
      "a template cut inside a name that does not stand",
      read("`../../../docs/spec/Unwritten${name}.md`"),
      "docs/spec/Unwritten",
    ],
  ])("is refused %s", async (_what, source, path) => {
    const messages = await messagesFor(TEST, source);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(`This names ${path}, outside`);
    expect(messages[0]).toContain(".repository.test.ts");
  });

  it("is refused a package its manifest does not declare", async () => {
    const messages = await messagesFor(TEST, read('"../../csv/package.json"'));
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("does not declare @alcove/csv");
  });

  it("may name its own files and a declared package's", async () => {
    for (const path of [
      '"./kex.test.ts"',
      '"../src"',
      '"../package.json"',
      '"../../testkit/shipped/README.md"',
      "`../../testkit/shipped/${name}.md`",
    ])
      expect(await messagesFor(TEST, read(path)), path).toEqual([]);
  });

  it("may write a path to nothing", async () => {
    expect(
      await messagesFor(
        TEST,
        'export const text = ["../../../etc/x", "...", "."];',
      ),
    ).toEqual([]);
  });

  it("may read outside under the name that runs it with every library run", async () => {
    const source = read('"../../../CHANGELOG.md"');
    const named = (dir) => `packages/session/${dir}outside.repository.test.ts`;
    expect(await messagesFor(named("test/"), source)).toEqual([]);
    // Only the files directly in test/ are looked for.
    expect(
      await messagesFor(
        named("test/corpus/"),
        read('"../../../../CHANGELOG.md"'),
      ),
    ).toHaveLength(1);
  });

  // The rule's limit: a path a test assembles as it runs.
  it("is not seen reading a path built at run time", async () => {
    for (const source of [
      'export const root = resolve(import.meta.dirname, "..", "..", "..");',
      'export const text = readFileSync(resolve(process.cwd(), "docs/CLI.md"));',
      'const up = "../../";\nexport const text = readFileSync(up + "../CHANGELOG.md");',
    ])
      expect(
        (await messagesFor(TEST, source)).filter((message) =>
          /CHANGELOG|CLI\.md|repository root/.test(message),
        ),
        source,
      ).toEqual([]);
  });

  it.each(libraryPackageDirs())("is held to the rule in %s", async (dir) => {
    for (const file of ["probe.test.ts", "helper.ts", "corpus/probe.test.ts"]) {
      const up = "../".repeat(file.split("/").length + 2);
      expect(
        await messagesFor(`${dir}/test/${file}`, read(`"${up}CHANGELOG.md"`)),
      ).toHaveLength(1);
    }
  });
});
