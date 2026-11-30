#!/usr/bin/env node
// Nested root-package check: `npm run check:nested-root-package`. Reads the
// committed package-lock.json only, with no install and no network, and fails
// on any
// package installed at the top level of both the root node_modules and a
// workspace's, naming the package and both entries, unless NESTED_BY_DESIGN
// records the nested entry with its reason. A pair whose two entries' `name`
// fields disagree, an npm alias, is refused by name. An entry that also carries
// a `hold` fails once the range its dependent declares admits a major above the
// nested copy's, which ends the hold, and names what to drop. Workspace
// directories are
// the lockfile's own keys outside every node_modules. Exit 0 clean, 1 on a
// finding. The mechanism and remedy: docs/spec/DEPENDENCY_PINS.md, "What a root
// overrides block changes about later installs". Rationale and limits:
// docs/notes/repo-check-scripts.md.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import semver from "semver";

import { packageIdentity } from "./lib/lockfile.mjs";

const NM = "node_modules";
const SCRIPT = "scripts/check-nested-root-package.mjs";

/**
 * The splits that are meant to stand, keyed by the nested entry's lockfile path.
 * Each value is `{reason, hold?}`: `reason` is why that workspace cannot take
 * the version the rest of the tree resolves. `hold` marks a split that stands
 * only while one locked package's declared range admits no major above the
 * nested copy's: `dependent` is the lockfile path of the package whose
 * dependency range is read, and `undo` is the thing to drop, as a noun phrase,
 * when the hold ends. An entry naming a path the lockfile no longer holds as a
 * split fails alongside the rest, so a split that gets fixed cannot leave its
 * excuse, or its hold's `undo`, behind.
 */
export const NESTED_BY_DESIGN = {
  "apps/web/node_modules/buffer": {
    reason:
      "@microsoft/dev-tunnels-ssh declares buffer ^5, and the browser SSH client " +
      "shares its Buffer class with the library, so apps/web declares buffer at " +
      "major 5 and its browser configs dedupe to it; the root's 6.x is werift's.",
    hold: {
      dependent: "node_modules/@microsoft/dev-tunnels-ssh",
      undo: 'the `dependency-name: "buffer"` ignore entry in .github/dependabot.yml',
    },
  },
};

const segments = (path) => path.split("/");

/**
 * The failures among the held splits: each split carrying a `hold` whose
 * dependent declares, for the package, a range admitting a major above the
 * nested copy's. A dependent the lockfile lacks, a range that is not a string
 * semver can read, or a nested copy with no readable version fails too, since
 * the reason the split stands cannot then be read.
 */
function releasedHolds(lock, allowlist, splits) {
  const lines = [];
  for (const { workspace, installedAs, nested } of splits) {
    const hold = allowlist[nested.path]?.hold;
    if (hold === undefined) continue;
    const { dependent, undo } = hold;
    const nestedVersion = nested.entry?.version;
    const range = lock.packages[dependent]?.dependencies?.[installedAs];
    if (
      typeof range !== "string" ||
      semver.validRange(range) === null ||
      semver.valid(nestedVersion) === null
    ) {
      lines.push(
        `${nested.path} is held by the range ${dependent} declares for ${installedAs}, which the committed lockfile does not carry: ${dependent} is missing, declares no such range or one semver cannot read, or ${nested.path} carries no version. Update the hold in NESTED_BY_DESIGN in ${SCRIPT}.`,
      );
      continue;
    }
    const major = semver.major(nestedVersion);
    if (
      semver.intersects(range, `>=${major + 1}.0.0-0`, {
        includePrerelease: true,
      })
    ) {
      lines.push(
        `${nested.path} no longer needs to stand: ${dependent} now declares ${installedAs} ${range}, which admits a major above ${major}. End the hold: drop ${undo}, raise ${installedAs} in ${workspace}/package.json to a major that range admits, and, if the split is then gone, drop the entry from NESTED_BY_DESIGN in ${SCRIPT}.`,
      );
    }
  }
  return lines;
}

/**
 * Every directory the lockfile records as a project of this repository rather
 * than an installed dependency -- the workspaces, without the root entry.
 */
export function workspaceDirectories(lock) {
  return Object.keys(lock.packages).filter(
    (path) => path !== "" && !segments(path).includes(NM),
  );
}

/**
 * Every package the lockfile installs at the top level of `directory`'s
 * node_modules, keyed by the directory it installs under -- the name a bare
 * specifier resolving from `directory` reaches it through. The repository root
 * is the empty string.
 */
export function topLevelInstalls(lock, directory) {
  const base = directory === "" ? `${NM}/` : `${directory}/${NM}/`;
  const installs = new Map();
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path.startsWith(base)) continue;
    const installedAs = path.slice(base.length);
    if (segments(installedAs).includes(NM)) continue;
    installs.set(installedAs, { path, entry });
  }
  return installs;
}

/**
 * Every package the committed lockfile installs at the top level of both the
 * root node_modules and a workspace's, as
 * `{workspace, installedAs, nested, root}`.
 */
export function splitCopies(lock) {
  const rootInstalls = topLevelInstalls(lock, "");
  const splits = [];
  for (const workspace of workspaceDirectories(lock)) {
    for (const [installedAs, nested] of topLevelInstalls(lock, workspace)) {
      const root = rootInstalls.get(installedAs);
      if (root !== undefined) {
        splits.push({ workspace, installedAs, nested, root });
      }
    }
  }
  return splits.sort((a, b) => a.nested.path.localeCompare(b.nested.path));
}

