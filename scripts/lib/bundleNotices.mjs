// The license notices of the third-party packages a bundle inlines. For the
// server bundles the `bundleNotices()` plugin writes them as a comment at the
// head of each chunk; Rollup and Rolldown (under Vite) both run it, from
// apps/cli/rollup.config.mjs, scripts/lib/serviceBundle.mjs and
// apps/console/vite.config.ts. For the browser builds,
// apps/web/vite.console.config.ts and apps/web/vite.hosted.config.ts, the
// `bundleNoticesFile()` plugins write them to one file beside the page, so the
// page downloads none of it. scripts/check-bundle-notices.mjs holds every built
// chunk to having the notice of each package it inlines.
//
// A chunk's packages come from the bundler's record of the modules in it: a
// module under node_modules belongs to the package directory that holds it.

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The comment line that lists a chunk's packages by name, as JSON. Rolldown
 * strips the leading blank of a comment line, so it is matched trimmed. */
export const PACKAGE_LIST_PREFIX = "* Bundled packages: ";

const COMMENT_OPEN = "/*!\n";
const LICENSE_FILE = /^(licen[cs]e|copying)([.-][\w.-]*)?$/i;
const NOTICE_FILE = /^notice(\.(md|txt))?$/i;
const NODE_MODULES = /[\\/]node_modules[\\/]/g;

/** A module id with Rollup's virtual-module prefix and any query dropped. */
const modulePath = (id) => id.replace(/^\0/, "").replace(/\?.*$/, "");

/** The node_modules package directory a module id lies in, or null. */
export function packageDirOf(id) {
  const path = modulePath(id);
  let end = -1;
  for (const match of path.matchAll(NODE_MODULES)) {
    end = match.index + match[0].length;
  }
  if (end < 0) return null;
  const segments = path.slice(end).split(/[\\/]/);
  const depth = segments[0].startsWith("@") ? 2 : 1;
  return join(path.slice(0, end), ...segments.slice(0, depth));
}

/** The package directories the modules of one chunk inline. */
export function inlinedPackageDirs(moduleIds) {
  const dirs = new Set();
  for (const id of moduleIds) {
    const dir = packageDirOf(id);
    if (dir) dirs.add(dir);
  }
  return [...dirs];
}

/** The notices of the packages a chunk's modules inline, sorted by name. */
export const chunkNotices = (moduleIds) =>
  inlinedPackageDirs(moduleIds)
    .map(packageNotice)
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
    );

const readMatching = (dir, pattern) =>
  readdirSync(dir)
    .filter((file) => pattern.test(file))
    .sort()
    .map((file) => readFileSync(join(dir, file), "utf8").trim());

/** Whether the package at `dir` ships a license file. */
export const shipsLicenseFile = (dir) =>
  readdirSync(dir).some((file) => LICENSE_FILE.test(file));

/**
 * Packages known to ship no license file, checked by hand, whose notice is
 * the license, author, and source their package.json declares. Any other
 * package without a license file fails the build, and
 * scripts/check-bundle-notices.mjs fails one the CLI loads at runtime.
 */
export const NO_LICENSE_FILE = new Set([
  "@microsoft/dev-tunnels-ssh",
  "react-remove-scroll-bar",
  "undici-types",
  "werift",
]);

/** The notice of a package in {@link NO_LICENSE_FILE}, from its package.json. */
export function declaredNotice({ name, license, author, repository }) {
  const who = typeof author === "string" ? author : author?.name;
  const source = typeof repository === "string" ? repository : repository?.url;
  return [
    `${name} ships no license file. Its package.json declares the ${license} license`,
    who ? `, author ${who}` : "",
    source ? `, source ${source}` : "",
    ".",
  ].join("");
}

/**
 * Packages whose license files leave out code compiled into them, each with the
 * NOTICE entries, named by their first line, that credit that code.
 */
const NOTICE_ENTRIES = new Map([
  [
    "@openmined/psi.js",
    [
      "BoringSSL",
      "Emscripten",
      "musl",
      "libc++, libc++abi, libunwind and compiler-rt",
      "fiat-crypto",
      "Abseil",
    ],
  ],
]);

