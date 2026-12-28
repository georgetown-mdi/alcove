/**
 * Local ESLint rule keeping each app's own code apart inside apps/web/src,
 * which builds both the public web app and the console's page. A file is the
 * console's, the web app's, or shared; which files are whose, and each allowed
 * exception, are the rule's options in apps/web/eslint.config.js. Refused:
 *
 * - the console's code importing the web app's,
 * - the web app's code importing the console's, its server's client included,
 * - shared code importing either.
 *
 * Every form is refused alike: a type-only import and an `import()` as much as
 * a static import or a re-export. An `import()` whose specifier is composed at
 * runtime cannot be read, so it is refused as well. A worker's
 * `new URL(..., import.meta.url)` is not read.
 *
 * An exception names one file and one module it may import. One that is not
 * needed is reported on the file it names. The rule reads one file at a time,
 * so it does not find an exception or a listed file that was deleted:
 * scripts/eslint-web-app-code-apart.test.mjs does.
 */

import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SOURCE_ROOT = fileURLToPath(new URL("../src", import.meta.url));

const FIX =
  "Pass it in from the app's own screen, or move what both apps need to src/psi (React-free), src/components (React), or a shared file.";

/** `path` as the options name a module: from src/, with no extension. */
const moduleName = (path) =>
  path.replace(/[?#].*$/, "").replace(/\.(ts|tsx|js|jsx)$/, "");

const fromSourceRoot = (absolutePath) =>
  moduleName(relative(SOURCE_ROOT, absolutePath).split(sep).join("/"));

/** The module under src/ that `specifier` names from `filename`, or undefined
 * for a package. The `@*` alias of tsconfig.json covers both `@psi/x` and
 * `@/psi/x`. */
function importedModule(specifier, filename) {
  if (specifier.startsWith("."))
    return fromSourceRoot(resolve(dirname(filename), specifier));
  if (!specifier.startsWith("@")) return undefined;
  return fromSourceRoot(
    resolve(SOURCE_ROOT, specifier.slice(1).replace(/^\/+/, "")),
  );
}

/** The specifier `node` states as text, or undefined. */
function specifierText(node) {
  if (node?.type === "Literal" && typeof node.value === "string")
    return node.value;
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0)
    return node.quasis[0].value.cooked;
  return undefined;
}

const strings = { type: "array", items: { type: "string" } };

/** @type {import("eslint").Rule.RuleModule} */
const rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep the console's code, the web app's code, and the code they share apart.",
    },
    schema: [
      {
        type: "object",
        properties: {
          // Regular expressions over a module's path from src/.
          consolePatterns: strings,
          webPatterns: strings,
          // The console's client of its own server: shared code may import it,
          // and the web app's code may not.
          consoleClientPatterns: strings,
          // The web app's files that no pattern names, from src/.
          webFiles: strings,
          // Each excepted file, with the modules it may import.
          exceptions: { type: "object", additionalProperties: strings },
        },
        required: [
          "consolePatterns",
          "webPatterns",
          "consoleClientPatterns",
          "webFiles",
          "exceptions",
        ],
        additionalProperties: false,
      },
    ],
    messages: {
      consoleImportsWeb: `The console's code must not import {{target}}, which is the web app's own. ${FIX}`,
      webImportsConsole: `The web app's code must not import {{target}}, which is the console's own. ${FIX}`,
      sharedImportsConsole: `Code both apps share must not import {{target}}, which is the console's own. ${FIX}`,
      sharedImportsWeb: `Code both apps share must not import {{target}}, which is the web app's own. ${FIX}`,
      unreadable:
        "Give import() a plain string: a specifier composed at runtime can load either app's own code unseen. Write each branch as its own import().",
      unneededException:
        "This file does not import {{target}}, or needs no exception for it. Delete that exception in apps/web/eslint.config.js.",
    },
  },
  create(context) {
    const file = fromSourceRoot(context.filename);
    if (file.startsWith("..")) return {};

    const [options] = context.options;
    const matcher = (patterns) => {
      const expressions = patterns.map((pattern) => new RegExp(pattern));
      return (name) => expressions.some((expression) => expression.test(name));
    };
    const isConsole = matcher(options.consolePatterns);
    const isConsoleClient = matcher(options.consoleClientPatterns);
    const isWebByName = matcher(options.webPatterns);
    const webFiles = new Set(options.webFiles.map(moduleName));
    const isWeb = (name) => webFiles.has(name) || isWebByName(name);

    const refusal = (target) => {
      if (isConsole(file))
        return isWeb(target) ? "consoleImportsWeb" : undefined;
      if (isWeb(file))
        return isConsole(target) || isConsoleClient(target)
          ? "webImportsConsole"
          : undefined;
      if (isConsole(target)) return "sharedImportsConsole";
      return isWeb(target) ? "sharedImportsWeb" : undefined;
    };

    const allowed = Object.entries(options.exceptions)
      .filter(([name]) => moduleName(name) === file)
      .flatMap(([, targets]) => targets);
    const allowedModules = new Set(allowed.map(moduleName));
    const needed = new Set();

    const check = (node) => {
      const specifier = specifierText(node);
      if (specifier === undefined) return;
      const target = importedModule(specifier, context.filename);
      if (target === undefined) return;
      const messageId = refusal(target);
      if (messageId === undefined) return;
      if (allowedModules.has(target)) {
        needed.add(target);
        return;
      }
      context.report({ node, messageId, data: { target: `src/${target}` } });
    };
    const checkSource = (node) => check(node.source);

    return {
      ImportDeclaration: checkSource,
      ExportNamedDeclaration: checkSource,
      ExportAllDeclaration: checkSource,
      ImportExpression({ source }) {
        if (specifierText(source) === undefined)
          context.report({ node: source, messageId: "unreadable" });
        else check(source);
      },
      "TSImportType Literal": check,
      "Program:exit"(node) {
        for (const target of allowed)
          if (!needed.has(moduleName(target)))
            context.report({
              node,
              messageId: "unneededException",
              data: { target: `src/${target}` },
            });
      },
    };
  },
};

export default { rules: { "keep-apart": rule } };
