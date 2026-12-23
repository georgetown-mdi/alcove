// Node's type stripping resolves only a relative import that names its file, so
// this rule refuses one with a missing or ".js" extension. Type imports and the
// vi module calls are matched too; a template-literal specifier is not.

const VI_MODULE_CALLS = new Set([
  "mock",
  "doMock",
  "unmock",
  "doUnmock",
  "importActual",
  "importMock",
]);

/** @type {import("eslint").Rule.RuleModule} */
const rule = {
  meta: {
    type: "problem",
    docs: { description: "Name the file a relative import loads." },
    schema: [],
    messages: {
      unnamedFile:
        'Name the file this relative import loads, with its .ts extension: "./errors.ts", or "./config/index.ts" for a directory.',
    },
  },
  create(context) {
    const check = (node) => {
      const value = node?.type === "Literal" ? node.value : undefined;
      if (typeof value !== "string" || !value.startsWith(".")) return;
      if (/[.](ts|mjs|json)$/.test(value)) return;
      context.report({ node, messageId: "unnamedFile" });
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
  rules: { "file-extension": rule },
};