// Read only for a package in NOTICE_ENTRIES: the image stages that build no
// such bundle copy no NOTICE.
function noticeEntries(titles) {
  if (titles.length === 0) return [];
  const path = fileURLToPath(new URL("../../NOTICE", import.meta.url));
  const entries = readFileSync(path, "utf8")
    .replaceAll("\r\n", "\n")
    .split("\n---\n")
    .map((entry) => entry.trim());
  const credits = titles.map((title) => {
    const entry = entries.find((text) => text.startsWith(`${title}\n`));
    if (!entry) throw new Error(`NOTICE has no "${title}" entry to carry`);
    return entry;
  });
  return [
    "This package's builds also hold the code below, which its license file does not cover.",
    ...credits,
  ];
}

/**
 * A package's name, version, declared license, and notice texts: every
 * license file it ships, then any NOTICE file, then the entries of this
 * repository's NOTICE that {@link NOTICE_ENTRIES} names for it. Throws for a
 * package that ships no license file and is not in {@link NO_LICENSE_FILE}, so
 * a bundle cannot inline one without its notice.
 */
export function packageNotice(dir) {
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const { name, version, license } = manifest;
  const texts = readMatching(dir, LICENSE_FILE);
  if (texts.length === 0 && NO_LICENSE_FILE.has(name)) {
    texts.push(declaredNotice(manifest));
  }
  if (texts.length === 0) {
    throw new Error(
      `${name}@${version} (${dir}) is inlined into a bundle but ships no license file to carry`,
    );
  }
  return {
    name,
    version,
    license,
    texts: [
      ...texts,
      ...readMatching(dir, NOTICE_FILE),
      ...noticeEntries(NOTICE_ENTRIES.get(name) ?? []),
    ],
  };
}

/** Text made safe to sit inside a block comment. */
export const commentSafe = (text) => text.replaceAll("*/", "* /");

/** The comment a chunk inlining these packages begins with, or "" for none. */
export function noticeComment(notices) {
  if (notices.length === 0) return "";
  const names = [...new Set(notices.map((n) => n.name))];
  return [
    COMMENT_OPEN.trimEnd(),
    " * This file includes the third-party packages below, each followed by its",
    " * license text.",
    " *",
    ` ${PACKAGE_LIST_PREFIX}${JSON.stringify(names)}`,
    " */",
    "/*!",
    noticeSections(notices, commentSafe),
    "*/",
  ].join("\n");
}

const noticeSections = (notices, escape = (text) => text) =>
  notices
    .map(
      (n) =>
        `${n.name} ${n.version} (${n.license ?? "no license declared"})\n\n` +
        n.texts.map(escape).join("\n\n"),
    )
    .join("\n\n---\n\n");

/** The Rollup/Rolldown plugin that writes each chunk's notice comment. */
export function bundleNotices() {
  return {
    name: "bundle-notices",
    banner(chunk) {
      return noticeComment(chunkNotices(chunk.moduleIds));
    },
  };
}

/** The name of the file a client build's notices are written to, at the root
 * of its output. */
export const NOTICES_FILE = "third-party-licenses.txt";

/**
 * The Vite plugins that write {@link NOTICES_FILE}: the license text of every
 * package a client build inlines, its workers included, in one file beside the
 * page instead of in the chunks the page loads. `client` goes in the build's
 * `plugins` and `worker` in its `worker.plugins`. The file is written when
 * the client's bundle is, after the worker builds finish, an order
 * scripts/check-bundle-notices.test.mjs holds.
 */
export function bundleNoticesFile() {
  const workerModuleIds = new Set();
  const moduleIdsOf = (bundle) =>
    Object.values(bundle).flatMap((file) =>
      file.type === "chunk" ? file.moduleIds : [],
    );
  return {
    worker: {
      name: "bundle-notices-file-worker",
      apply: "build",
      generateBundle(_options, bundle) {
        for (const id of moduleIdsOf(bundle)) workerModuleIds.add(id);
      },
    },
    client: {
      name: "bundle-notices-file",
      apply: "build",
      generateBundle(_options, bundle) {
        const notices = chunkNotices([
          ...workerModuleIds,
          ...moduleIdsOf(bundle),
        ]);
        this.emitFile({
          type: "asset",
          fileName: NOTICES_FILE,
          source: [
            "This app includes the third-party packages below, each followed by its license text.",
            "",
            `Bundled packages: ${JSON.stringify(notices.map((n) => n.name))}`,
            "",
            "---",
            "",
            noticeSections(notices),
            "",
          ].join("\n"),
        });
      },
    },
  };
}