const describeCopy = ({ path, entry }) => {
  if (typeof entry?.version === "string") {
    return `${path} installs ${entry.version}`;
  }
  if (entry?.link === true) return `${path} links ${entry.resolved}`;
  return `${path} installs an entry carrying no version`;
};

const describeSplit = ({ installedAs, nested, root }) =>
  `${installedAs} is split across the workspace boundary: ${describeCopy(nested)} while ${describeCopy(root)}.`;

const REMEDY = [
  `Hoist the bumped copies to the root of package-lock.json, drop the nested`,
  `entries, and re-resolve with \`npm install --package-lock-only\`, the route`,
  `measured to work. Deleting the nested entries alone can resolve past the`,
  `bumped version. \`@dependabot rebase\` and \`@dependabot recreate\` each`,
  `reproduce the split, and a from-scratch resolve drifts far past the bump`,
  `being landed. Where a`,
  `split is meant to stand -- a workspace that cannot take the version the rest`,
  `of the tree resolves -- record it in NESTED_BY_DESIGN in ${SCRIPT} with the`,
  `reason. Background: docs/spec/DEPENDENCY_PINS.md, "What a root overrides`,
  `block changes about later installs".`,
].join(" ");

const refusal = (reason) =>
  `${reason} -- model that shape in ${SCRIPT} before this check can answer for it.`;

/**
 * The check's verdict over a committed lockfile: `{ok, lines}`, where `lines` is
 * what the run prints either way.
 */
export function assess(lock, allowlist = NESTED_BY_DESIGN) {
  if (lock?.packages === undefined) {
    return {
      ok: false,
      lines: [
        refusal(
          "the lockfile carries no `packages` map, so nothing here can be read from it",
        ),
      ],
    };
  }

  const unreasoned = Object.entries(allowlist).filter(
    ([, value]) =>
      typeof value?.reason !== "string" || value.reason.trim() === "",
  );
  if (unreasoned.length > 0) {
    return {
      ok: false,
      lines: [
        `${unreasoned.length} NESTED_BY_DESIGN entr${unreasoned.length === 1 ? "y carries" : "ies carry"} no reason, and a split stands only on one.`,
        ...unreasoned.map(
          ([path]) => `${path} is allowed with no reason given.`,
        ),
      ],
    };
  }

  const splits = splitCopies(lock);

  const aliased = splits.filter(
    ({ installedAs, nested, root }) =>
      packageIdentity(installedAs, nested.entry) !==
      packageIdentity(installedAs, root.entry),
  );
  if (aliased.length > 0) {
    return {
      ok: false,
      lines: [
        refusal(
          `${aliased.length} directory name${aliased.length === 1 ? "" : "s"} the root and a workspace share ${aliased.length === 1 ? "holds" : "hold"} a different package on each side, so a shared name is not a duplicate there`,
        ),
        ...aliased.map(
          ({ installedAs, nested, root }) =>
            `${installedAs}: ${nested.path} holds ${packageIdentity(installedAs, nested.entry)} and ${root.path} holds ${packageIdentity(installedAs, root.entry)}.`,
        ),
      ],
    };
  }

  const lines = [];
  const flagged = splits.filter(
    ({ nested }) => !Object.hasOwn(allowlist, nested.path),
  );
  if (flagged.length > 0) {
    lines.push(
      `${flagged.length} package${flagged.length === 1 ? "" : "s"} the committed lockfile installs at the root ${flagged.length === 1 ? "is" : "are"} nested under a workspace as well.`,
      ...flagged.map(describeSplit),
      REMEDY,
    );
  }

  const dead = Object.keys(allowlist).filter(
    (path) => !splits.some(({ nested }) => nested.path === path),
  );
  if (dead.length > 0) {
    lines.push(
      `${dead.length} NESTED_BY_DESIGN entr${dead.length === 1 ? "y names" : "ies name"} a path the committed lockfile does not carry as a split, so ${dead.length === 1 ? "it excuses" : "they excuse"} nothing: drop ${dead.length === 1 ? "it" : "them"} from ${SCRIPT}.`,
      ...dead,
      ...dead.flatMap((path) =>
        allowlist[path].hold === undefined
          ? []
          : [
              `${path}: its hold ends with it, so drop ${allowlist[path].hold.undo} too.`,
            ],
      ),
    );
  }

  lines.push(...releasedHolds(lock, allowlist, splits));

  if (lines.length > 0) return { ok: false, lines };

  const workspaces = workspaceDirectories(lock);
  const passed = [
    `Nested root-package check passed: none of the ${topLevelInstalls(lock, "").size} packages the committed lockfile installs at the root is nested under any of its ${workspaces.length} workspaces.`,
  ];
  for (const [path, { reason }] of Object.entries(allowlist)) {
    passed.push(`${path} stands by design: ${reason}`);
  }
  return { ok: true, lines: passed };
}

// CLI entry: only runs when invoked directly, so the test can import the pure
// functions without the process.exit.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const lock = JSON.parse(
    readFileSync(resolve(root, "package-lock.json"), "utf8"),
  );
  const { ok, lines } = assess(lock);
  for (const line of lines) (ok ? console.log : console.error)(line);
  if (!ok) process.exit(1);
}
