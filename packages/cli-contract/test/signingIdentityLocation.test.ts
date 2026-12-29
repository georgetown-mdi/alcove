import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BESIDE_CONFIGURATION_IDENTITY_FILE_NAME,
  defaultSigningFolder,
  locateSigningIdentity,
  compareFileContent,
  sameFileContent,
  windowsAccountFolder,
  SIGNING_FOLDER_VARIABLE,
  SIGNING_IDENTITY_FILE_NAME,
} from "../src/signingIdentityLocation.ts";

const reads = vi.hoisted(() => [] as unknown[]);

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const counting = {
    ...actual,
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      reads.push(args[0]);
      return actual.readFileSync(...args);
    },
  };
  return { ...counting, default: counting };
});

let root: string;
let home: string;
let exchangeFolder: string;
let configFile: string;
let besideConfiguration: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "signing-location-"));
  home = path.join(root, "home");
  exchangeFolder = path.join(root, "work");
  mkdirSync(home);
  mkdirSync(exchangeFolder);
  configFile = path.join(exchangeFolder, "alcove.yaml");
  writeFileSync(configFile, "{}\n");
  besideConfiguration = path.join(
    exchangeFolder,
    BESIDE_CONFIGURATION_IDENTITY_FILE_NAME,
  );
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("defaultSigningFolder", () => {
  it.each([
    {
      name: "Linux with no XDG_CONFIG_HOME",
      platform: "linux" as const,
      environment: {},
      folder: "/home/op/.config/alcove",
      inImage: false,
    },
    {
      name: "macOS takes the same folder as Linux",
      platform: "darwin" as const,
      environment: {},
      folder: "/home/op/.config/alcove",
      inImage: false,
    },
    {
      name: "an absolute XDG_CONFIG_HOME",
      platform: "linux" as const,
      environment: { XDG_CONFIG_HOME: "/xdg" },
      folder: "/xdg/alcove",
      inImage: false,
    },
    {
      name: "a relative XDG_CONFIG_HOME is ignored",
      platform: "linux" as const,
      environment: { XDG_CONFIG_HOME: "xdg" },
      folder: "/home/op/.config/alcove",
      inImage: false,
    },
    {
      name: "the image's variable, over HOME and XDG_CONFIG_HOME",
      platform: "linux" as const,
      environment: {
        [SIGNING_FOLDER_VARIABLE]: "/run/signing",
        XDG_CONFIG_HOME: "/xdg",
      },
      folder: "/run/signing",
      inImage: true,
    },
    {
      name: "an empty image variable is treated as unset",
      platform: "linux" as const,
      environment: { [SIGNING_FOLDER_VARIABLE]: "" },
      folder: "/home/op/.config/alcove",
      inImage: false,
    },
    {
      name: "Windows LOCALAPPDATA, not the roaming APPDATA",
      platform: "win32" as const,
      environment: {
        LOCALAPPDATA: "C:\\Users\\op\\AppData\\Local",
        APPDATA: "C:\\Users\\op\\AppData\\Roaming",
      },
      folder: "C:\\Users\\op\\AppData\\Local\\alcove",
      inImage: false,
    },
    {
      name: "Windows with no LOCALAPPDATA, under the home folder's Local",
      platform: "win32" as const,
      environment: { APPDATA: "C:\\Users\\op\\AppData\\Roaming" },
      folder: "C:\\Users\\op\\AppData\\Local\\alcove",
      inImage: false,
    },
  ])("$name", ({ platform, environment, folder, inImage }) => {
    const homeDirectory = platform === "win32" ? "C:\\Users\\op" : "/home/op";
    expect(
      defaultSigningFolder({ platform, environment, homeDirectory }),
    ).toEqual({ folder, inImage });
  });
});

describe("windowsAccountFolder", () => {
  const homeDirectory = "C:\\Users\\op";

  it("is in LOCALAPPDATA, whatever signing folder the environment names", () => {
    expect(
      windowsAccountFolder({
        homeDirectory,
        environment: {
          LOCALAPPDATA: "D:\\Local",
          [SIGNING_FOLDER_VARIABLE]: "E:\\signing",
        },
      }),
    ).toBe("D:\\Local\\alcove");
  });

  it.each([undefined, "", "Local"])(
    "is under the home folder where LOCALAPPDATA is %j",
    (LOCALAPPDATA) => {
      expect(
        windowsAccountFolder({ homeDirectory, environment: { LOCALAPPDATA } }),
      ).toBe("C:\\Users\\op\\AppData\\Local\\alcove");
    },
  );
});

