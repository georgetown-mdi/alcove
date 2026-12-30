// Refuses, in a library package's tests, a path to a file outside the package,
// so that a pull request which runs the tests of the packages it reaches
// (scripts/lib/affectedLibraries.mjs) runs every test that reads what it
// changed. A path into a package this one declares is accepted: a change there
// reaches these tests through the manifest.
//
// A path counts when it is written as relative text, in one string or as the
// text a template starts with, and names something that exists from the file it
// stands in. One assembled from pieces, or taken from the working directory, is
// not seen.

import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = dirname(fileURLToPath(import.meta.url));

const manifest = (dir) => {
  const path = resolve(repositoryRoot, dir, "package.json");
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
};

/** @type {import("eslint").Rule.RuleModule} */
const rule = {
  meta: {
    type: "problem",
    docs: { description: "Mark a test that reads outside its package." },
    schema: [
      {
        type: "object",
        properties: {
          // The package's directory, repository-relative.
          workspace: { type: "string" },
        },
        required: ["workspace"],
        additionalProperties: false,
      },
    ],
    messages: {
      outside:
        "This names {{path}}, outside {{workspace}}, and CI does not run this file when only that changes. Move the test into a file directly in {{workspace}}/test/ whose name ends in .repository.test.ts, which CI runs whenever it runs the library tests, whatever changed.",
      undeclaredPackage:
        "This names {{path}}, and {{workspace}}/package.json does not declare {{name}}, so CI does not run this file when only that changes. Declare it under devDependencies.",
    },
  },
  create(context) {
    const { workspace } = context.options[0];
    const own = manifest(workspace);
    const declared = { ...own.dependencies, ...own.devDependencies };

    const check = (node, text, cut) => {
      if (!text?.startsWith(".")) return;
      const target = resolve(dirname(context.filename), text);
      if (!existsSync(target) && !(cut && existsSync(dirname(target)))) return;
      const path = relative(repositoryRoot, target).split(sep).join("/");
      const [first, second] = path.split("/");
      if (first === ".." || `${path}/`.startsWith(`${workspace}/`)) return;
      const name =
        first === "packages" && second
          ? manifest(`packages/${second}`).name
          : undefined;
      if (name !== undefined && name in declared) return;
      context.report({
        node,
        messageId: name === undefined ? "outside" : "undeclaredPackage",
        data: { path: path || "the repository root", workspace, name },
      });
    };
    return {
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value, false);
      },
      TemplateLiteral(node) {
        check(node, node.quasis[0].value.cooked, node.expressions.length > 0);
      },
    };
  },
};

export default {
  rules: { "outside-path": rule },
};
