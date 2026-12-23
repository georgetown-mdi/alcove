// Reading .github/dependabot.yml, for the checks that hold its entries against
// what the repository pins.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { parse } from "yaml";

/**
 * The directories the `github-actions` blocks of `.github/dependabot.yml`
 * under `root` list, as written (`/`, `/.github/actions/setup`). `/` is the
 * workflow directory alone: a composite action is read only where its own
 * directory is listed.
 */
export function dependabotActionDirectories(root) {
  const { updates } = parse(
    readFileSync(resolve(root, ".github/dependabot.yml"), "utf8"),
  );
  return updates
    .filter((block) => block["package-ecosystem"] === "github-actions")
    .flatMap((block) => block.directories ?? [block.directory]);
}

/**
 * Whether a Dependabot `dependency-name` or group pattern covers a dependency
 * name. `*` matches any run of characters including `/`; every other character
 * is literal.
 */
export function coversDependencyName(pattern, name) {
  const expression = pattern.replace(/[.*+?^${}()|[\]\\]/g, (character) =>
    character === "*" ? ".*" : `\\${character}`,
  );
  return new RegExp(`^${expression}$`).test(name);
}