describe("sameFileContent", () => {
  const put = (name: string, content: string) => {
    const file = path.join(root, name);
    writeFileSync(file, content);
    return file;
  };

  it("tells a copy from another file, and from none", () => {
    const key = put("key", "a");
    expect(sameFileContent(key, put("copy", "a"))).toBe(true);
    expect(sameFileContent(key, put("other", "b"))).toBe(false);
    expect(sameFileContent(key, path.join(root, "gone"))).toBe(false);
    expect(sameFileContent(key, root)).toBe(false);
  });

  it("reads neither file where their sizes differ", () => {
    const key = put("key", "a");
    const longer = put("longer", "ab");
    reads.length = 0;
    expect(sameFileContent(key, longer)).toBe(false);
    expect(reads).toEqual([]);
    expect(sameFileContent(key, key)).toBe(true);
    expect(reads).toHaveLength(2);
  });

  it("tells no difference from what it cannot read", () => {
    const key = put("key", "a");
    expect(compareFileContent(key, put("other", "b"))).toBe("different");
    expect(compareFileContent(key, path.join(root, "gone"))).toBeUndefined();
    expect(compareFileContent(key, root)).toBeUndefined();
  });

  it("reads neither file of one size over the limit", () => {
    const one = put("one", "ab");
    const other = put("other", "cd");
    reads.length = 0;
    expect(compareFileContent(one, other, 1)).toBeUndefined();
    expect(compareFileContent(one, put("longer", "abc"), 1)).toBe("different");
    expect(reads).toEqual([]);
    expect(compareFileContent(one, other, 2)).toBe("different");
  });

  it.skipIf(process.platform === "win32")("waits on no named pipe", () => {
    const pipe = path.join(root, "pipe");
    execFileSync("mkfifo", [pipe]);
    expect(sameFileContent(put("key", "a"), pipe)).toBe(false);
  });
});

describe("locateSigningIdentity", () => {
  const onHost = () => ({
    platform: "linux" as const,
    environment: { XDG_CONFIG_HOME: path.join(home, ".config") },
    homeDirectory: home,
  });
  const inImage = (folder: string) => ({
    platform: "linux" as const,
    environment: { [SIGNING_FOLDER_VARIABLE]: folder },
    homeDirectory: home,
  });
  const hostFile = () =>
    path.join(home, ".config", "alcove", SIGNING_IDENTITY_FILE_NAME);

  function placeEveryDefault(signingFolder: string): void {
    mkdirSync(signingFolder, { recursive: true });
    writeFileSync(path.join(signingFolder, SIGNING_IDENTITY_FILE_NAME), "a");
    writeFileSync(besideConfiguration, "b");
  }

  it.each(["flag", "configuration"] as const)(
    "takes the path the %s names, missing, over identities at both defaults",
    (source) => {
      const signingFolder = path.join(root, "signing");
      placeEveryDefault(signingFolder);
      const named = path.join(root, "named", "id.json");
      for (const environment of [onHost(), inImage(signingFolder)])
        expect(
          locateSigningIdentity({
            ...environment,
            configFile,
            ...(source === "flag"
              ? { flagPath: named, configuredPath: path.join(root, "other") }
              : { configuredPath: named }),
          }),
        ).toEqual({ kind: "located", path: named, source });
    },
  );

  it("on a host, the folder's file whether or not it is there", () => {
    expect(locateSigningIdentity({ ...onHost(), configFile })).toMatchObject({
      kind: "located",
      path: hostFile(),
      source: "signingFolder",
    });
    expect(locateSigningIdentity(onHost())).toMatchObject({
      path: hostFile(),
      source: "signingFolder",
    });
  });

  it("on a host, the file beside the configuration where the folder's is missing", () => {
    writeFileSync(besideConfiguration, "b");
    expect(locateSigningIdentity({ ...onHost(), configFile })).toMatchObject({
      path: besideConfiguration,
      source: "besideConfiguration",
    });
    expect(
      locateSigningIdentity({ ...onHost(), configFile }),
    ).not.toHaveProperty("unmountedFolder");
  });

  it("names the file beside the configuration where both are there and differ", () => {
    placeEveryDefault(path.join(home, ".config", "alcove"));
    expect(locateSigningIdentity({ ...onHost(), configFile })).toMatchObject({
      path: hostFile(),
      source: "signingFolder",
      alsoBesideConfiguration: besideConfiguration,
    });
    writeFileSync(besideConfiguration, "a");
    expect(
      locateSigningIdentity({ ...onHost(), configFile }),
    ).not.toHaveProperty("alsoBesideConfiguration");
  });

  it("in the image with the folder there, the folder's file", () => {
    const signingFolder = path.join(root, "signing");
    mkdirSync(signingFolder);
    expect(
      locateSigningIdentity({ ...inImage(signingFolder), configFile }),
    ).toMatchObject({
      path: path.join(signingFolder, SIGNING_IDENTITY_FILE_NAME),
      source: "signingFolder",
      folder: { folder: signingFolder, inImage: true },
    });
  });

  it("in the image with nothing at the folder, beside the configuration, naming the folder", () => {
    const signingFolder = path.join(root, "signing");
    expect(
      locateSigningIdentity({ ...inImage(signingFolder), configFile }),
    ).toMatchObject({
      path: besideConfiguration,
      source: "besideConfiguration",
      unmountedFolder: signingFolder,
    });
  });

  it("in the image with nothing at the folder and no configuration, nothing", () => {
    const signingFolder = path.join(root, "signing");
    expect(locateSigningIdentity(inImage(signingFolder))).toEqual({
      kind: "unavailable",
      unmountedFolder: signingFolder,
    });
  });

  it("in the image, never under the home folder", () => {
    const signingFolder = path.join(root, "signing");
    mkdirSync(path.join(home, ".config", "alcove"), { recursive: true });
    writeFileSync(hostFile(), "a");
    for (const configured of [{ configFile }, {}]) {
      const located = locateSigningIdentity({
        ...inImage(signingFolder),
        ...configured,
      });
      if (located.kind === "located")
        expect(located.path.startsWith(home)).toBe(false);
    }
  });
});
