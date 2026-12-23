// Holds a workspace to the packages its own package.json declares. npm links
// every workspace and hoists every dependency into the root node_modules, so an
// undeclared package, and another app, resolve from anywhere in the tree. The
// rule reads specifiers written as text; one assembled at runtime is not
// matched.

import { readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = dirname(fileURLToPath(import.meta.url));

const VI_MODULE_CALLS = new Set([
  "mock",
  "doMock",
  "unmock",
  "doUnmock",
  "importActual",
  "importMock",
]);

/** The specifier `node` states as text, or undefined. */
function specifierText(node) {
  if (node?.type === "Literal" && typeof node.value === "string")
    return node.value;
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0)
    return node.quasis[0].value.cooked;
  return undefined;
}

/** The package a bare specifier names, its subpath left off. */
function packageName(specifier) {
  return specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");
}

function manifest(workspace) {
  return JSON.parse(
    readFileSync(resolve(repositoryRoot, workspace, "package.json"), "utf8"),
  );
}

/** @type {import("eslint").Rule.RuleModule} */
const rule = {
  meta: {
    type: "problem",
    docs: { description: "Import only what the workspace declares." },
    schema: [
      {
        type: "object",
        properties: {
          // The workspace's directory, repository-relative.
          workspace: { type: "string" },
          // The specifier prefixes its tsconfig.json resolves to its own files.
          aliases: { type: "array", items: { type: "string" } },
          // The other apps these files may import.
          apps: { type: "array", items: { type: "string" } },
          // Whether these files may use the workspace's devDependencies; true
          // when left out.
          devDependencies: { type: "boolean" },
          // Whether these files may also use the root devDependencies.
          rootDevDependencies: { type: "boolean" },
        },
        required: ["workspace"],
        additionalProperties: false,
      },
    ],
    messages: {
      undeclared:
        '"{{name}}" is not declared in {{workspace}}/package.json. Declare it there, or import what the workspace already declares.',
      developmentOnly:
        '"{{name}}" is only a development dependency of {{workspace}}. Move it to "dependencies" in {{workspace}}/package.json, or do not import it from shipped source.',
      otherApp:
        "{{workspace}} must not import from {{app}}: the apps share code only through packages/. Move the shared code into a package both declare.",
      byPath:
        "Import a package by its name, declared in {{workspace}}/package.json, not by a path into {{path}}.",
      aliasClimb:
        '"{{name}}" climbs out of its alias with "..". Import the file by its own path or alias.',
    },
  },
  create(context) {
    const {
      workspace,
      aliases = [],
      apps = [],
      devDependencies = true,
      rootDevDependencies = false,
    } = context.options[0];
    const own = manifest(workspace);
    // A workspace imports its own name through its exports map.
    const declared = new Set([
      own.name,
      ...Object.keys({
        ...own.dependencies,
        ...(devDependencies ? own.devDependencies : {}),
        ...(rootDevDependencies ? manifest(".").devDependencies : {}),
      }),
    ]);

    const checkPath = (node, specifier) => {
      const path = relative(
        repositoryRoot,
        resolve(dirname(context.filename), specifier),
      )
        .split(sep)
        .join("/");
      const [tree, name] = path.split("/");
      if (
        path.startsWith(`${workspace}/`) &&
        !path.split("/").includes("node_modules")
      )
        return;
      if (tree === "packages" || tree === "node_modules")
        context.report({
          node,
          messageId: "byPath",
          data: { workspace, path: `${tree}/` },
        });
      const app = `${tree}/${name ?? ""}`;
      if (tree === "apps" && app !== workspace && !apps.includes(app))
        context.report({
          node,
          messageId: "otherApp",
          data: { workspace, app },
        });
    };

    const check = (node) => {
      const specifier = specifierText(node);
      if (specifier === undefined) return;
      if (specifier.startsWith(".") || specifier.startsWith("/"))
        return checkPath(node, specifier);
      if (isBuiltin(specifier)) return;
      if (aliases.some((alias) => specifier.startsWith(alias))) {
        if (specifier.split("/").includes(".."))
          context.report({
            node,
            messageId: "aliasClimb",
            data: { name: specifier },
          });
        return;
      }
      const name = packageName(specifier);
      if (!declared.has(name))
        context.report({
          node,
          messageId:
            name in (own.devDependencies ?? {})
              ? "developmentOnly"
              : "undeclared",
          data: { name, workspace },
        });
    };
    const checkSource = (node) => check(node.source);
    return {
      ImportDeclaration: checkSource,
      ExportNamedDeclaration: checkSource,
      ExportAllDeclaration: checkSource,
      ImportExpression: checkSource,
      "TSImportType Literal": check,
      CallExpression({ callee, arguments: [specifier] }) {
        if (callee.type !== "MemberExpression" || callee.object.name !== "vi")
          return;
        if (VI_MODULE_CALLS.has(callee.property.name)) check(specifier);
      },
    };
  },
};

export default {
  rules: { "declared-import": rule },
};
