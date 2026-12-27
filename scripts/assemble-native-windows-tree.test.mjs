import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

import {
  ADDON_FILE,
  isVcRuntimeFile,
  vcRuntimeFiles,
} from "../native/windows/vc-runtime/loaded-modules.mjs";
import {
  ATTRIBUTION_FILES,
  ENGINE_PREBUILDS,
  NODE_RUNTIME_PIN_PATH,
  NODE_ZIP_MEMBERS,
  WINDOWS_PREBUILD,
  checkVcRuntimeFolder,
  downloadNodeZip,
  finishEngineForWindows,
  nodeZipUrl,
  readNodeRuntimePin,
} from "./assemble-native-windows-tree.mjs";
import { verifySha256 } from "./lib/pinnedDownload.mjs";
import { productionInstallCommand } from "./stage-runtime.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");

const roots = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function scratch() {
  const root = mkdtempSync(join(tmpdir(), "native-windows-tree-"));
  roots.push(root);
  return root;
}

// The SHA-256 of the three bytes "abc" (FIPS 180-2, appendix B.1).
const ABC_SHA256 =
  "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

/** A fetch answering every request with `status` and `body`, recording the URLs asked for. */
function fakeFetch(status, body) {
  const urls = [];
  const fetchZip = async (url) => {
    urls.push(url);
    return new Response(body, { status });
  };
  return { fetchZip, urls };
}

describe("the Node.js zip hash check", () => {
  const PIN = {
    pinPath: NODE_RUNTIME_PIN_PATH,
    hashSource: "the release's list of hashes",
  };

  it("passes bytes with the pinned hash", () => {
    expect(() =>
      verifySha256(Buffer.from("abc"), ABC_SHA256, "zip", PIN),
    ).not.toThrow();
    expect(() =>
      verifySha256(Buffer.from("abc"), ABC_SHA256.toUpperCase(), "zip", PIN),
    ).not.toThrow();
  });

  it("fails bytes with any other hash", () => {
    expect(() =>
      verifySha256(Buffer.from("abd"), ABC_SHA256, "zip", PIN),
    ).toThrow(new RegExp(`expects ${ABC_SHA256}`));
  });

  it("writes a downloaded zip only once its hash matches", async () => {
    const destination = join(scratch(), "node.zip");
    const { fetchZip, urls } = fakeFetch(200, "abc");
    await downloadNodeZip(
      { version: "26.0.0", zipSha256: ABC_SHA256 },
      destination,
      fetchZip,
    );
    expect(urls).toEqual([nodeZipUrl("26.0.0")]);
    expect(readFileSync(destination, "utf8")).toBe("abc");
  });

  it("refuses a downloaded zip with another hash before writing it", async () => {
    const destination = join(scratch(), "node.zip");
    const { fetchZip } = fakeFetch(200, "abd");
    await expect(
      downloadNodeZip(
        { version: "26.0.0", zipSha256: ABC_SHA256 },
        destination,
        fetchZip,
      ),
    ).rejects.toThrow(new RegExp(`expects ${ABC_SHA256}`));
    expect(existsSync(destination)).toBe(false);
  });

  it("points a 404 at the pinned version", async () => {
    const destination = join(scratch(), "node.zip");
    const { fetchZip } = fakeFetch(404, "");
    await expect(
      downloadNodeZip(
        { version: "26.0.0", zipSha256: ABC_SHA256 },
        destination,
        fetchZip,
      ),
    ).rejects.toThrow(
      `For a 404, check that the version in ${NODE_RUNTIME_PIN_PATH} names a release on nodejs.org.`,
    );
    expect(existsSync(destination)).toBe(false);
  });

  it("reads the repository's pin", () => {
    const pin = readNodeRuntimePin(repoRoot);
    expect(Object.keys(pin).sort(), NODE_RUNTIME_PIN_PATH).toEqual([
      "version",
      "zipSha256",
    ]);
    expect(pin.zipSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(pin.version).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe("the Node.js runtime pin's shape", () => {
  const GOOD_HASH = "a".repeat(64);

  function pinRoot(pin) {
    const root = scratch();
    mkdirSync(join(root, dirname(NODE_RUNTIME_PIN_PATH)), { recursive: true });
    writeFileSync(join(root, NODE_RUNTIME_PIN_PATH), JSON.stringify(pin));
    return root;
  }

  it("accepts a plain version and a lowercase hash", () => {
    const pin = { version: "26.15.1", zipSha256: GOOD_HASH };
    expect(readNodeRuntimePin(pinRoot(pin))).toEqual(pin);
  });

  it.each([
    ["no version", { zipSha256: GOOD_HASH }],
    ["a number as the version", { version: 26, zipSha256: GOOD_HASH }],
    ["a version with a prefix", { version: "v26.15.1", zipSha256: GOOD_HASH }],
    ["a two-part version", { version: "26.15", zipSha256: GOOD_HASH }],
    [
      "a version with a suffix",
      { version: "26.15.1-rc", zipSha256: GOOD_HASH },
    ],
  ])("refuses %s", (_name, pin) => {
    expect(() => readNodeRuntimePin(pinRoot(pin))).toThrow(
      `${NODE_RUNTIME_PIN_PATH} has no version of the form MAJOR.MINOR.PATCH.`,
    );
  });

  it.each([
    ["no hash", { version: "26.15.1" }],
    ["a short hash", { version: "26.15.1", zipSha256: "a".repeat(63) }],
    ["a long hash", { version: "26.15.1", zipSha256: "a".repeat(65) }],
    ["an uppercase hash", { version: "26.15.1", zipSha256: "A".repeat(64) }],
    ["a non-hex hash", { version: "26.15.1", zipSha256: "g".repeat(64) }],
  ])("refuses %s", (_name, pin) => {
    expect(() => readNodeRuntimePin(pinRoot(pin))).toThrow(
      `${NODE_RUNTIME_PIN_PATH} has no zipSha256 of 64 lowercase hex characters.`,
    );
  });
});

describe("the zip members the assembly extracts", () => {
  it("hold the node.exe and npm the production install runs", () => {
    const release = "release";
    const { command, args } = productionInstallCommand(release, {});
    for (const path of [command, args[0]]) {
      const member = relative(release, path).split(sep).join("/");
      expect(
        NODE_ZIP_MEMBERS.some(
          (name) => member === name || member.startsWith(`${name}/`),
        ),
        member,
      ).toBe(true);
    }
  });
});

describe("the engine in the tree", () => {
  function stagedApp(platforms) {
    const appDir = scratch();
    for (const platform of platforms) {
      const folder = join(appDir, ENGINE_PREBUILDS, platform);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, ADDON_FILE), platform);
    }
    return appDir;
  }

  function runtimeFolder(names) {
    const folder = scratch();
    for (const name of names) writeFileSync(join(folder, name), name);
    return folder;
  }

  it("is the Windows prebuild alone, with the runtime files beside it", () => {
    const appDir = stagedApp(["darwin-arm64", "linux-x64", WINDOWS_PREBUILD]);
    const vcRuntimeDir = runtimeFolder([...vcRuntimeFiles(), "other.dll"]);
    finishEngineForWindows({ appDir, vcRuntimeDir });
    const prebuilds = join(appDir, ENGINE_PREBUILDS);
    expect(readdirSync(prebuilds)).toEqual([WINDOWS_PREBUILD]);
    expect(readdirSync(join(prebuilds, WINDOWS_PREBUILD)).sort()).toEqual(
      [ADDON_FILE, ...vcRuntimeFiles()].sort(),
    );
  });

  it("is refused without a Windows prebuild, with the others left", () => {
    const appDir = stagedApp(["linux-x64"]);
    const vcRuntimeDir = runtimeFolder(vcRuntimeFiles());
    expect(() => finishEngineForWindows({ appDir, vcRuntimeDir })).toThrow(
      `the staged engine has no ${ENGINE_PREBUILDS}/${WINDOWS_PREBUILD}/${ADDON_FILE}.`,
    );
    expect(readdirSync(join(appDir, ENGINE_PREBUILDS))).toEqual(["linux-x64"]);
  });

  it("is refused a runtime folder that lacks a file", () => {
    const [first, ...rest] = vcRuntimeFiles();
    expect(() => checkVcRuntimeFolder(runtimeFolder(rest))).toThrow(
      `does not hold ${first}.`,
    );
    expect(() =>
      checkVcRuntimeFolder(runtimeFolder(vcRuntimeFiles())),
    ).not.toThrow();
  });

  it("names in files.json the runtime files the vendored addon loads", () => {
    const addon = readFileSync(
      join(repoRoot, ENGINE_PREBUILDS, WINDOWS_PREBUILD, ADDON_FILE),
      "latin1",
    );
    const named = new Set(
      [...addon.matchAll(/[\w.-]+\.dll/gi)].map(([name]) => name.toLowerCase()),
    );
    expect([...named].filter(isVcRuntimeFile).sort()).toEqual(
      [...vcRuntimeFiles()].sort(),
    );
  });
});

describe("the tree's attribution files", () => {
  it.each([
    ["Dockerfile", []],
    // The FIPS image on UBI 9 takes /app from the FIPS variant.
    [
      "Dockerfile.fips",
      ["NOTICE-os-packages-fips-ubi9.tsv", "NOTICE-ubi-eula.txt"],
    ],
  ])(
    "are the ones %s copies into /app, UBI 9's aside",
    (dockerfile, ubi9Files) => {
      const copy = readFileSync(join(repoRoot, dockerfile), "utf8")
        .split("\n")
        .find((line) => /^COPY NOTICE\s.*\s\/app\/$/.test(line));
      expect(copy).toBeDefined();
      expect(copy.trim().split(/\s+/).slice(1)).toEqual([
        ...ATTRIBUTION_FILES,
        ...ubi9Files,
        "/app/",
      ]);
    },
  );
});
